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
            // Drop the active-file grant once its path is no longer inside any remaining root.
            if (_activeFile != null && !_roots.Exists(root => FsUtil.IsSameOrInside(root, _activeFile)))
            {
                _activeFile = null;
                _activeDir = null;
            }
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

    private bool IsAllowedBaseLocked(string full)
    {
        foreach (var root in _roots)
        {
            if (root.Equals(full, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return _activeDir != null && _activeDir.Equals(full, StringComparison.OrdinalIgnoreCase);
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
    /// path is malformed or outside the opened roots / active file directory. Besides the
    /// lexical check, the real target must stay inside the allowed scope: symlinks / junctions
    /// are resolved component by component, and a target that does not exist yet is checked
    /// through its nearest existing ancestor (see <see cref="IsAllowedResolved"/>).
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
            if (!IsAllowedLocked(full) || !IsAllowedRealLocked(full))
            {
                throw new BridgeException("FORBIDDEN", "该路径不在已打开的工作区范围内，已拒绝访问。");
            }
        }
        return full;
    }

    /// <summary>
    /// Resolve the real path used for authorization. Existing targets resolve through every
    /// symlink / junction; not-yet-existing targets resolve their nearest existing ancestor and
    /// keep the remaining suffix. NTFS alternate data streams ("file:stream") resolve the file
    /// they are attached to, so a stream suffix cannot hide a link that points outside. Returns
    /// null when the path cannot be resolved.
    /// </summary>
    private static string? TryResolveRealPath(string full)
    {
        try
        {
            // "file:stream": resolve the file before the colon and keep the stream suffix for the
            // scope comparison. Without this a stream path would look like a not-yet-existing
            // path and skip the real-target check.
            var rootLength = Path.GetPathRoot(full)?.Length ?? 0;
            var streamIndex = full.IndexOf(':', rootLength);
            if (streamIndex >= 0)
            {
                var realBase = FsUtil.ResolveFinalPath(full.Substring(0, streamIndex));
                return realBase + full.Substring(streamIndex);
            }
            return FsUtil.ResolveFinalPath(full);
        }
        catch { return null; }
    }

    /// <summary>Real-target scope check (the lexical check is done by the callers).</summary>
    private bool IsAllowedResolvedLocked(string full)
    {
        var real = TryResolveRealPath(full);
        if (real == null) return false;

        if (IsAllowedLocked(real)) return true;

        // A root (or the active directory) may itself be a symlink/junction.
        foreach (var root in _roots)
        {
            var realRoot = TryResolveRealPath(root);
            if (realRoot != null && FsUtil.IsSameOrInside(realRoot, real)) return true;
        }
        if (_activeDir != null)
        {
            var realActive = TryResolveRealPath(_activeDir) ?? _activeDir;
            if (FsUtil.IsSameOrInside(realActive, real)) return true;
        }
        return false;
    }

    /// <summary>
    /// Full real-path check: the target itself AND its parent directory must resolve inside the
    /// allowed scope. The parent matters because writes create their temp file next to the target
    /// and rename / delete of a reparse point acts on the link entry in its parent directory; a
    /// path that goes through a junction to the outside and then back in via another link must not
    /// be authorized. A base path itself (a root or the active directory) is checked as a target
    /// only, since its parent is intentionally outside the scope.
    /// </summary>
    private bool IsAllowedRealLocked(string full)
    {
        if (!IsAllowedResolvedLocked(full)) return false;
        if (IsAllowedBaseLocked(full)) return true;

        string? parent;
        try { parent = Path.GetDirectoryName(full); }
        catch { return false; }
        if (string.IsNullOrEmpty(parent)) return false;
        return IsAllowedResolvedLocked(parent);
    }

    /// <summary>
    /// Scope check for local media: the lexical path must be allowed AND, after resolving
    /// symlinks / junctions component by component, the real target must still be inside an
    /// allowed root (or a root's own resolved target). The parent directory's real path must be
    /// allowed as well, so that link operations cannot act on an entry outside the workspace.
    /// </summary>
    public bool IsAllowedResolved(string? absolutePath)
    {
        if (!TryNormalizeExistingPath(absolutePath, out var full)) return false;

        lock (_gate)
        {
            if (!IsAllowedLocked(full)) return false;
            return IsAllowedRealLocked(full);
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
