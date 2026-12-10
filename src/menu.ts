export type MenuItem =
  | { type: 'separator' }
  | {
      type?: 'item';
      label: string;
      shortcut?: string;
      checked?: boolean;
      disabled?: boolean;
      action: () => void;
    };

interface ShowOptions {
  /** Called once the menu closes, for whatever reason. */
  onClose?: () => void;
}

let current: { el: HTMLElement; close: () => void } | null = null;

export function closeMenu() {
  current?.close();
}

export function isMenuOpen() {
  return current !== null;
}

/** Show a popup menu at viewport coordinates (x, y). */
export function showMenu(items: MenuItem[], x: number, y: number, opts: ShowOptions = {}) {
  closeMenu();
  const el = document.createElement('div');
  el.className = 'popup-menu';
  el.setAttribute('role', 'menu');

  const buttons: HTMLButtonElement[] = [];
  for (const item of items) {
    if (item.type === 'separator') {
      el.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
      continue;
    }
    const b = document.createElement('button');
    b.className = 'menu-item';
    b.disabled = !!item.disabled;
    b.setAttribute('role', 'menuitem');
    const check = document.createElement('span');
    check.className = 'menu-check';
    check.textContent = item.checked ? '✓' : '';
    const label = document.createElement('span');
    label.className = 'menu-label';
    label.textContent = item.label;
    const key = document.createElement('span');
    key.className = 'menu-key';
    key.textContent = item.shortcut ?? '';
    b.append(check, label, key);
    b.addEventListener('click', () => {
      close();
      item.action();
    });
    b.addEventListener('mouseenter', () => b.focus({ preventScroll: true }));
    buttons.push(b);
    el.appendChild(b);
  }

  // Never steal focus from the editor: clipboard/undo commands act on it.
  el.addEventListener('mousedown', (e) => e.preventDefault());
  document.body.appendChild(el);

  const rect = el.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 6);
  const top = y + rect.height > window.innerHeight - 6 ? Math.max(6, y - rect.height) : y;
  el.style.left = Math.max(6, left) + 'px';
  el.style.top = top + 'px';

  const onDown = (e: MouseEvent) => {
    if (!el.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    const enabled = buttons.filter((b) => !b.disabled);
    const idx = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') enabled[(idx + 1) % enabled.length]?.focus();
    else if (e.key === 'ArrowUp') enabled[(idx - 1 + enabled.length) % enabled.length]?.focus();
    else if (e.key === 'Enter' && idx >= 0) enabled[idx].click();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const close = () => {
    if (current?.el !== el) return;
    current = null;
    el.remove();
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    opts.onClose?.();
  };
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  current = { el, close };
}

/**
 * Horizontal menu bar (文件 / 编辑 / …). Once a menu is open, hovering a
 * sibling switches to it, like native menu bars.
 */
export function createMenuBar(container: HTMLElement, menus: { label: string; items: () => MenuItem[] }[]) {
  let openIndex = -1;
  const buttons = menus.map((m, i) => {
    const b = document.createElement('button');
    b.className = 'menubar-item';
    b.textContent = m.label;
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (openIndex === i) closeMenu();
      else open(i);
    });
    b.addEventListener('mouseenter', () => {
      if (openIndex !== -1 && openIndex !== i) open(i);
    });
    container.appendChild(b);
    return b;
  });

  function open(i: number) {
    const r = buttons[i].getBoundingClientRect();
    showMenu(menus[i].items(), r.left, r.bottom + 2, {
      onClose: () => {
        buttons[i].classList.remove('open');
        if (openIndex === i) openIndex = -1;
      },
    });
    openIndex = i;
    buttons[i].classList.add('open');
  }
}
