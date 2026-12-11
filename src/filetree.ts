import type { TreeEntry } from './global';
import { basename, samePath } from './paths';

const CHEVRON = '<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4"/></svg>';
const FOLDER = '<svg viewBox="0 0 16 16"><path d="M1.5 3.5h4l1.5 1.5h7.5v8h-13z"/></svg>';
const FILE = '<svg viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3"/></svg>';
const JSON_FILE = '<svg viewBox="0 0 16 16"><path d="M6 2.5c-1.2 0-2 .8-2 2V6.7c0 .7-.3 1.1-1 1.3.7.2 1 .6 1 1.3v2.2c0 1.2.8 2 2 2M10 2.5c1.2 0 2 .8 2 2V6.7c0 .7.3 1.1 1 1.3-.7.2-1 .6-1 1.3v2.2c0 1.2-.8 2-2 2"/></svg>';
const CLOSE = '<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';

export interface TreeCallbacks {
  onOpenFile(path: string): void;
  onCloseRoot(root: string): void;
  onContextMenu(target: { path: string; type: 'dir' | 'file' | 'root' }, x: number, y: number): void;
}

/** Workspace tree: several root folders, each lazily expanded and closable. */
export class FileTree {
  private roots: string[] = [];
  private expanded = new Set<string>();
  private cache = new Map<string, TreeEntry[]>();
  private active: string | null = null;
  private renderToken = 0;

  constructor(
    private container: HTMLElement,
    private cb: TreeCallbacks,
  ) {
    container.addEventListener('click', (e) => this.handleClick(e));
    container.addEventListener('auxclick', (e) => {
      const item = (e.target as HTMLElement).closest<HTMLElement>('.tree-item.root');
      if (e.button === 1 && item) this.cb.onCloseRoot(item.dataset.path!);
    });
    container.addEventListener('keydown', (e) => this.handleKey(e));
    container.addEventListener('contextmenu', (e) => {
      const item = (e.target as HTMLElement).closest<HTMLElement>('.tree-item');
      if (!item) return;
      e.preventDefault();
      const type = item.classList.contains('root') ? 'root' : (item.dataset.type as 'dir' | 'file');
      this.cb.onContextMenu({ path: item.dataset.path!, type }, e.clientX, e.clientY);
    });
  }

  get rootPaths(): string[] {
    return [...this.roots];
  }

  getExpanded(): string[] {
    return [...this.expanded];
  }

  hasRoot(p: string): boolean {
    return this.roots.some((r) => samePath(r, p));
  }

  async setRoots(roots: string[], expanded: string[] = []): Promise<void> {
    this.roots = [...roots];
    this.cache.clear();
    this.expanded = new Set(expanded.length ? expanded : roots);
    await this.render();
  }

  async addRoot(root: string): Promise<void> {
    if (this.hasRoot(root)) return;
    this.roots.push(root);
    this.expanded.add(root);
    await this.render();
  }

  async removeRoot(root: string): Promise<void> {
    this.roots = this.roots.filter((r) => !samePath(r, root));
    for (const p of [...this.expanded]) if (p.toLowerCase().startsWith(root.toLowerCase())) this.expanded.delete(p);
    await this.render();
  }

  setActive(path: string | null): void {
    this.active = path;
    this.container.querySelectorAll('.tree-item.active').forEach((el) => el.classList.remove('active'));
    if (!path) return;
    const el = this.findItem(path);
    if (el && !el.classList.contains('root')) {
      el.classList.add('active');
      el.scrollIntoView({ block: 'nearest' });
    }
  }

  collapseAll(): void {
    this.expanded = new Set(this.roots);
    void this.render();
  }

  toggle(path: string) {
    if (this.expanded.has(path)) this.expanded.delete(path);
    else this.expanded.add(path);
    void this.render().then(() => this.findItem(path)?.focus());
  }

  /** Re-read every expanded folder (only visible directories are listed). */
  async refresh(): Promise<void> {
    this.cache.clear();
    await this.render();
  }

  private async load(dir: string): Promise<TreeEntry[]> {
    let entries = this.cache.get(dir);
    if (!entries) {
      entries = await window.api.readDir(dir);
      this.cache.set(dir, entries);
    }
    return entries;
  }

  private async render(): Promise<void> {
    const token = ++this.renderToken;
    const frag = document.createDocumentFragment();
    for (const root of this.roots) {
      const open = this.expanded.has(root);
      const row = this.makeRow({ name: basename(root), path: root, type: 'dir' }, 0, open);
      row.classList.add('root');
      const close = document.createElement('button');
      close.className = 'tree-close';
      close.title = '关闭此文件夹';
      close.innerHTML = CLOSE;
      row.appendChild(close);
      frag.appendChild(row);
      if (open) await this.renderDir(root, 1, frag, token);
      if (token !== this.renderToken) return; // a newer render started
    }
    const scroll = this.container.scrollTop;
    this.container.replaceChildren(frag);
    this.container.scrollTop = scroll;
    if (this.active) this.setActive(this.active);
  }

  private makeRow(entry: TreeEntry, depth: number, open: boolean): HTMLElement {
    const item = document.createElement('div');
    item.className = `tree-item ${entry.type}`;
    item.dataset.path = entry.path;
    item.dataset.type = entry.type;
    item.style.paddingLeft = 6 + depth * 14 + 'px';
    item.title = entry.path;
    item.tabIndex = -1;
    if (open) item.classList.add('open');
    const jsonFile = entry.type === 'file' && /\.json$/i.test(entry.name);
    if (jsonFile) item.classList.add('json');
    item.innerHTML =
      entry.type === 'dir'
        ? `<span class="chevron">${CHEVRON}</span><span class="icon">${FOLDER}</span>`
        : `<span class="chevron"></span><span class="icon">${jsonFile ? JSON_FILE : FILE}</span>`;
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = entry.name;
    item.appendChild(label);
    return item;
  }

  private async renderDir(dir: string, depth: number, into: Node, token: number): Promise<void> {
    const entries = await this.load(dir);
    if (token !== this.renderToken) return;
    if (entries.length === 0 && depth === 1) {
      const empty = document.createElement('div');
      empty.className = 'tree-empty';
      empty.style.paddingLeft = 6 + depth * 14 + 18 + 'px';
      empty.textContent = '没有 Markdown 或 JSON 文件';
      into.appendChild(empty);
      return;
    }
    for (const entry of entries) {
      const open = entry.type === 'dir' && this.expanded.has(entry.path);
      into.appendChild(this.makeRow(entry, depth, open));
      if (open) await this.renderDir(entry.path, depth + 1, into, token);
    }
  }

  private findItem(path: string): HTMLElement | null {
    for (const el of this.container.querySelectorAll<HTMLElement>('.tree-item')) {
      if (samePath(el.dataset.path!, path)) return el;
    }
    return null;
  }

  private handleClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const item = target.closest<HTMLElement>('.tree-item');
    if (!item) return;
    if (target.closest('.tree-close')) {
      this.cb.onCloseRoot(item.dataset.path!);
      return;
    }
    item.focus();
    this.activate(item);
  }

  private activate(item: HTMLElement): void {
    const p = item.dataset.path!;
    if (item.dataset.type === 'dir') this.toggle(p);
    else this.cb.onOpenFile(p);
  }

  private handleKey(e: KeyboardEvent): void {
    const items = [...this.container.querySelectorAll<HTMLElement>('.tree-item')];
    if (items.length === 0) return;
    const current = document.activeElement as HTMLElement | null;
    const idx = current ? items.indexOf(current) : -1;
    const move = (i: number) => items[Math.max(0, Math.min(items.length - 1, i))]?.focus();
    switch (e.key) {
      case 'ArrowDown':
        move(idx + 1);
        break;
      case 'ArrowUp':
        move(idx < 0 ? 0 : idx - 1);
        break;
      case 'ArrowRight':
        if (current?.dataset.type === 'dir' && !this.expanded.has(current.dataset.path!)) this.activate(current);
        else move(idx + 1);
        break;
      case 'ArrowLeft':
        if (current?.dataset.type === 'dir' && this.expanded.has(current.dataset.path!)) this.activate(current);
        break;
      case 'Enter':
        if (current && idx >= 0) this.activate(current);
        break;
      case 'Delete':
        if (current?.classList.contains('root')) this.cb.onCloseRoot(current.dataset.path!);
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
