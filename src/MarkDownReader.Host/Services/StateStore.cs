using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MarkDownReader.Host.Services;

/// <summary>
/// Persists %LOCALAPPDATA%\MarkDownReader\state.json.
/// state.save merges top-level keys into the in-memory state and writes the whole document
/// atomically, so backend-owned keys (e.g. windowBounds) and unknown frontend keys survive.
/// </summary>
public sealed class StateStore
{
    public const string WindowBoundsKey = "windowBounds";
    public const string GlassEnabledKey = "glassEnabled";
    private const string RootsKey = "roots";
    private const string ThemeKey = "theme";

    private readonly object _gate = new();
    private readonly string _statePath;
    private readonly string _directory;
    private JsonObject _state = new();

    public StateStore(string? statePath = null)
    {
        _statePath = string.IsNullOrWhiteSpace(statePath) ? HostPaths.StateFile : Path.GetFullPath(statePath);
        _directory = Path.GetDirectoryName(_statePath) ?? HostPaths.AppDataDirectory;
        Load();
    }

    public string StatePath => _statePath;

    private void Load()
    {
        try
        {
            Directory.CreateDirectory(_directory);
            if (!File.Exists(_statePath))
            {
                _state = new JsonObject();
                return;
            }

            var text = File.ReadAllText(_statePath, Encoding.UTF8);
            if (string.IsNullOrWhiteSpace(text))
            {
                _state = new JsonObject();
                return;
            }

            var node = JsonNode.Parse(text, documentOptions: new JsonDocumentOptions
            {
                AllowTrailingCommas = true,
                CommentHandling = JsonCommentHandling.Skip,
            });
            if (node is JsonObject obj)
            {
                _state = obj;
            }
            else
            {
                HostLog.Warn("state.json root is not an object; ignoring it.");
                BackupCorruptState();
                _state = new JsonObject();
            }
        }
        catch (Exception ex)
        {
            HostLog.Warn("Failed to load state.json; starting with empty state.", ex);
            BackupCorruptState();
            _state = new JsonObject();
        }
    }

    private void BackupCorruptState()
    {
        try
        {
            if (File.Exists(_statePath))
            {
                File.Copy(_statePath, _statePath + ".corrupt.bak", overwrite: true);
            }
        }
        catch
        {
            // best effort
        }
    }

    /// <summary>Deep clone of the persisted object, for app.getInit.</summary>
    public JsonNode? GetSnapshot()
    {
        lock (_gate)
        {
            return _state.DeepClone();
        }
    }

    /// <summary>
    /// Theme currently stored in state.json. Missing / invalid values default to "dark" (Night);
    /// persisted user choices of light, dark or sepia are respected.
    /// </summary>
    public string GetStoredTheme()
    {
        lock (_gate)
        {
            if (_state.TryGetPropertyValue(ThemeKey, out var node) && node is JsonValue value &&
                value.TryGetValue<string>(out var theme))
            {
                if (theme == "light" || theme == "dark" || theme == "sepia") return theme;
            }
            return "dark";
        }
    }

    /// <summary>Glass (Acrylic) setting from state.json. Defaults to true when missing / invalid.</summary>
    public bool GetGlassEnabled()
    {
        lock (_gate)
        {
            if (_state.TryGetPropertyValue(GlassEnabledKey, out var node) && node is JsonValue value &&
                value.TryGetValue<bool>(out var enabled))
            {
                return enabled;
            }
            return true;
        }
    }

    /// <summary>Roots currently stored in state.json (raw strings; caller normalizes / validates).</summary>
    public IReadOnlyList<string> GetStoredRoots()
    {
        lock (_gate)
        {
            return ExtractRootsLocked() ?? Array.Empty<string>();
        }
    }

    /// <summary>
    /// Best-effort path of the first-screen active tab for background prewarming. This mirrors
    /// the frontend's persisted metadata rules but never touches the filesystem. Returning null is
    /// safe: the frontend simply falls back to its normal fs.readFile path.
    /// </summary>
    public string? GetActiveTabPathForPrewarm()
    {
        lock (_gate)
        {
            var rawRoots = ExtractRootsLocked();
            if (rawRoots == null || rawRoots.Count == 0) return null;
            var roots = new List<string>();
            var rootKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var raw in rawRoots)
            {
                var normalized = NormalizePrewarmPath(raw);
                if (normalized.Length == 0) continue;
                var key = PrewarmPathKey(normalized);
                if (rootKeys.Add(key)) roots.Add(normalized);
            }
            if (roots.Count == 0) return null;

            var currentRoot = roots[0];
            if (TryGetJsonString(_state, "currentRoot", out var rawCurrentRoot))
            {
                var wantedKey = PrewarmPathKey(NormalizePrewarmPath(rawCurrentRoot));
                var matched = roots.FirstOrDefault(root =>
                    string.Equals(PrewarmPathKey(root), wantedKey, StringComparison.OrdinalIgnoreCase));
                if (matched != null) currentRoot = matched;
            }
            var currentRootKey = PrewarmPathKey(currentRoot);

            string? wantedTabId = null;
            if (_state["activeTabByRoot"] is JsonObject activeMap)
            {
                foreach (var pair in activeMap)
                {
                    if (!string.Equals(PrewarmPathKey(pair.Key), currentRootKey, StringComparison.OrdinalIgnoreCase)) continue;
                    if (pair.Value is JsonValue value && value.TryGetValue<string>(out var id) && !string.IsNullOrWhiteSpace(id))
                    {
                        wantedTabId = id;
                    }
                    break;
                }
            }

            if (_state["tabs"] is not JsonArray tabs) return null;
            string? firstPath = null;
            foreach (var item in tabs)
            {
                if (item is not JsonObject tab) continue;
                if (!TryGetJsonString(tab, "path", out var rawPath)) continue;
                var path = NormalizePrewarmPath(rawPath);
                if (path.Length == 0) continue;

                string tabRoot;
                if (TryGetJsonString(tab, "rootPath", out var rawTabRoot) &&
                    NormalizePrewarmPath(rawTabRoot) is { Length: > 0 } normalizedTabRoot &&
                    roots.Any(root => string.Equals(PrewarmPathKey(root), PrewarmPathKey(normalizedTabRoot), StringComparison.OrdinalIgnoreCase)))
                {
                    tabRoot = roots.First(root =>
                        string.Equals(PrewarmPathKey(root), PrewarmPathKey(normalizedTabRoot), StringComparison.OrdinalIgnoreCase));
                }
                else
                {
                    var alternative = FindDeepestPrewarmRoot(roots, path);
                    if (alternative == null) continue;
                    tabRoot = alternative;
                }

                if (!IsSameOrSubPrewarmPath(tabRoot, path)) continue;
                if (!string.Equals(PrewarmPathKey(tabRoot), currentRootKey, StringComparison.OrdinalIgnoreCase)) continue;
                firstPath ??= path;

                if (wantedTabId == null) continue;
                if (TryGetJsonString(tab, "id", out var storedId) &&
                    string.Equals(storedId, wantedTabId, StringComparison.OrdinalIgnoreCase))
                {
                    return path;
                }
                if (string.Equals("tab-" + PrewarmPathKey(path), wantedTabId, StringComparison.OrdinalIgnoreCase))
                {
                    return path;
                }
            }
            return firstPath;
        }
    }

    /// <summary>Whether persisted appearance really uses a custom wallpaper (avoid scanning for fluid).</summary>
    public bool NeedsWallpaperPreload()
    {
        lock (_gate)
        {
            if (_state["appearance"] is not JsonObject appearance) return false;
            if (TryGetJsonString(appearance, "selectedWallpaperId", out var selected) &&
                !string.IsNullOrWhiteSpace(selected))
            {
                return true;
            }
            return TryGetJsonString(appearance, "bgSource", out var bgSource) &&
                   (string.Equals(bgSource, "image", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(bgSource, "video", StringComparison.OrdinalIgnoreCase));
        }
    }

    private static bool TryGetJsonString(JsonObject obj, string name, out string value)
    {
        value = string.Empty;
        if (obj.TryGetPropertyValue(name, out var node) &&
            node is JsonValue jsonValue &&
            jsonValue.TryGetValue<string>(out var text))
        {
            value = text;
            return true;
        }
        return false;
    }

    private static string NormalizePrewarmPath(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return string.Empty;
        try
        {
            return Path.TrimEndingDirectorySeparator(Path.GetFullPath(raw.Trim()));
        }
        catch
        {
            return string.Empty;
        }
    }

    private static string PrewarmPathKey(string? path) =>
        NormalizePrewarmPath(path).ToLowerInvariant();

    private static bool IsSameOrSubPrewarmPath(string root, string candidate)
    {
        var rootKey = PrewarmPathKey(root).TrimEnd('\\');
        var candidateKey = PrewarmPathKey(candidate);
        if (rootKey.Length == 0) return false;
        return string.Equals(candidateKey, rootKey, StringComparison.OrdinalIgnoreCase) ||
               candidateKey.StartsWith(rootKey + "\\", StringComparison.OrdinalIgnoreCase);
    }

    private static string? FindDeepestPrewarmRoot(IReadOnlyList<string> roots, string path)
    {
        string? best = null;
        foreach (var root in roots)
        {
            if (!IsSameOrSubPrewarmPath(root, path)) continue;
            if (best == null || root.Length > best.Length) best = root;
        }
        return best;
    }

    private IReadOnlyList<string>? ExtractRootsLocked()
    {
        if (!_state.TryGetPropertyValue(RootsKey, out var node)) return null;
        if (node is not JsonArray array) return null;
        var list = new List<string>();
        foreach (var item in array)
        {
            if (item is JsonValue value && value.TryGetValue<string>(out var text) && !string.IsNullOrWhiteSpace(text))
            {
                list.Add(text);
            }
        }
        return list;
    }

    /// <summary>
    /// Merge top-level keys of a state.save payload into state.json atomically.
    /// Backend-owned windowBounds is never overwritten from the frontend payload.
    /// Returns the new roots list when the payload contained a "roots" array (possibly empty).
    /// </summary>
    public bool SaveFromFrontend(JsonElement incoming, out IReadOnlyList<string>? roots)
    {
        if (incoming.ValueKind != JsonValueKind.Object)
        {
            throw new BridgeException("INVALID_PARAMS", "state 必须是一个 JSON 对象。");
        }

        roots = null;
        lock (_gate)
        {
            var before = (JsonObject)_state.DeepClone();
            try
            {
                foreach (var property in incoming.EnumerateObject())
                {
                    if (string.Equals(property.Name, WindowBoundsKey, StringComparison.OrdinalIgnoreCase))
                    {
                        continue; // backend-owned key
                    }
                    if (string.Equals(property.Name, GlassEnabledKey, StringComparison.OrdinalIgnoreCase))
                    {
                        // Keep the glass setting through frontend state.save; only accept a real
                        // boolean, and if the payload omits it the persisted value stays untouched.
                        if (property.Value.ValueKind != JsonValueKind.True &&
                            property.Value.ValueKind != JsonValueKind.False)
                        {
                            continue;
                        }
                    }
                    _state[property.Name] = JsonNode.Parse(property.Value.GetRawText());
                }
                roots = ExtractRootsLocked();
                WriteAtomicLocked(_state);
                return true;
            }
            catch
            {
                _state = before;
                throw;
            }
        }
    }

    /// <summary>Persist the theme key without disturbing any other key (best effort).</summary>
    public void SaveTheme(string theme)
    {
        lock (_gate)
        {
            // Startup commonly re-applies the already persisted theme. Avoid a synchronous
            // WriteThrough + flush when the in-memory document would be unchanged.
            if (_state.TryGetPropertyValue(ThemeKey, out var existing) &&
                existing is JsonValue existingValue &&
                existingValue.TryGetValue<string>(out var storedTheme) &&
                storedTheme == theme)
            {
                return;
            }

            var before = (JsonObject)_state.DeepClone();
            try
            {
                _state["theme"] = theme;
                WriteAtomicLocked(_state);
            }
            catch (Exception ex)
            {
                _state = before;
                HostLog.Warn("Failed to persist theme in state.json.", ex);
            }
        }
    }

    /// <summary>Persist the glass / Acrylic switch without disturbing any other key (best effort).</summary>
    public void SaveGlassEnabled(bool enabled)
    {
        lock (_gate)
        {
            if (_state.TryGetPropertyValue(GlassEnabledKey, out var existing) &&
                existing is JsonValue existingValue &&
                existingValue.TryGetValue<bool>(out var storedEnabled) &&
                storedEnabled == enabled)
            {
                return;
            }

            var before = (JsonObject)_state.DeepClone();
            try
            {
                _state[GlassEnabledKey] = enabled;
                WriteAtomicLocked(_state);
            }
            catch (Exception ex)
            {
                _state = before;
                HostLog.Warn("Failed to persist glassEnabled in state.json.", ex);
            }
        }
    }

    public WindowBoundsState? GetWindowBounds()
    {
        lock (_gate)
        {
            if (!_state.TryGetPropertyValue(WindowBoundsKey, out var node) || node is not JsonObject) return null;
            try
            {
                var bounds = node.Deserialize<WindowBoundsState>(JsonDefaults.Options);
                if (bounds == null) return null;
                if (!double.IsFinite(bounds.Left) || !double.IsFinite(bounds.Top) ||
                    !double.IsFinite(bounds.Width) || !double.IsFinite(bounds.Height)) return null;
                if (bounds.Width < 100 || bounds.Height < 100) return null;
                return bounds;
            }
            catch
            {
                return null;
            }
        }
    }

    public void SaveWindowBounds(WindowBoundsState bounds)
    {
        if (bounds == null) return;
        lock (_gate)
        {
            var before = (JsonObject)_state.DeepClone();
            try
            {
                _state[WindowBoundsKey] = JsonSerializer.SerializeToNode(bounds, JsonDefaults.Options);
                WriteAtomicLocked(_state);
            }
            catch (Exception ex)
            {
                _state = before;
                HostLog.Warn("Failed to persist window bounds in state.json.", ex);
            }
        }
    }

    /// <summary>Write the state document atomically (same-directory temp file + flush + replace). Caller holds _gate.</summary>
    private void WriteAtomicLocked(JsonObject state)
    {
        Directory.CreateDirectory(_directory);
        var json = state.ToJsonString(JsonDefaults.StateFileOptions);
        var bytes = FsUtil.Utf8LooseNoBom.GetBytes(json);
        var temp = Path.Combine(_directory, $".mdr-{Guid.NewGuid():N}.tmp");
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            {
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, _statePath, overwrite: true);
            temp = string.Empty;
        }
        catch (Exception ex) when (ex is not BridgeException)
        {
            throw new BridgeException("IO_ERROR", "写入状态文件失败：" + ex.Message, ex);
        }
        finally
        {
            if (!string.IsNullOrEmpty(temp))
            {
                try { File.Delete(temp); } catch { /* best effort cleanup */ }
            }
        }
    }
}
