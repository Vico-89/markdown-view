/** Parse, format, and render JSON. Invalid input never overwrites the editor. */

export interface JsonSuccess {
  ok: true;
  value: unknown;
}

export interface JsonFailure {
  ok: false;
  message: string;
  /** Offset into the parsed text, when the engine reported one. */
  position: number | null;
}

export type ExpandResult = 'ok' | 'capped' | 'noop';

const PAGE = 150;
const DEFAULT_DEPTH = 2;
const MAX_ROWS = 4000;
const EXPAND_BUDGET = 8000;

export function parseJson(text: string): JsonSuccess | JsonFailure {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const posMatch = /position (\d+)/i.exec(raw);
    const position = posMatch ? Number(posMatch[1]) : null;
    const detail = localizeJsonMessage(
      raw
        .replace(/^SyntaxError:\s*/i, '')
        .replace(/\s+in JSON at position \d+( \(line \d+ column \d+\))?/i, '')
        .replace(/\s+at position \d+( \(line \d+ column \d+\))?/i, '')
        .trim(),
    );
    if (position == null) return { ok: false, message: detail || '无法解析', position: null };
    const head = text.slice(0, position);
    const line = head.split('\n').length;
    // lastIndexOf is -1 when the error is on the first line, which makes the column 1-based.
    const col = position - head.lastIndexOf('\n');
    return { ok: false, message: `第 ${line} 行，第 ${col} 列：${detail}`, position };
  }
}

export function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

export function compressJson(value: unknown): string {
  return JSON.stringify(value);
}

function localizeJsonMessage(detail: string): string {
  if (/unexpected end of json input/i.test(detail)) return '内容不完整';
  if (/unexpected token/i.test(detail) || /is not valid json/i.test(detail)) return '出现了无法识别的内容';
  if (/expected property name/i.test(detail)) return '这里应该是字段名或 }';
  if (/expected ',' or '}'|after property value/i.test(detail)) return '这里应该是逗号或 }';
  if (/expected ',' or ']'/i.test(detail)) return '这里应该是逗号或 ]';
  if (/unexpected non-whitespace|after json/i.test(detail)) return '结束之后还有多余内容';
  if (/bad control character|bad escaped character|unterminated string/i.test(detail)) return '字符串没有正确结束';
  return detail || '无法解析';
}

function isBranch(value: unknown): value is unknown[] | Record<string, unknown> {
  return Array.isArray(value) || (!!value && typeof value === 'object');
}

function entriesOf(value: unknown): [string, unknown][] {
  if (Array.isArray(value)) return value.map((item, index) => [String(index), item]);
  if (value && typeof value === 'object') return Object.entries(value as Record<string, unknown>);
  return [];
}

function childPath(parent: string, key: string): string {
  return `${parent}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

function describe(value: unknown): string {
  if (Array.isArray(value)) return `数组 · ${value.length} 项`;
  if (value !== null && typeof value === 'object') return `对象 · ${Object.keys(value).length} 个字段`;
  if (typeof value === 'string') return '字符串';
  if (typeof value === 'number') return '数字';
  if (typeof value === 'boolean') return '布尔';
  if (value === null) return 'null';
  return '';
}

function branchLabel(value: unknown): string {
  if (Array.isArray(value)) return `[${value.length}]`;
  return `{${Object.keys(value as Record<string, unknown>).length}}`;
}

function valueClass(value: unknown): string {
  if (typeof value === 'string') return 'jt-str';
  if (typeof value === 'number') return 'jt-num';
  if (typeof value === 'boolean') return 'jt-bool';
  if (value === null) return 'jt-null';
  return 'jt-meta';
}

function previewPrimitive(value: unknown): { text: string; title?: string } {
  if (typeof value === 'string') {
    const full = JSON.stringify(value);
    if (full.length > 240) return { text: full.slice(0, 240) + '…', title: value };
    return { text: full };
  }
  if (typeof value === 'number') return { text: Number.isFinite(value) ? String(value) : 'null' };
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false' };
  if (value === null) return { text: 'null' };
  return { text: String(value) };
}

function clipKey(key: string): { text: string; title?: string } {
  if (key.length <= 160) return { text: key };
  return { text: key.slice(0, 160) + '…', title: key };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function chevron(state: boolean | 'spacer'): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'jt-chevron' + (state === true ? ' open' : state === 'spacer' ? ' spacer' : '');
  if (state === 'spacer') return span;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M6 4l4 4-4 4');
  svg.appendChild(path);
  span.appendChild(svg);
  return span;
}

export interface JsonTree {
  reset(): void;
  show(value: unknown): void;
  showError(message: string): void;
  expandAll(): ExpandResult;
  collapseAll(): void;
  /** True when the open tree is large enough that refreshes should wait. */
  isHeavy(): boolean;
}

/** Collapsible JSON tree. Children stay out of the DOM until their parent is opened. */
export function createJsonTree(body: HTMLElement, summary: HTMLElement): JsonTree {
  const expanded = new Set<string>();
  const limits = new Map<string, number>();
  let current: unknown;
  let hasValue = false;
  let seeded = false;
  let invalid = false;
  let errorMessage = '';
  let truncated = false;
  let rows = 0;

  body.setAttribute('role', 'tree');
  body.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const more = target.closest<HTMLElement>('[data-more]');
    if (more) {
      const path = more.dataset.more ?? '';
      limits.set(path, (limits.get(path) ?? PAGE) + PAGE);
      render();
      return;
    }
    const row = target.closest<HTMLElement>('.jt-row');
    if (!row || row.dataset.branch !== '1') return;
    const path = row.dataset.path ?? '';
    if (expanded.has(path)) expanded.delete(path);
    else expanded.add(path);
    render();
  });

  function seed(value: unknown) {
    expanded.clear();
    limits.clear();
    const walk = (node: unknown, path: string, depth: number) => {
      if (!isBranch(node) || depth >= DEFAULT_DEPTH) return;
      expanded.add(path);
      for (const [key, child] of entriesOf(node)) walk(child, childPath(path, key), depth + 1);
    };
    walk(value, '', 0);
  }

  function render() {
    rows = 0;
    truncated = false;
    const frag = document.createDocumentFragment();
    if (invalid) {
      const el = document.createElement('div');
      el.className = 'jt-error';
      el.textContent = errorMessage;
      frag.appendChild(el);
    } else if (hasValue) {
      renderValue(frag, current, '', null, false);
      if (truncated) {
        const note = document.createElement('div');
        note.className = 'jt-note';
        note.textContent = '节点较多，只显示了一部分。先折叠上层，再展开其他分支。';
        frag.appendChild(note);
      }
    }
    body.replaceChildren(frag);
  }

  function renderValue(parent: Node, value: unknown, path: string, key: string | null, indexed: boolean) {
    if (rows >= MAX_ROWS) {
      truncated = true;
      return;
    }
    rows++;
    const branch = isBranch(value);
    const open = branch && expanded.has(path);
    const node = document.createElement('div');
    node.className = 'jt-node';
    const row = document.createElement('div');
    row.className = 'jt-row' + (branch ? ' branch' : '');
    row.dataset.path = path;
    if (branch) {
      row.dataset.branch = '1';
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    row.appendChild(chevron(branch ? open : 'spacer'));
    if (key !== null) {
      const shown = clipKey(key);
      const keyEl = document.createElement('span');
      keyEl.className = indexed ? 'jt-index' : 'jt-key';
      keyEl.textContent = shown.text;
      if (shown.title) keyEl.title = shown.title;
      row.appendChild(keyEl);
      const colon = document.createElement('span');
      colon.className = 'jt-punct';
      colon.textContent = ':';
      row.appendChild(colon);
    }
    const val = document.createElement('span');
    if (branch) {
      val.className = 'jt-meta';
      val.textContent = branchLabel(value);
    } else {
      const shown = previewPrimitive(value);
      val.className = valueClass(value);
      val.textContent = shown.text;
      if (shown.title) val.title = shown.title;
    }
    row.appendChild(val);
    node.appendChild(row);
    if (open) {
      if (rows >= MAX_ROWS) truncated = true;
      else renderChildren(node, value, path);
    }
    parent.appendChild(node);
  }

  function renderChildren(parent: HTMLElement, value: unknown, path: string) {
    const entries = entriesOf(value);
    const shown = Math.min(entries.length, limits.get(path) ?? PAGE);
    const kids = document.createElement('div');
    kids.className = 'jt-kids';
    const indexed = Array.isArray(value);
    for (let i = 0; i < shown; i++) {
      if (rows >= MAX_ROWS) {
        truncated = true;
        break;
      }
      const [key, child] = entries[i];
      renderValue(kids, child, childPath(path, key), key, indexed);
    }
    if (!truncated && shown < entries.length) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'jt-more';
      more.dataset.more = path;
      more.textContent = `还有 ${entries.length - shown} 项`;
      kids.appendChild(more);
    }
    parent.appendChild(kids);
  }

  return {
    reset() {
      seeded = false;
      hasValue = false;
      invalid = false;
      errorMessage = '';
      current = undefined;
      expanded.clear();
      limits.clear();
      truncated = false;
      body.replaceChildren();
      summary.textContent = '';
    },
    show(value: unknown) {
      current = value;
      hasValue = true;
      invalid = false;
      errorMessage = '';
      if (!seeded) {
        seed(value);
        seeded = true;
      }
      summary.textContent = describe(value);
      render();
    },
    showError(message: string) {
      invalid = true;
      errorMessage = message;
      summary.textContent = '无法解析';
      render();
    },
    expandAll() {
      if (!hasValue || invalid) return 'noop';
      const next = new Set<string>();
      let budget = EXPAND_BUDGET;
      let capped = false;
      const walk = (node: unknown, path: string) => {
        if (!isBranch(node)) return;
        if (budget <= 0) {
          capped = true;
          return;
        }
        budget--;
        next.add(path);
        for (const [key, child] of entriesOf(node)) {
          if (budget <= 0) {
            capped = true;
            return;
          }
          walk(child, childPath(path, key));
        }
      };
      walk(current, '');
      expanded.clear();
      for (const path of next) expanded.add(path);
      limits.clear();
      for (const path of next) limits.set(path, Number.MAX_SAFE_INTEGER);
      render();
      return capped || truncated ? 'capped' : 'ok';
    },
    collapseAll() {
      expanded.clear();
      limits.clear();
      if (hasValue && isBranch(current)) expanded.add('');
      render();
    },
    isHeavy() {
      return expanded.size > 250 || truncated;
    },
  };
}
