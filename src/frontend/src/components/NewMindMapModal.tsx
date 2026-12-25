import { useState } from 'react';
import { invoke } from '../bridge/host';
import { MIND_MAP_TEMPLATES } from '../outliner/treeOps';
import { selectActiveTab, useAppStore } from '../state/useAppStore';
import { dirname, isSubPath } from '../utils/path';
import '../styles/mindmap.css';

interface NewMindMapModalProps {
  onClose: () => void;
  onCreated?: (filePath: string) => void;
}

export function NewMindMapModal({ onClose, onCreated }: NewMindMapModalProps) {
  const currentRoot = useAppStore((state) => state.currentRoot);
  const activeTab = useAppStore(selectActiveTab);
  const [title, setTitle] = useState('新思维导图');
  const [templateId, setTemplateId] = useState(MIND_MAP_TEMPLATES[0].id);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targetDir = (() => {
    if (!currentRoot) return null;
    if (activeTab && isSubPath(currentRoot, activeTab.path)) return dirname(activeTab.path);
    return currentRoot;
  })();

  const handleCreate = async () => {
    const cleanTitle = title.trim().replace(/[<>:"/\\|?*]/g, '_');
    if (!cleanTitle) {
      setError('请输入导图名称');
      return;
    }
    if (!targetDir) {
      setError('请先在左侧选择或添加一个工作区文件夹');
      return;
    }
    setError(null);
    setCreating(true);
    try {
      const fileName = cleanTitle.toLowerCase().endsWith('.md') ? cleanTitle : `${cleanTitle}.md`;
      const created = await invoke<{ path: string; name: string }>('fs.createFile', {
        dirPath: targetDir,
        name: fileName,
      });
      const template = MIND_MAP_TEMPLATES.find((t) => t.id === templateId) ?? MIND_MAP_TEMPLATES[0];
      const displayTitle = cleanTitle.replace(/\.md$/i, '');
      const markdown = template.buildMarkdown(displayTitle);
      await invoke('fs.writeFile', {
        path: created.path,
        content: markdown,
        encoding: 'utf8',
        eol: 'LF',
      });
      const store = useAppStore.getState();
      store.bumpTree();
      await store.openFile(created.path);
      store.setViewMode('mindmap');
      store.showToast(`已新建思维导图：${created.name}`, 'success');
      onCreated?.(created.path);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-mm-title"
      onClick={(event) => {
        if (event.target === event.currentTarget && !creating) onClose();
      }}
    >
      <div className="mm-modal-card">
        <h2 id="new-mm-title" className="mm-modal-title">
          新建思维导图
        </h2>
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--muted)' }}>
          将创建标准 Markdown 文件（{targetDir ? `保存至：${targetDir}` : '请先打开文件夹'}），可在阅读 / 源码 / 大纲 / 导图模式间无损互转。
        </p>

        <div>
          <label htmlFor="new-mm-name" className="mm-field-label">
            导图名称
          </label>
          <input
            id="new-mm-name"
            type="text"
            className="mm-text-input"
            value={title}
            autoFocus
            placeholder="例如：Q1 产品规划"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !creating) {
                event.preventDefault();
                void handleCreate();
              } else if (event.key === 'Escape' && !creating) {
                onClose();
              }
            }}
          />
        </div>

        <div>
          <span className="mm-field-label">选择初始模板</span>
          <div className="mm-template-grid">
            {MIND_MAP_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className={`mm-template-card${templateId === tpl.id ? ' selected' : ''}`}
                onClick={() => setTemplateId(tpl.id)}
              >
                <div className="mm-template-name">{tpl.name}</div>
                <div className="mm-template-desc">{tpl.description}</div>
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div style={{ fontSize: '12px', color: '#ef4444', marginTop: '-4px' }}>{error}</div>
        )}

        <div className="mm-modal-actions">
          <button type="button" className="mm-tool-btn" disabled={creating} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="mm-tool-btn primary"
            disabled={creating || !targetDir}
            onClick={() => void handleCreate()}
          >
            {creating ? '创建中…' : '创建并打开'}
          </button>
        </div>
      </div>
    </div>
  );
}
