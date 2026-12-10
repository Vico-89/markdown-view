export interface TabInfo {
  id: number;
  title: string;
  tooltip: string;
  dirty: boolean;
}

export interface TabCallbacks {
  onActivate(id: number): void;
  onClose(id: number): void;
  onContextMenu(id: number, x: number, y: number): void;
  onNew(): void;
}

const CLOSE = '<svg viewBox="0 0 16 16"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
const FILE = '<svg viewBox="0 0 16 16"><path d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3"/></svg>';

/** Editor tabs: click to switch, × / middle-click to close, double-click blank area for a new file. */
export class TabBar {
  constructor(
    private el: HTMLElement,
    private cb: TabCallbacks,
  ) {
    el.addEventListener('mousedown', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('.tab');
      if (!tab) return;
      if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
      if (e.button === 0 && !(e.target as HTMLElement).closest('.tab-close')) this.cb.onActivate(Number(tab.dataset.id));
    });
    el.addEventListener('click', (e) => {
      const close = (e.target as HTMLElement).closest('.tab-close');
      const tab = (e.target as HTMLElement).closest<HTMLElement>('.tab');
      if (close && tab) this.cb.onClose(Number(tab.dataset.id));
    });
    el.addEventListener('auxclick', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('.tab');
      if (e.button === 1 && tab) this.cb.onClose(Number(tab.dataset.id));
    });
    el.addEventListener('dblclick', (e) => {
      if (!(e.target as HTMLElement).closest('.tab')) this.cb.onNew();
    });
    el.addEventListener('contextmenu', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('.tab');
      if (!tab) return;
      e.preventDefault();
      this.cb.onContextMenu(Number(tab.dataset.id), e.clientX, e.clientY);
    });
    // Vertical wheel scrolls the tab strip horizontally.
    el.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          el.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      },
      { passive: false },
    );
  }

  render(tabs: TabInfo[], activeId: number | null) {
    this.el.classList.toggle('empty', tabs.length === 0);
    const nodes = tabs.map((t) => {
      const tab = document.createElement('div');
      tab.className = 'tab' + (t.id === activeId ? ' active' : '') + (t.dirty ? ' dirty' : '');
      tab.dataset.id = String(t.id);
      tab.title = t.tooltip;
      const icon = document.createElement('span');
      icon.className = 'tab-icon';
      icon.innerHTML = FILE;
      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = t.title;
      const close = document.createElement('button');
      close.className = 'tab-close';
      close.title = t.dirty ? '未保存 · 关闭 (Ctrl+W)' : '关闭 (Ctrl+W)';
      close.innerHTML = `<span class="tab-dot"></span>${CLOSE}`;
      tab.append(icon, label, close);
      return tab;
    });
    this.el.replaceChildren(...nodes);
    this.el.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
