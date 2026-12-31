import { selectActiveTab, isTabDirty, isTabLoaded, useAppStore } from '../state/useAppStore';
import { copyText } from '../utils/clipboard';

function encodingLabel(encoding: string): string {
  if (encoding === 'utf8-bom') return 'UTF-8 BOM';
  if (encoding === 'gbk') return 'GBK';
  return 'UTF-8';
}

export function StatusBar() {
  const tab = useAppStore(selectActiveTab);
  const fontSize = useAppStore((state) => state.fontSize);
  const showToast = useAppStore((state) => state.showToast);
  const dirty = isTabDirty(tab);
  const loaded = Boolean(tab && isTabLoaded(tab) && !tab.loading);
  const lines = loaded && tab ? tab.content.split('\n').length : 0;
  const characters = loaded && tab ? tab.content.replace(/\s/g, '').length : 0;

  return (
    <footer className="statusbar">
      <div className="status-left">
        {tab ? (
          <>
            <span className={`status-dot${dirty ? ' dirty' : ''}`} />
            <button
              type="button"
              className="status-path"
              title="点击复制绝对路径"
              onClick={() => {
                void copyText(tab.path).then((ok) =>
                  showToast(ok ? '已复制绝对路径' : '复制失败', ok ? 'success' : 'error'),
                );
              }}
            >
              {tab.path}
            </button>
          </>
        ) : (
          <span className="status-idle">MarkDownReader · 离线 Markdown 阅读与轻编辑</span>
        )}
      </div>
      <div className="status-right">
        {tab && loaded && (
          <>
            <span className={`status-chip status-save-state${dirty ? ' dirty' : ''}`}>
              {dirty ? '未保存' : '已同步'}
            </span>
            <span className="status-chip">{encodingLabel(tab.encoding)}</span>
            <span className="status-chip">{tab.eol === 'CRLF' ? 'CRLF' : 'LF'}</span>
            <span className="status-chip">{lines} 行</span>
            <span className="status-chip">{characters} 字</span>
          </>
        )}
        {tab && !loaded && (
          <span className={`status-chip${tab.missing ? ' status-missing' : ''}`}>
            {tab.missing ? '文件不可用' : '载入中…'}
          </span>
        )}
        <span className="status-chip">字号 {fontSize}px</span>
        <span className="status-chip status-offline">离线</span>
      </div>
    </footer>
  );
}
