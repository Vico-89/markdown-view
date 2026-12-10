export interface TreeEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
}

export interface Api {
  openFileDialog(): Promise<string[]>;
  openFolderDialog(): Promise<string | null>;
  saveDialog(defaultPath?: string): Promise<string | null>;
  confirmDiscard(name?: string): Promise<'save' | 'discard' | 'cancel'>;

  readDir(dir: string): Promise<TreeEntry[]>;
  readFile(file: string): Promise<string>;
  writeFile(file: string, content: string): Promise<boolean>;
  exists(file: string): Promise<boolean>;
  isDir(p: string): Promise<boolean>;
  watch(roots: string[]): Promise<void>;

  setDirty(dirty: boolean): void;
  closeNow(): void;
  quit(): void;
  takePendingFile(): Promise<string | null>;
  edit(action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'): void;
  toggleDevTools(): void;
  toggleFullScreen(): void;
  about(): void;
  copyText(text: string): void;
  openExternal(url: string): void;
  showItemInFolder(p: string): void;
  getPathForFile(file: File): string;

  on(channel: 'fs:changed', listener: (paths: string[]) => void): () => void;
  on(channel: 'open-path', listener: (p: string) => void): () => void;
  on(channel: 'app:save-and-close', listener: () => void): () => void;
  on(channel: 'app:fullscreen', listener: (on: boolean) => void): () => void;
}

declare global {
  interface Window {
    api: Api;
  }
}
