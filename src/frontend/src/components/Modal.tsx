import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TriangleExclamationPoint } from 'lucide-react';

interface ModalOverlayProps {
  children: ReactNode;
  onClose: () => void;
  className?: string;
  labelledBy?: string;
}

export function ModalOverlay({ children, onClose, className, labelledBy }: ModalOverlayProps) {
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [onClose]);

  return createPortal(
    <div
      className={`modal-backdrop${className ? ` ${className}` : ''}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

interface PromptDialogProps {
  title: string;
  description?: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  selectBaseName?: boolean;
  onSubmit: (value: string) => Promise<string | null>;
  onCancel: () => void;
}

export function PromptDialog({
  title,
  description,
  label,
  initialValue = '',
  placeholder,
  confirmLabel = '确定',
  cancelLabel = '取消',
  selectBaseName = false,
  onSubmit,
  onCancel,
}: PromptDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = `prompt-title-${title}`;

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (selectBaseName) {
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    } else {
      input.select();
    }
  }, [selectBaseName]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError('名称不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const message = await onSubmit(trimmed);
      if (message) setError(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalOverlay onClose={onCancel} labelledBy={titleId}>
      <form className="dialog-form" onSubmit={(event) => void submit(event)}>
        <div className="dialog-heading">
          <h2 id={titleId}>{title}</h2>
          {description && <p className="dialog-description">{description}</p>}
        </div>
        <label className="dialog-label" htmlFor={`${titleId}-input`}>
          {label}
        </label>
        <input
          ref={inputRef}
          id={`${titleId}-input`}
          className={`dialog-input${error ? ' invalid' : ''}`}
          type="text"
          value={value}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          onChange={(event) => {
            setValue(event.target.value);
            if (error) setError(null);
          }}
        />
        {error && <div className="dialog-error">{error}</div>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? '处理中…' : confirmLabel}
          </button>
        </div>
      </form>
    </ModalOverlay>
  );
}

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = `confirm-title-${title}`;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalOverlay onClose={busy ? () => undefined : onCancel} labelledBy={titleId}>
      <div className="dialog-body">
        <div className={`dialog-icon${danger ? ' danger' : ''}`}>
          <TriangleExclamationPoint size={22} />
        </div>
        <div className="dialog-heading">
          <h2 id={titleId}>{title}</h2>
          <p className="dialog-description">{message}</p>
        </div>
      </div>
      {error && <div className="dialog-error">{error}</div>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
          onClick={() => void confirm()}
          disabled={busy}
        >
          {busy ? '处理中…' : confirmLabel}
        </button>
      </div>
    </ModalOverlay>
  );
}
