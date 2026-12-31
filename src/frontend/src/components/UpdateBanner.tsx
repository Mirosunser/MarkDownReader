import { GitCompare, Info, RefreshCw, TriangleExclamationPoint, X } from 'lucide-react';
import { selectActiveTab, useAppStore } from '../state/useAppStore';

export function UpdateBanner() {
  const tab = useAppStore(selectActiveTab);
  const openDiff = useAppStore((state) => state.openDiff);
  const openConflictDiff = useAppStore((state) => state.openConflictDiff);
  const acceptDiskVersion = useAppStore((state) => state.acceptDiskVersion);
  const keepLocalEdits = useAppStore((state) => state.keepLocalEdits);
  const dismissNotice = useAppStore((state) => state.dismissNotice);

  if (!tab || !tab.notice) return null;
  const notice = tab.notice;

  if (notice.kind === 'updated') {
    const count = notice.count ?? 1;
    const multiple = count > 1;
    return (
      <div className="update-banner notice-updated" role="status">
        <div className="update-banner-icon">
          <RefreshCw size={17} />
        </div>
        <div className="update-banner-text">
          <strong
            title={
              multiple
                ? '同一批快速写入会自动合并为一次更新；点击忽略或已读后下一轮更新将重新开始累计'
                : undefined
            }
          >
            {multiple
              ? `文件已更新（+${notice.added} / -${notice.removed} · 共 ${count} 次外部更新）`
              : `文件已更新（+${notice.added} / -${notice.removed}）`}
          </strong>
          <span>已保留当前滚动位置，未保存编辑不会被自动覆盖。</span>
        </div>
        <div className="update-banner-actions">
          <button type="button" className="btn btn-small btn-primary" onClick={() => openDiff()}>
            <GitCompare size={14} />
            查看 Diff
          </button>
          <button
            type="button"
            className="btn btn-small btn-ghost"
            title="忽略横幅并结束本轮累计（仍可通过顶部 Diff 回看本次变更）"
            onClick={() => dismissNotice(tab.id)}
          >
            忽略
          </button>
        </div>
      </div>
    );
  }

  if (notice.kind === 'conflict') {
    return (
      <div className="update-banner notice-conflict" role="alert">
        <div className="update-banner-icon">
          <TriangleExclamationPoint size={18} />
        </div>
        <div className="update-banner-text">
          <strong>磁盘文件已被外部修改</strong>
          <span>你的未保存编辑已完整保留。请选择要保留的版本。</span>
        </div>
        <div className="update-banner-actions">
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => openConflictDiff(tab.id)}
          >
            查看 Diff
          </button>
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => acceptDiskVersion(tab.id)}
            title="放弃未保存的编辑，载入磁盘上的新版本"
          >
            用磁盘覆盖
          </button>
          <button
            type="button"
            className="btn btn-small btn-primary"
            onClick={() => keepLocalEdits(tab.id)}
          >
            保留我的编辑
          </button>
        </div>
      </div>
    );
  }

  if (notice.kind === 'deleted') {
    return (
      <div className="update-banner notice-deleted" role="alert">
        <div className="update-banner-icon">
          <Info size={17} />
        </div>
        <div className="update-banner-text">
          <strong>文件已从磁盘删除或移动</strong>
          <span>当前内容仍保留在标签中，不会自动关闭；保存前请确认文件路径。</span>
        </div>
        <div className="update-banner-actions">
          <button type="button" className="btn btn-small btn-ghost" onClick={() => dismissNotice(tab.id)}>
            保留内容
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="update-banner notice-error" role="alert">
      <div className="update-banner-icon">
        <X size={17} />
      </div>
      <div className="update-banner-text">
        <strong>文档状态提示</strong>
        <span>{notice.message ?? '发生了未知错误'}</span>
      </div>
      <div className="update-banner-actions">
        <button type="button" className="btn btn-small btn-ghost" onClick={() => dismissNotice(tab.id)}>
          忽略
        </button>
      </div>
    </div>
  );
}
