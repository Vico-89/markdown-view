export interface FindOptions {
  search: string;
  replace: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regexp: boolean;
}

export interface FindCallbacks {
  onChange(opts: FindOptions): void;
  onNext(): void;
  onPrev(): void;
  onClose(): void;
  onReplace?(): void;
  onReplaceAll?(): void;
}

const ICON = {
  chevron: '<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4"/></svg>',
  up: '<svg viewBox="0 0 16 16"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></svg>',
  down: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3.5 8.5L8 13l4.5-4.5"/></svg>',
  close: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  replace: '<svg viewBox="0 0 16 16"><path d="M2.5 4.5h7M7 2l2.5 2.5L7 7 M13.5 11.5h-7M9 9l-2.5 2.5L9 14"/></svg>',
  replaceAll: '<svg viewBox="0 0 16 16"><path d="M2 3.5h6M6 1.5l2 2-2 2 M2 8h6M6 6l2 2-2 2 M14 13h-6M10 11l-2 2 2 2"/></svg>',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, attrs: Record<string, string> = {}) {
  const e = document.createElement(tag);
  e.className = cls;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/**
 * A compact, VS Code–style floating find box. Used both for the CodeMirror
 * editor (with replace) and for the rendered preview (find only).
 */
export class FindWidget {
  readonly dom: HTMLElement;
  private input: HTMLInputElement;
  private replaceInput: HTMLInputElement | null = null;
  private count: HTMLElement;
  private toggles: Record<'caseSensitive' | 'wholeWord' | 'regexp', HTMLButtonElement>;
  private opts: FindOptions = { search: '', replace: '', caseSensitive: false, wholeWord: false, regexp: false };

  constructor(
    private cb: FindCallbacks,
    withReplace: boolean,
  ) {
    this.dom = el('div', 'find-widget' + (withReplace ? ' can-replace' : ''));
    this.dom.addEventListener('keydown', (e) => this.onKey(e));
    // Keep clicks inside the box from moving focus to the editor/preview.
    this.dom.addEventListener('mousedown', (e) => {
      if (!(e.target as HTMLElement).closest('input')) e.preventDefault();
    });

    if (withReplace) {
      const t = el('button', 'fw-btn fw-expand', { title: '切换替换 (Ctrl+H)' });
      t.innerHTML = ICON.chevron;
      t.addEventListener('click', () => this.setReplaceVisible(!this.dom.classList.contains('replace-open')));
      this.dom.appendChild(t);
    }

    const rows = el('div', 'fw-rows');
    const row = el('div', 'fw-row');
    const wrap = el('div', 'fw-input');
    this.input = el('input', '', { placeholder: '查找', spellcheck: 'false', 'main-field': 'true' }) as HTMLInputElement;
    this.input.addEventListener('input', () => this.emit());
    wrap.appendChild(this.input);

    const mkToggle = (key: keyof FindWidget['toggles'], label: string, title: string) => {
      const b = el('button', 'fw-btn fw-toggle', { title }) as HTMLButtonElement;
      b.innerHTML = label;
      b.addEventListener('click', () => {
        this.opts[key] = !this.opts[key];
        b.classList.toggle('on', this.opts[key]);
        this.emit();
      });
      wrap.appendChild(b);
      return b;
    };
    this.toggles = {
      caseSensitive: mkToggle('caseSensitive', 'Aa', '区分大小写 (Alt+C)'),
      wholeWord: mkToggle('wholeWord', '<u>ab</u>', '全字匹配 (Alt+W)'),
      regexp: mkToggle('regexp', '.*', '使用正则表达式 (Alt+R)'),
    };
    row.appendChild(wrap);

    this.count = el('span', 'fw-count');
    this.count.textContent = '无结果';
    row.appendChild(this.count);

    const mkBtn = (icon: string, title: string, fn: () => void) => {
      const b = el('button', 'fw-btn', { title });
      b.innerHTML = icon;
      b.addEventListener('click', fn);
      return b;
    };
    row.append(
      mkBtn(ICON.up, '上一个 (Shift+Enter)', () => this.cb.onPrev()),
      mkBtn(ICON.down, '下一个 (Enter)', () => this.cb.onNext()),
      mkBtn(ICON.close, '关闭 (Esc)', () => this.cb.onClose()),
    );
    rows.appendChild(row);

    if (withReplace) {
      const rrow = el('div', 'fw-row fw-replace-row');
      const rwrap = el('div', 'fw-input');
      this.replaceInput = el('input', '', { placeholder: '替换', spellcheck: 'false' }) as HTMLInputElement;
      this.replaceInput.addEventListener('input', () => this.emit());
      rwrap.appendChild(this.replaceInput);
      rrow.append(
        rwrap,
        mkBtn(ICON.replace, '替换 (Enter)', () => this.cb.onReplace?.()),
        mkBtn(ICON.replaceAll, '全部替换 (Ctrl+Alt+Enter)', () => this.cb.onReplaceAll?.()),
      );
      rows.appendChild(rrow);
    }
    this.dom.appendChild(rows);
  }

  get options(): FindOptions {
    return { ...this.opts };
  }

  setOptions(o: Partial<FindOptions>) {
    Object.assign(this.opts, o);
    this.input.value = this.opts.search;
    if (this.replaceInput) this.replaceInput.value = this.opts.replace;
    for (const k of Object.keys(this.toggles) as (keyof FindWidget['toggles'])[]) {
      this.toggles[k].classList.toggle('on', this.opts[k]);
    }
  }

  setReplaceVisible(show: boolean) {
    if (!this.replaceInput) return;
    this.dom.classList.toggle('replace-open', show);
    if (show) this.replaceInput.focus();
    else this.input.focus();
  }

  focus(select = true) {
    this.input.focus();
    if (select) this.input.select();
  }

  /** current is 1-based; 0 means "not on a match". */
  setCount(current: number, total: number, error = false) {
    const totalText = total >= 10000 ? '9999+' : String(total);
    this.count.textContent = error
      ? '无效表达式'
      : total === 0
        ? '无结果'
        : current
          ? `${current} / ${totalText}`
          : `共 ${totalText} 项`;
    this.dom.classList.toggle('no-results', (error || total === 0) && this.opts.search !== '');
  }

  private emit() {
    this.opts.search = this.input.value;
    if (this.replaceInput) this.opts.replace = this.replaceInput.value;
    this.cb.onChange(this.options);
  }

  private onKey(e: KeyboardEvent) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      this.cb.onClose();
    } else if (e.key === 'Enter' && e.target === this.replaceInput) {
      if (mod && e.altKey) this.cb.onReplaceAll?.();
      else this.cb.onReplace?.();
    } else if (e.key === 'Enter' || e.key === 'F3') {
      if (e.shiftKey) this.cb.onPrev();
      else this.cb.onNext();
    } else if (e.altKey && !mod && ['c', 'w', 'r'].includes(e.key.toLowerCase())) {
      const key = ({ c: 'caseSensitive', w: 'wholeWord', r: 'regexp' } as const)[e.key.toLowerCase() as 'c' | 'w' | 'r'];
      this.toggles[key].click();
    } else if (mod && e.key.toLowerCase() === 'f') {
      this.focus();
    } else if (mod && e.key.toLowerCase() === 'h') {
      this.setReplaceVisible(true);
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
}
