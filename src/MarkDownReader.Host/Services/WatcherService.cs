using System.IO;

namespace MarkDownReader.Host.Services;

/// <summary>
/// FileSystemWatcher wrapper with a 120 ms trailing debounce capped at 400 ms from the first
/// event of a batch, self-write suppression, hash-based dedupe, atomic-save / rename handling and
/// short backoff retries when a file is temporarily locked (ProbeKind.Unknown). Emits
/// <see cref="FsChangedPayload"/> objects (the owner turns them into the <c>fs:changed</c>
/// event on the UI dispatcher).
/// </summary>
public sealed class WatcherService : IDisposable
{
    /// <summary>Trailing debounce after the most recent relevant event.</summary>
    private const int DebounceMs = 120;
    /// <summary>Upper bound for a batch, so continuous writes can never starve a refresh.</summary>
    private const int MaxDebounceWaitMs = 400;
    /// <summary>Per-path retry delays (ms) when a probe cannot decide because the file is locked.</summary>
    private static readonly int[] RetryDelaysMs = { 250, 600, 1200 };
    private const int MaxRetryAttempts = 3;
    private static readonly TimeSpan SelfWriteTtl = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan SilentTtl = TimeSpan.FromSeconds(6);

    private enum FsEventKind
    {
        Changed,
        Created,
        Deleted,
        Renamed,
    }

    private enum UpsertHint
    {
        Auto,
        Created,
        Changed,
    }

    private enum ProbeKind
    {
        Missing,
        File,
        Directory,
        Unknown,
    }

    private readonly record struct PendingEvent(FsEventKind Kind, string Path, string? OldPath);

    private readonly record struct ProbeResult(ProbeKind Kind, string? Sha256, long? Size, long? MtimeMs)
    {
        public bool Exists => Kind is ProbeKind.File or ProbeKind.Directory;
        public bool IsDirectory => Kind == ProbeKind.Directory;
    }

    private sealed class KnownEntry
    {
        public bool Exists { get; init; }
        public bool IsDirectory { get; init; }
        public string? Sha256 { get; init; }
        public long? Size { get; set; }
        public long? MtimeMs { get; set; }

        public static KnownEntry Absent(bool isDirectory) => new() { Exists = false, IsDirectory = isDirectory };

        public static KnownEntry FromProbe(ProbeResult probe) => new()
        {
            Exists = probe.Exists,
            IsDirectory = probe.IsDirectory,
            Sha256 = probe.Sha256,
            Size = probe.Size,
            MtimeMs = probe.MtimeMs,
        };
    }

    private sealed class SuppressionEntry
    {
        public string FullPath { get; init; } = string.Empty;
        public string PathKey { get; init; } = string.Empty;
        /// <summary>When null the entry suppresses any content at the path (structural self-operation).</summary>
        public string? Sha256 { get; init; }
        public DateTime ExpiresAtUtc { get; init; }
        public bool IncludeChildren { get; init; }
    }

    private readonly object _gate = new();
    private readonly SemaphoreSlim _flushGate = new(1, 1);

    private readonly List<PendingEvent> _pending = new();
    private readonly Dictionary<string, KnownEntry> _known = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<SuppressionEntry> _suppressions = new();
    private readonly Dictionary<string, int> _retryCounts = new(StringComparer.OrdinalIgnoreCase);

    private FileSystemWatcher? _watcher;
    private string? _root;
    private Timer? _timer;
    private Action<FsChangedPayload>? _emit;
    private bool _disposed;
    private bool _rescanPending;
    private int _session;
    /// <summary>UTC time of the first event in the pending batch (default = no pending batch).</summary>
    private DateTime _batchFirstEventUtc;

    public WatcherService(Action<FsChangedPayload>? emit = null)
    {
        _emit = emit;
    }

    public void SetEmitter(Action<FsChangedPayload>? emit)
    {
        lock (_gate)
        {
            _emit = emit;
        }
    }

    public string? CurrentRoot
    {
        get
        {
            lock (_gate) return _root;
        }
    }

    /// <summary>
    /// Record the state of a file the UI has just read, so the watcher knows it already existed.
    /// This lets the first external atomic overwrite (temp name -> target) be recognised as an
    /// in-place change of a known file instead of an unknown-to-unknown rename. It does not emit
    /// anything and is ignored when the file is outside the currently watched root.
    /// </summary>
    public void RememberFile(string path, string sha256, long size, long mtimeMs)
    {
        string full;
        string key;
        try
        {
            full = FsUtil.NormalizeFullPath(path);
            key = FsUtil.PathKey(path);
        }
        catch
        {
            return;
        }
        lock (_gate)
        {
            if (_disposed || _root == null || _watcher == null) return;
            if (!IsVisibleRealPath(_root, full)) return;
            _known[key] = new KnownEntry
            {
                Exists = true,
                IsDirectory = false,
                Sha256 = sha256,
                Size = size,
                MtimeMs = mtimeMs,
            };
        }
    }

    // ================================================================== self-operation suppression

    public void SuppressSelfWrite(string path, string sha256)
    {
        AddSuppression(path, sha256, SelfWriteTtl, includeChildren: false);
    }

    public void SuppressCreatedDirectory(string path)
    {
        AddSuppression(path, null, SilentTtl, includeChildren: false);
    }

    public void SuppressRename(string oldPath, string newPath, bool isDirectory)
    {
        AddSuppression(oldPath, null, SilentTtl, includeChildren: isDirectory);
        AddSuppression(newPath, null, SilentTtl, includeChildren: false);
    }

    public void SuppressDeleted(string path, bool isDirectory)
    {
        AddSuppression(path, null, SilentTtl, includeChildren: isDirectory);
    }

    private void AddSuppression(string path, string? sha256, TimeSpan ttl, bool includeChildren)
    {
        string full;
        try { full = FsUtil.NormalizeFullPath(path); }
        catch { return; }
        lock (_gate)
        {
            if (_disposed) return;
            var now = DateTime.UtcNow;
            PruneSuppressionsLocked(now);
            _suppressions.Add(new SuppressionEntry
            {
                FullPath = full,
                PathKey = full.ToLowerInvariant(),
                Sha256 = sha256,
                ExpiresAtUtc = now + ttl,
                IncludeChildren = includeChildren,
            });
        }
    }

    private void PruneSuppressionsLocked(DateTime now)
    {
        if (_suppressions.Count == 0) return;
        _suppressions.RemoveAll(entry => entry.ExpiresAtUtc <= now);
    }

    private bool IsSilentExactLocked(string pathKey, DateTime now)
    {
        foreach (var entry in _suppressions)
        {
            if (entry.ExpiresAtUtc <= now || entry.Sha256 != null) continue;
            if (entry.PathKey.Equals(pathKey, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    /// <summary>Suppression check for an existing file/directory state (hash-specific self-writes or structural ops).</summary>
    private bool IsSuppressedStateLocked(string fullPath, string pathKey, ProbeResult state, DateTime now)
    {
        foreach (var entry in _suppressions)
        {
            if (entry.ExpiresAtUtc <= now) continue;
            if (entry.Sha256 != null)
            {
                if (entry.IncludeChildren) continue;
                if (!state.IsDirectory && state.Sha256 != null &&
                    entry.PathKey.Equals(pathKey, StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(entry.Sha256, state.Sha256, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            else
            {
                if (entry.IncludeChildren)
                {
                    if (FsUtil.IsSameOrInside(entry.FullPath, fullPath)) return true;
                }
                else if (entry.PathKey.Equals(pathKey, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
        }
        return false;
    }

    /// <summary>Suppression check for a path that is currently missing. Hash-specific self-writes never match missing paths.</summary>
    private bool IsSuppressedMissingLocked(string fullPath, string pathKey, DateTime now)
    {
        foreach (var entry in _suppressions)
        {
            if (entry.ExpiresAtUtc <= now || entry.Sha256 != null) continue;
            if (entry.IncludeChildren)
            {
                if (FsUtil.IsSameOrInside(entry.FullPath, fullPath)) return true;
            }
            else if (entry.PathKey.Equals(pathKey, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        return false;
    }

    // ================================================================== start / stop

    /// <summary>Switch the watcher to a single root (old watcher is disposed first). Does not touch WorkspacePolicy.</summary>
    public WatchRootResult WatchRoot(string rootPath, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(rootPath) || !Path.IsPathFullyQualified(rootPath.Trim()))
        {
            throw new BridgeException("INVALID_PATH", "监听目录必须使用绝对路径。");
        }

        string rootFull;
        try
        {
            rootFull = Path.TrimEndingDirectorySeparator(Path.GetFullPath(rootPath.Trim()));
        }
        catch (Exception ex)
        {
            throw new BridgeException("INVALID_PATH", "监听目录路径无效。", ex);
        }

        FileAttributes attributes;
        try
        {
            attributes = File.GetAttributes(rootFull);
        }
        catch (FileNotFoundException ex)
        {
            throw new BridgeException("NOT_FOUND", $"监听目录不存在: {rootFull}", ex);
        }
        catch (DirectoryNotFoundException ex)
        {
            throw new BridgeException("NOT_FOUND", $"监听目录不存在: {rootFull}", ex);
        }
        catch (UnauthorizedAccessException ex)
        {
            throw new BridgeException("ACCESS_DENIED", $"没有权限访问监听目录: {rootFull}", ex);
        }
        catch (IOException ex)
        {
            throw new BridgeException("IO_ERROR", $"无法访问监听目录: {rootFull}（{ex.Message}）", ex);
        }
        if ((attributes & FileAttributes.Directory) == 0)
        {
            throw new BridgeException("NOT_A_DIRECTORY", $"监听路径不是文件夹: {rootFull}");
        }

        FileSystemWatcher? oldWatcher;
        int session;
        lock (_gate)
        {
            if (_disposed)
            {
                throw new BridgeException("CANCELLED", "应用正在关闭，无法启动目录监听。");
            }
            oldWatcher = _watcher;
            _watcher = null;
            _session++;
            session = _session;
            _root = rootFull;
            _pending.Clear();
            _known.Clear();
            _retryCounts.Clear();
            _batchFirstEventUtc = default;
            _rescanPending = false;
            _timer?.Change(Timeout.Infinite, Timeout.Infinite);
        }
        DisposeWatcher(oldWatcher);

        FileSystemWatcher watcher;
        try
        {
            watcher = new FileSystemWatcher(rootFull)
            {
                IncludeSubdirectories = true,
                Filter = "*",
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName |
                               NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.CreationTime,
            };
            ApplyWatcherBufferSize(watcher);
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or PlatformNotSupportedException)
        {
            lock (_gate)
            {
                if (session == _session)
                {
                    _root = null;
                }
            }
            throw new BridgeException("IO_ERROR", $"无法创建目录监听: {rootFull}（{ex.Message}）", ex);
        }

        watcher.Changed += (_, e) => Enqueue(session, FsEventKind.Changed, e.FullPath);
        watcher.Created += (_, e) => Enqueue(session, FsEventKind.Created, e.FullPath);
        watcher.Deleted += (_, e) => Enqueue(session, FsEventKind.Deleted, e.FullPath);
        watcher.Renamed += (_, e) => Enqueue(session, FsEventKind.Renamed, e.FullPath, e.OldFullPath);
        watcher.Error += (_, e) => EnqueueError(session, e);

        lock (_gate)
        {
            if (_disposed || session != _session)
            {
                // Disposed or superseded while building the watcher.
                watcher.Dispose();
                throw new BridgeException("CANCELLED", "目录监听已取消。");
            }
            _watcher = watcher;
        }

        try
        {
            watcher.EnableRaisingEvents = true;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException or PlatformNotSupportedException)
        {
            lock (_gate)
            {
                if (ReferenceEquals(_watcher, watcher))
                {
                    _watcher = null;
                    _root = null;
                }
            }
            try { watcher.Dispose(); } catch { /* ignore */ }
            throw new BridgeException("IO_ERROR", $"无法启动目录监听: {rootFull}（{ex.Message}）", ex);
        }

        HostLog.Info($"Watching root: {rootFull} (session {session})");
        return new WatchRootResult { RootPath = rootFull, Watching = true };
    }

    /// <summary>Dispose the FileSystemWatcher and cancel pending debounce work (watcher.stop).</summary>
    public void StopWatching()
    {
        FileSystemWatcher? oldWatcher;
        lock (_gate)
        {
            _session++;
            oldWatcher = _watcher;
            _watcher = null;
            _root = null;
            _pending.Clear();
            _known.Clear();
            _retryCounts.Clear();
            _batchFirstEventUtc = default;
            _rescanPending = false;
            _timer?.Change(Timeout.Infinite, Timeout.Infinite);
        }
        DisposeWatcher(oldWatcher);
        HostLog.Info("Watcher stopped.");
    }

    public void Dispose()
    {
        FileSystemWatcher? oldWatcher;
        Timer? timer;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            _session++;
            oldWatcher = _watcher;
            _watcher = null;
            _root = null;
            _pending.Clear();
            _known.Clear();
            _retryCounts.Clear();
            _batchFirstEventUtc = default;
            _suppressions.Clear();
            _rescanPending = false;
            timer = _timer;
            _timer = null;
            _emit = null;
        }
        try { timer?.Dispose(); } catch { /* ignore */ }
        DisposeWatcher(oldWatcher);
    }

    private static void DisposeWatcher(FileSystemWatcher? watcher)
    {
        if (watcher == null) return;
        try
        {
            watcher.EnableRaisingEvents = false;
            watcher.Dispose();
        }
        catch
        {
            // ignore disposal races
        }
    }

    /// <summary>
    /// Prefer a large watch buffer so bursts of events are not dropped. Some filesystems (network
    /// shares, older Windows builds) reject 256 KB, so fall back to the classic 64 KB and finally
    /// keep the platform default when even that is refused.
    /// </summary>
    private static void ApplyWatcherBufferSize(FileSystemWatcher watcher)
    {
        try
        {
            watcher.InternalBufferSize = 256 * 1024;
            return;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or PlatformNotSupportedException or NotSupportedException or UnauthorizedAccessException)
        {
            // fall through to the 64 KB fallback
        }

        try
        {
            watcher.InternalBufferSize = 64 * 1024;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or PlatformNotSupportedException or NotSupportedException or UnauthorizedAccessException)
        {
            // keep the platform default; the watcher is still usable
        }
    }

    // ================================================================== event intake + debounce

    private void Enqueue(int session, FsEventKind kind, string? path, string? oldPath = null)
    {
        if (string.IsNullOrEmpty(path)) return;
        lock (_gate)
        {
            if (_disposed || session != _session || _root == null || _watcher == null) return;

            // Cheap pre-filter BEFORE touching the pending list or the debounce timer, so noise
            // (ignored build/cache directories, temp files, paths outside the root) can never
            // reset or starve the debounce for a real document edit.
            var root = _root;
            if (kind == FsEventKind.Renamed)
            {
                // Keep a rename when either side is a real, visible path: this preserves the
                // "temp -> target" atomic-save chain and "target -> temp/ignored/outside" moves.
                if (IsIgnoredOrTempPath(root, path) && IsIgnoredOrTempPath(root, oldPath)) return;
            }
            else
            {
                if (!FsUtil.IsSameOrInside(root, path)) return;
                if (FsUtil.IsInIgnoredDirectory(root, path)) return;
                if (IsTempPath(path)) return;
            }

            if (_pending.Count == 0 || _batchFirstEventUtc == default)
            {
                _batchFirstEventUtc = DateTime.UtcNow;
            }
            _pending.Add(new PendingEvent(kind, path, oldPath));
            ArmTimerLocked();
        }
    }

    private void EnqueueError(int session, ErrorEventArgs args)
    {
        try
        {
            var exception = args.GetException();
            HostLog.Warn($"FileSystemWatcher error: {exception?.Message ?? "unknown"}");
        }
        catch
        {
            // ignore logging failures
        }
        lock (_gate)
        {
            if (_disposed || session != _session || _root == null) return;
            _rescanPending = true;
            _pending.Clear(); // a rescan supersedes pending work
            _batchFirstEventUtc = DateTime.UtcNow;
            ArmTimerLocked();
        }
    }

    private void ArmTimerLocked()
    {
        if (_disposed) return;
        if (_timer == null)
        {
            _timer = new Timer(static state => ((WatcherService)state!).OnTimer(), this, Timeout.Infinite, Timeout.Infinite);
        }

        // Trailing debounce of DebounceMs, but a batch never waits longer than MaxDebounceWaitMs
        // from its first event: continuous write bursts / unrelated churn cannot starve it.
        var now = DateTime.UtcNow;
        if (_batchFirstEventUtc == default) _batchFirstEventUtc = now;
        var elapsedMs = (now - _batchFirstEventUtc).TotalMilliseconds;
        var remainingMs = Math.Min(DebounceMs, MaxDebounceWaitMs - elapsedMs);
        if (remainingMs <= 0) remainingMs = 0;
        var dueMs = (int)Math.Ceiling(remainingMs);
        try
        {
            _timer.Change(dueMs, Timeout.Infinite);
        }
        catch (ObjectDisposedException)
        {
            // disposing concurrently
        }
    }

    private void OnTimer()
    {
        _ = FlushAsync();
    }

    private bool IsCurrent(int session)
    {
        lock (_gate)
        {
            return !_disposed && session == _session;
        }
    }

    private async Task FlushAsync()
    {
        try
        {
            await _flushGate.WaitAsync().ConfigureAwait(false);
            try
            {
                List<PendingEvent> batch;
                string? root;
                int session;
                bool rescan;
                lock (_gate)
                {
                    batch = _pending.ToList();
                    _pending.Clear();
                    // The next event starts a fresh debounce window; new events that arrive while
                    // this batch is being processed set a new first-event time in Enqueue.
                    _batchFirstEventUtc = default;
                    root = _root;
                    session = _session;
                    rescan = _rescanPending;
                    _rescanPending = false;
                }

                if (root == null || !IsCurrent(session)) return;

                if (rescan)
                {
                    lock (_gate)
                    {
                        if (_disposed || session != _session) return;
                        _known.Clear();
                    }
                    Emit(new FsChangedPayload { Kind = "rescan", Path = root, Exists = true, IsDirectory = true }, session);
                    return;
                }

                if (batch.Count == 0) return;
                await ProcessBatchAsync(batch, root, session).ConfigureAwait(false);
            }
            finally
            {
                _flushGate.Release();
            }
        }
        catch (Exception ex)
        {
            HostLog.Error("Watcher flush failed.", ex);
        }
    }

    // ================================================================== batch processing

    private async Task ProcessBatchAsync(List<PendingEvent> batch, string root, int session)
    {
        // 0) Remember which paths got a Created event in this batch. A rename of a file that was
        //    created in the very same batch over an existing target is an atomic overwrite and
        //    must not be reported as a rename (the temp source was never a user-visible file).
        var createdInBatch = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var ev in batch)
        {
            if (ev.Kind != FsEventKind.Created) continue;
            var key = SafePathKey(ev.Path);
            if (key.Length > 0) createdInBatch.Add(key);
        }

        // 1) Rename chains first, so that "temp -> target" or "old -> new" is reflected before
        //    any companion Changed/Created/Deleted events are deduped against known state.
        var renames = batch.Where(e => e.Kind == FsEventKind.Renamed && !string.IsNullOrEmpty(e.OldPath)).ToList();
        foreach (var chain in BuildRenameChains(renames))
        {
            if (!IsCurrent(session)) return;
            await ProcessRenameChainAsync(chain.Start, chain.End, root, session, createdInBatch).ConfigureAwait(false);
        }

        // 2) Plain events: merge duplicates per path and refresh Markdown/text files first.
        foreach (var ev in MergePlainEvents(batch))
        {
            if (!IsCurrent(session)) return;

            var path = ev.Path;
            if (string.IsNullOrEmpty(path)) continue;
            if (!FsUtil.IsSameOrInside(root, path)) continue;
            if (FsUtil.IsInIgnoredDirectory(root, path)) continue;
            if (IsTempPath(path)) continue;

            switch (ev.Kind)
            {
                case FsEventKind.Created:
                    await UpsertAsync(path, UpsertHint.Created, session).ConfigureAwait(false);
                    break;
                case FsEventKind.Changed:
                    await UpsertAsync(path, UpsertHint.Changed, session).ConfigureAwait(false);
                    break;
                case FsEventKind.Deleted:
                    await DeletedOrUpsertAsync(path, session).ConfigureAwait(false);
                    break;
            }
        }
    }

    private sealed class PlainBatchEntry
    {
        public string Path = string.Empty;
        public FsEventKind LastKind;
        public bool SawCreated;
        public int LastIndex;
    }

    /// <summary>
    /// Collapse non-rename events of one batch by path: the last event type wins, a Created seen
    /// anywhere in the group overrides Changed (create + write bursts are one create), and a
    /// final Deleted stays Deleted. Text/Markdown files are returned first so the document the
    /// user is reading is always refreshed before other files in the same batch.
    /// </summary>
    private static List<PendingEvent> MergePlainEvents(IReadOnlyList<PendingEvent> batch)
    {
        var byKey = new Dictionary<string, PlainBatchEntry>(StringComparer.OrdinalIgnoreCase);
        var entries = new List<PlainBatchEntry>();

        for (var i = 0; i < batch.Count; i++)
        {
            var ev = batch[i];
            if (ev.Kind == FsEventKind.Renamed) continue;
            var key = SafePathKey(ev.Path);
            if (key.Length == 0) continue;

            if (!byKey.TryGetValue(key, out var entry))
            {
                entry = new PlainBatchEntry();
                byKey[key] = entry;
                entries.Add(entry);
            }
            entry.Path = ev.Path;
            entry.LastKind = ev.Kind;
            entry.LastIndex = i;
            if (ev.Kind == FsEventKind.Created) entry.SawCreated = true;
        }

        return entries
            .OrderBy(e => FsUtil.IsTextFile(e.Path) ? 0 : 1)
            .ThenBy(e => e.LastIndex)
            .Select(e =>
            {
                FsEventKind kind;
                if (e.LastKind == FsEventKind.Deleted) kind = FsEventKind.Deleted;
                else if (e.LastKind == FsEventKind.Created || e.SawCreated) kind = FsEventKind.Created;
                else kind = FsEventKind.Changed;
                return new PendingEvent(kind, e.Path, null);
            })
            .ToList();
    }

    /// <summary>
    /// Follow renames in order: if a later rename's old path equals the current end, the chain
    /// continues. Renames of the same key that occur before a re-creation are NOT chained (so a
    /// "target -> backup, temp -> target" pattern stays two independent moves).
    /// </summary>
    private static List<(string Start, string End)> BuildRenameChains(IReadOnlyList<PendingEvent> renames)
    {
        var chains = new List<(string Start, string End)>();
        var consumed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        for (var i = 0; i < renames.Count; i++)
        {
            var first = renames[i];
            if (first.OldPath == null) continue;
            var startKey = SafePathKey(first.OldPath);
            if (startKey.Length == 0 || consumed.Contains(startKey)) continue;
            consumed.Add(startKey);

            var end = first.Path;
            var cursor = i;
            var guard = 0;
            while (guard++ < 64)
            {
                var endKey = SafePathKey(end);
                var nextIndex = -1;
                for (var j = cursor + 1; j < renames.Count; j++)
                {
                    var candidateOld = renames[j].OldPath;
                    if (candidateOld != null &&
                        string.Equals(SafePathKey(candidateOld), endKey, StringComparison.OrdinalIgnoreCase))
                    {
                        nextIndex = j;
                        break;
                    }
                }
                if (nextIndex < 0) break;

                var next = renames[nextIndex];
                if (next.OldPath != null) consumed.Add(SafePathKey(next.OldPath));
                end = next.Path;
                cursor = nextIndex;
                if (!consumed.Add(SafePathKey(end))) break; // cycle guard
            }

            chains.Add((first.OldPath, end));
        }
        return chains;
    }

    private async Task ProcessRenameChainAsync(
        string start,
        string end,
        string root,
        int session,
        IReadOnlySet<string> createdInBatch)
    {
        var startVisible = IsVisibleRealPath(root, start);
        var endVisible = IsVisibleRealPath(root, end);

        if (!startVisible)
        {
            // temp -> target (atomic save) or an ignored/outside path moved into the root.
            if (endVisible)
            {
                await UpsertAsync(end, UpsertHint.Auto, session).ConfigureAwait(false);
            }
            return;
        }

        if (!endVisible)
        {
            // A real file moved to a temp name is treated as an implementation detail (ignored).
            // A file moved out of the root / into an ignored dir appears as deleted.
            if (!IsTempPath(end))
            {
                await DeletedOrUpsertAsync(start, session).ConfigureAwait(false);
            }
            return;
        }

        var startKey = SafePathKey(start);
        var endKey = SafePathKey(end);

        // Case-only rename ("a.md" -> "A.md"): the old path still "exists" on a case-insensitive
        // filesystem, but this is not a backup/replace pattern.
        if (startKey.Length > 0 && startKey.Equals(endKey, StringComparison.OrdinalIgnoreCase))
        {
            var caseProbe = await ProbeAsync(end).ConfigureAwait(false);
            if (!IsCurrent(session) || caseProbe.Kind == ProbeKind.Unknown) return;
            ClearRetry(end);
            if (caseProbe.Kind == ProbeKind.Missing)
            {
                await DeletedOrUpsertAsync(start, session).ConfigureAwait(false);
                return;
            }

            lock (_gate)
            {
                if (_disposed || session != _session) return;
                var now = DateTime.UtcNow;
                PruneSuppressionsLocked(now);
                _known[endKey] = KnownEntry.FromProbe(caseProbe);
                if (IsSilentExactLocked(startKey, now)) return;
            }
            Emit(new FsChangedPayload
            {
                Kind = "renamed",
                Path = end,
                OldPath = start,
                Exists = true,
                IsDirectory = caseProbe.IsDirectory,
                Sha256 = caseProbe.Sha256,
                Size = caseProbe.Size,
                MtimeMs = caseProbe.MtimeMs,
            }, session);
            return;
        }

        // Atomic overwrite ("temp -> existing target"): the source was never a user-visible file.
        // Either it was created and renamed within this same batch, or it has never been known to
        // the watcher while the target was already known to exist (unknown temp naming scheme).
        // Apply the new content to the target in place and emit no "renamed" event, so an open
        // target tab can never be missed by rename-based tab matching.
        var atomicOverwrite = false;
        lock (_gate)
        {
            if (_disposed || session != _session) return;
            if (startKey.Length > 0 && endKey.Length > 0 &&
                _known.TryGetValue(endKey, out var knownEnd) && knownEnd != null && knownEnd.Exists)
            {
                atomicOverwrite = createdInBatch.Contains(startKey) || !_known.ContainsKey(startKey);
            }
        }
        if (atomicOverwrite)
        {
            lock (_gate)
            {
                if (_disposed || session != _session) return;
                // The temp source was never reported as a real file. Remember it as absent so
                // companion Created/Changed/Deleted events for it in this batch stay silent.
                if (!_known.ContainsKey(startKey))
                {
                    _known[startKey] = KnownEntry.Absent(false);
                }
            }
            await UpsertAsync(end, UpsertHint.Auto, session).ConfigureAwait(false);
            return;
        }

        // Backup/replace pattern: "target -> backup" followed by "temp -> target". The original
        // path exists again at flush time, so surface the net effect as an in-place change
        // (plus the backup as created) rather than renaming the open tab to the backup file.
        if (PathExistsQuick(start))
        {
            await UpsertAsync(start, UpsertHint.Auto, session).ConfigureAwait(false);
            if (!IsCurrent(session)) return;
            await UpsertAsync(end, UpsertHint.Auto, session).ConfigureAwait(false);
            return;
        }

        var endProbe = await ProbeAsync(end).ConfigureAwait(false);
        if (!IsCurrent(session)) return;
        if (endProbe.Kind == ProbeKind.Unknown) return;
        ClearRetry(end);
        if (endProbe.Kind == ProbeKind.Missing)
        {
            await DeletedOrUpsertAsync(start, session).ConfigureAwait(false);
            return;
        }

        FsChangedPayload? payload = null;
        lock (_gate)
        {
            if (_disposed || session != _session) return;
            var now = DateTime.UtcNow;
            PruneSuppressionsLocked(now);

            var hadStart = _known.TryGetValue(startKey, out var previousStart);
            var hadEnd = _known.TryGetValue(endKey, out var previousEnd);

            var suppressed = IsSilentExactLocked(startKey, now) || IsSilentExactLocked(endKey, now);
            var alreadyReported = hadStart && previousStart != null && !previousStart.Exists &&
                                  hadEnd && previousEnd != null && previousEnd.Exists &&
                                  previousEnd.IsDirectory == endProbe.IsDirectory &&
                                  (endProbe.IsDirectory ||
                                   string.Equals(previousEnd.Sha256, endProbe.Sha256, StringComparison.OrdinalIgnoreCase));

            _known[startKey] = KnownEntry.Absent(endProbe.IsDirectory);
            _known[endKey] = KnownEntry.FromProbe(endProbe);

            if (suppressed || alreadyReported) return;

            payload = new FsChangedPayload
            {
                Kind = "renamed",
                Path = end,
                OldPath = start,
                Exists = true,
                IsDirectory = endProbe.IsDirectory,
                Sha256 = endProbe.Sha256,
                Size = endProbe.Size,
                MtimeMs = endProbe.MtimeMs,
            };
        }

        if (payload != null) Emit(payload, session);
    }

    private async Task UpsertAsync(string path, UpsertHint hint, int session)
    {
        var probe = await ProbeAsync(path).ConfigureAwait(false);
        if (!IsCurrent(session)) return;

        if (probe.Kind == ProbeKind.Unknown)
        {
            // File still locked / unreadable after ProbeAsync's own IO retries: keep the intent and
            // re-enqueue this path later instead of silently dropping the change. Auto behaves
            // like Created for an unknown path (Created/Changed are handled identically by the UI).
            ScheduleRetry(path, session, hint == UpsertHint.Changed ? FsEventKind.Changed : FsEventKind.Created);
            return;
        }
        ClearRetry(path);
        if (probe.Kind == ProbeKind.Missing)
        {
            await ApplyMissingAsync(path, session).ConfigureAwait(false);
            return;
        }
        await ApplyUpsertAsync(path, hint, probe, session).ConfigureAwait(false);
    }

    private async Task DeletedOrUpsertAsync(string path, int session)
    {
        var probe = await ProbeAsync(path).ConfigureAwait(false);
        if (!IsCurrent(session)) return;

        if (probe.Kind == ProbeKind.Unknown)
        {
            // Re-enqueue as Deleted so the retry resolves to deleted or upserted, whichever the
            // file's state is once the lock is released.
            ScheduleRetry(path, session, FsEventKind.Deleted);
            return;
        }
        ClearRetry(path);
        if (probe.Kind == ProbeKind.Missing)
        {
            await ApplyMissingAsync(path, session).ConfigureAwait(false);
            return;
        }
        await ApplyUpsertAsync(path, UpsertHint.Auto, probe, session).ConfigureAwait(false);
    }

    // ================================================================== lock-conflict retries

    /// <summary>
    /// A probe could not decide (the file was locked / inaccessible after all IO retries). Keep the
    /// intent and re-enqueue the path after a short backoff (250 / 600 / 1200 ms, at most 3 times)
    /// as long as this watcher session is still alive. Without this, a transient lock silently
    /// dropped the only notification for a change.
    /// </summary>
    private void ScheduleRetry(string path, int session, FsEventKind kind)
    {
        string key;
        int delayMs;
        lock (_gate)
        {
            if (_disposed || session != _session) return;
            key = SafePathKey(path);
            if (key.Length == 0) return;

            _retryCounts.TryGetValue(key, out var retryCount);
            if (retryCount >= MaxRetryAttempts)
            {
                _retryCounts.Remove(key);
                HostLog.Warn($"Watcher gave up retrying locked path after {MaxRetryAttempts} attempts: {path}");
                return;
            }
            delayMs = RetryDelaysMs[retryCount];
            _retryCounts[key] = retryCount + 1;
        }

        _ = RetryAfterDelayAsync(path, kind, session, delayMs);
    }

    private async Task RetryAfterDelayAsync(string path, FsEventKind kind, int session, int delayMs)
    {
        try
        {
            await Task.Delay(delayMs).ConfigureAwait(false);
        }
        catch
        {
            return;
        }

        lock (_gate)
        {
            // A root switch / stop / dispose invalidates the scheduled retry.
            if (_disposed || session != _session || _root == null || _watcher == null) return;
        }

        try
        {
            Enqueue(session, kind, path);
        }
        catch (Exception ex)
        {
            HostLog.Warn("Watcher retry enqueue failed: " + ex.Message);
        }
    }

    /// <summary>Clear the retry counter for a path once a probe produced a definitive state.</summary>
    private void ClearRetry(string path)
    {
        var key = SafePathKey(path);
        if (key.Length == 0) return;
        lock (_gate)
        {
            if (_retryCounts.Count > 0) _retryCounts.Remove(key);
        }
    }

    private Task ApplyUpsertAsync(string path, UpsertHint hint, ProbeResult probe, int session)
    {
        FsChangedPayload? payload = null;
        lock (_gate)
        {
            if (_disposed || session != _session) return Task.CompletedTask;
            var now = DateTime.UtcNow;
            PruneSuppressionsLocked(now);

            var key = FsUtil.PathKey(path);
            _known.TryGetValue(key, out var previous);

            if (IsSuppressedStateLocked(path, key, probe, now))
            {
                // Echo of our own write: record the current state so duplicate events hash-dedupe.
                _known[key] = KnownEntry.FromProbe(probe);
                return Task.CompletedTask;
            }

            string? kind = null;
            if (previous == null)
            {
                if (probe.IsDirectory)
                {
                    if (hint == UpsertHint.Changed)
                    {
                        // Directory "Changed" noise: remember it without notifying.
                        _known[key] = KnownEntry.FromProbe(probe);
                        return Task.CompletedTask;
                    }
                    kind = "created";
                }
                else
                {
                    kind = hint == UpsertHint.Changed ? "changed" : "created";
                }
            }
            else if (!previous.Exists)
            {
                kind = "created";
            }
            else if (previous.IsDirectory || probe.IsDirectory)
            {
                if (previous.IsDirectory && probe.IsDirectory)
                {
                    // A directory was touched (e.g. child added) - the child event covers the change.
                    _known[key] = KnownEntry.FromProbe(probe);
                    return Task.CompletedTask;
                }
                kind = "changed"; // file <-> directory type change
            }
            else if (!string.Equals(previous.Sha256, probe.Sha256, StringComparison.OrdinalIgnoreCase))
            {
                kind = "changed";
            }
            else
            {
                // Same content hash: duplicate event / metadata-only touch. Refresh metadata only.
                previous.Size = probe.Size;
                previous.MtimeMs = probe.MtimeMs;
                return Task.CompletedTask;
            }

            _known[key] = KnownEntry.FromProbe(probe);
            if (kind != null)
            {
                payload = new FsChangedPayload
                {
                    Kind = kind,
                    Path = path,
                    Exists = true,
                    IsDirectory = probe.IsDirectory,
                    Sha256 = probe.Sha256,
                    Size = probe.Size,
                    MtimeMs = probe.MtimeMs,
                };
            }
        }

        if (payload != null) Emit(payload, session);
        return Task.CompletedTask;
    }

    private Task ApplyMissingAsync(string path, int session)
    {
        FsChangedPayload? payload = null;
        lock (_gate)
        {
            if (_disposed || session != _session) return Task.CompletedTask;
            var now = DateTime.UtcNow;
            PruneSuppressionsLocked(now);

            var key = FsUtil.PathKey(path);
            _known.TryGetValue(key, out var previous);

            if (IsSuppressedMissingLocked(path, key, now))
            {
                _known[key] = KnownEntry.Absent(previous?.IsDirectory ?? false);
                return Task.CompletedTask;
            }

            if (previous != null && !previous.Exists)
            {
                return Task.CompletedTask; // already reported missing (duplicate Deleted event)
            }

            var wasDirectory = previous?.IsDirectory ?? false;
            _known[key] = KnownEntry.Absent(wasDirectory);
            payload = new FsChangedPayload
            {
                Kind = "deleted",
                Path = path,
                Exists = false,
                IsDirectory = wasDirectory,
                Sha256 = null,
                Size = null,
                MtimeMs = null,
            };
        }

        if (payload != null) Emit(payload, session);
        return Task.CompletedTask;
    }

    // ================================================================== probing

    private static async Task<ProbeResult> ProbeAsync(string path)
    {
        var sawExisting = false;
        for (var attempt = 0; attempt < FsUtil.IoMaxAttempts; attempt++)
        {
            try
            {
                var attributes = File.GetAttributes(path);
                sawExisting = true;

                if ((attributes & FileAttributes.Directory) != 0)
                {
                    var info = new DirectoryInfo(path);
                    if (!info.Exists) continue;
                    long dirMtime;
                    try { dirMtime = new DateTimeOffset(info.LastWriteTimeUtc).ToUnixTimeMilliseconds(); }
                    catch { dirMtime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
                    return new ProbeResult(ProbeKind.Directory, null, null, dirMtime);
                }

                var bytes = await FsUtil.ReadAllBytesWithRetryAsync(path, CancellationToken.None, maxAttempts: 2, delayMs: 40).ConfigureAwait(false);
                long mtimeMs;
                try { mtimeMs = new DateTimeOffset(File.GetLastWriteTimeUtc(path)).ToUnixTimeMilliseconds(); }
                catch { mtimeMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
                return new ProbeResult(ProbeKind.File, FsUtil.Sha256Hex(bytes), bytes.LongLength, mtimeMs);
            }
            catch (FileNotFoundException)
            {
                sawExisting = false;
            }
            catch (DirectoryNotFoundException)
            {
                sawExisting = false;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                try { sawExisting = File.Exists(path) || Directory.Exists(path); }
                catch { /* keep previous flag */ }
            }

            if (attempt < FsUtil.IoMaxAttempts - 1)
            {
                try { await Task.Delay(FsUtil.IoRetryDelayMs).ConfigureAwait(false); }
                catch { /* ignore */ }
            }
        }

        return sawExisting
            ? new ProbeResult(ProbeKind.Unknown, null, null, null)
            : new ProbeResult(ProbeKind.Missing, null, null, null);
    }

    // ================================================================== small helpers

    private static string SafePathKey(string path)
    {
        try { return FsUtil.PathKey(path); }
        catch { return string.Empty; }
    }

    private static string LeafName(string path)
    {
        try
        {
            return Path.GetFileName(path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
        }
        catch
        {
            return path;
        }
    }

    private static bool IsTempPath(string path)
    {
        return FsUtil.IsTempName(LeafName(path));
    }

    /// <summary>True for temp-named paths, ignored build/cache directories and paths outside the root.</summary>
    private static bool IsIgnoredOrTempPath(string root, string? path)
    {
        if (string.IsNullOrEmpty(path)) return true;
        return IsTempPath(path) || FsUtil.IsInIgnoredDirectory(root, path);
    }

    private static bool IsVisibleRealPath(string root, string path)
    {
        return FsUtil.IsSameOrInside(root, path) &&
               !FsUtil.IsInIgnoredDirectory(root, path) &&
               !IsTempPath(path);
    }

    private static bool PathExistsQuick(string path)
    {
        try
        {
            File.GetAttributes(path);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private void Emit(FsChangedPayload payload, int session)
    {
        Action<FsChangedPayload>? handler;
        lock (_gate)
        {
            if (_disposed || session != _session) return;
            handler = _emit;
        }
        if (handler == null) return;
        try
        {
            handler(payload);
        }
        catch (Exception ex)
        {
            HostLog.Error("Watcher emit handler failed.", ex);
        }
    }
}
