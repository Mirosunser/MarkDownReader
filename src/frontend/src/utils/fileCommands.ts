export type FileCommandName =
  | 'new-file'
  | 'new-folder'
  | 'rename'
  | 'delete'
  | 'copy-abs'
  | 'copy-rel'
  | 'reveal';

export interface FileCommand {
  command: FileCommandName;
  dirPath?: string;
  path?: string;
}

/**
 * Tiny bridge between the top bar action menu and the file-tree panel, which owns
 * the CRUD dialogs. A command emitted while the panel is closed/tab-switched is
 * queued until the panel subscribes.
 */
type Listener = (command: FileCommand) => void;
const listeners = new Set<Listener>();
let pending: FileCommand | null = null;

export function emitFileCommand(command: FileCommand): void {
  if (listeners.size === 0) {
    pending = command;
    return;
  }
  for (const listener of listeners) listener(command);
}

export function subscribeFileCommands(listener: Listener): () => void {
  listeners.add(listener);
  if (pending) {
    const queued = pending;
    pending = null;
    listener(queued);
  }
  return () => {
    listeners.delete(listener);
  };
}
