using System.IO;

namespace MarkDownReader.Host.Services;

/// <summary>
/// Central path-authorization policy. The allowed scope is the set of opened workspace roots
/// plus the directory of the currently active (last read) file. Every fs.* operation and the
/// local media proxy consult this policy.
/// </summary>
public sealed class WorkspacePolicy
{
    private readonly object _gate = new();
    private readonly List<string> _roots = new();
    private string? _activeFile;
    private string? _activeDir;

    // ------------------------------------------------------------------ roots

    public IReadOnlyList<string> GetRoots()
    {
        lock (_gate) return _roots.ToArray();
    }

    public static bool TryNormalizeRoot(string? raw, out string full)
    {
        full = string.Empty;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var candidate = raw.Trim();
        try
        {
            if (!Path.IsPathFullyQualified(candidate)) return false;
            full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(candidate));
            return full.Length > 0;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>Replace the workspace roots. Invalid / relative entries are ignored.</summary>
    public void SetRoots(IEnumerable<string>? roots)
    {
        var normalized = new List<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (roots != null)
        {
            foreach (var raw in roots)
            {
                if (!TryNormalizeRoot(raw, out var full)) continue;
                if (seen.Add(full)) normalized.Add(full);
            }
        }
        lock (_gate)
        {
            _roots.Clear();
            _roots.AddRange(normalized);
        }
    }

    public void AddRoot(string? root)
    {
        if (!TryNormalizeRoot(root, out var full)) return;
        lock (_gate)
        {
            if (!_roots.Exists(existing => existing.Equals(full, StringComparison.OrdinalIgnoreCase)))
            {
                _roots.Add(full);
            }
        }
    }

    public bool IsRoot(string path)
    {
        if (!TryNormalizeExistingPath(path, out var full)) return false;
        lock (_gate)
        {
            return _roots.Exists(root => root.Equals(full, StringComparison.OrdinalIgnoreCase));
        }
    }

    // ------------------------------------------------------------------ active file

    public void SetActiveFile(string? path)
    {
        lock (_gate)
        {
            _activeFile = null;
            _activeDir = null;
            if (string.IsNullOrWhiteSpace(path)) return;
            try
            {
                if (!Path.IsPathFullyQualified(path)) return;
                var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
                var dir = Path.GetDirectoryName(full);
                _activeFile = full;
                _activeDir = string.IsNullOrEmpty(dir) ? null : Path.TrimEndingDirectorySeparator(Path.GetFullPath(dir));
            }
            catch
            {
                _activeFile = null;
                _activeDir = null;
            }
        }
    }

    public string? GetActiveFileDirectory()
    {
        lock (_gate) return _activeDir;
    }

    // ------------------------------------------------------------------ checks

    private static bool TryNormalizeExistingPath(string? path, out string full)
    {
        full = string.Empty;
        if (string.IsNullOrWhiteSpace(path)) return false;
        try
        {
            var candidate = path.Trim();
            if (!Path.IsPathFullyQualified(candidate)) return false;
            full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(candidate));
            return true;
        }
        catch
        {
            return false;
        }
    }

    private bool IsAllowedLocked(string full)
    {
        foreach (var root in _roots)
        {
            if (FsUtil.IsSameOrInside(root, full)) return true;
        }
        if (_activeDir != null && FsUtil.IsSameOrInside(_activeDir, full)) return true;
        return false;
    }

    /// <summary>Lexical scope check (normalizes the candidate path).</summary>
    public bool IsWithinAllowedScope(string path)
    {
        if (!TryNormalizeExistingPath(path, out var full)) return false;
        lock (_gate)
        {
            return IsAllowedLocked(full);
        }
    }

    /// <summary>
    /// Normalize and authorize a path for an fs.* operation. Throws BridgeException when the
    /// path is malformed or outside the opened roots / active file directory.
    /// </summary>
    public string EnsureAllowed(string? path)
    {
        if (string.IsNullOrWhiteSpace(path))
        {
            throw new BridgeException("INVALID_PARAMS", "路径不能为空。");
        }
        string full;
        try
        {
            var candidate = path.Trim();
            if (!Path.IsPathFullyQualified(candidate))
            {
                throw new BridgeException("INVALID_PATH", "必须使用绝对路径。");
            }
            full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(candidate));
        }
        catch (BridgeException)
        {
            throw;
        }
        catch
        {
            throw new BridgeException("INVALID_PATH", "路径格式无效。");
        }

        lock (_gate)
        {
            if (!IsAllowedLocked(full))
            {
                throw new BridgeException("FORBIDDEN", "该路径不在已打开的工作区范围内，已拒绝访问。");
            }
        }
        return full;
    }

    /// <summary>
    /// Scope check for local media: the lexical path must be allowed AND, after resolving
    /// symlinks / junctions component by component, the real target must still be inside an
    /// allowed root (or a root's own resolved target).
    /// </summary>
    public bool IsAllowedResolved(string? absolutePath)
    {
        if (!TryNormalizeExistingPath(absolutePath, out var full)) return false;

        lock (_gate)
        {
            if (!IsAllowedLocked(full)) return false;

            string real;
            try { real = FsUtil.ResolveFinalPath(full); }
            catch { return false; }

            if (IsAllowedLocked(real)) return true;

            // A root (or the active directory) may itself be a symlink/junction.
            foreach (var root in _roots)
            {
                string realRoot;
                try { realRoot = FsUtil.ResolveFinalPath(root); }
                catch { continue; }
                if (FsUtil.IsSameOrInside(realRoot, real)) return true;
            }
            if (_activeDir != null)
            {
                string realActive;
                try { realActive = FsUtil.ResolveFinalPath(_activeDir); }
                catch { realActive = _activeDir; }
                if (FsUtil.IsSameOrInside(realActive, real)) return true;
            }
            return false;
        }
    }

    // ------------------------------------------------------------------ mutation notifications

    /// <summary>Keep roots / active file coherent after a successful rename or move.</summary>
    public void HandlePathRenamed(string oldFull, string newFull)
    {
        lock (_gate)
        {
            for (var i = 0; i < _roots.Count; i++)
            {
                var root = _roots[i];
                if (FsUtil.IsSameOrInside(oldFull, root))
                {
                    var suffix = FsUtil.RelativeSuffix(oldFull, root);
                    try { _roots[i] = Path.TrimEndingDirectorySeparator(Path.GetFullPath(newFull + suffix)); }
                    catch { /* keep the old root if the new path is malformed */ }
                }
            }

            if (_activeFile != null && FsUtil.IsSameOrInside(oldFull, _activeFile))
            {
                var suffix = FsUtil.RelativeSuffix(oldFull, _activeFile);
                try
                {
                    var updated = Path.TrimEndingDirectorySeparator(Path.GetFullPath(newFull + suffix));
                    var dir = Path.GetDirectoryName(updated);
                    _activeFile = updated;
                    _activeDir = string.IsNullOrEmpty(dir) ? null : Path.TrimEndingDirectorySeparator(Path.GetFullPath(dir));
                }
                catch
                {
                    // Keep the old active path; the next readFile will refresh it.
                }
            }
        }
    }

    /// <summary>Forget the active file when it (or a directory containing it) was deleted.</summary>
    public void HandlePathDeleted(string fullPath)
    {
        lock (_gate)
        {
            if (_activeFile != null && FsUtil.IsSameOrInside(fullPath, _activeFile))
            {
                _activeFile = null;
                _activeDir = null;
            }
        }
    }
}
