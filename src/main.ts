import './styles.css';
import type { EditorState } from '@codemirror/state';
import { createEditor, openEditorSearch, undo, redo, type DocKind } from './editor';
import { compressJson, createJsonTree, formatJson, parseJson, type JsonFailure } from './jsonview';
import { patchPreview, renderMarkdown } from './preview';
import { PreviewSearch } from './previewsearch';
import { FileTree } from './filetree';
import { TabBar } from './tabs';
import { ScrollSync } from './scrollsync';
import { closeMenu, createMenuBar, showMenu, type MenuItem } from './menu';
import { basename, dirname, isInside, resolvePath, samePath } from './paths';

type Mode = 'edit' | 'split' | 'preview';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const api = window.api;

const appEl = $('app');
const sidebar = $('sidebar');
const workspace = $('workspace');
const previewPane = $('preview-pane');
const previewEl = $('preview');
const docName = $('doc-name');
const statusPath = $('status-path');
const statusCursor = $('status-cursor');
const statusCount = $('status-count');
const statusMode = $('status-mode');

const MODE_LABEL: Record<Mode, string> = { edit: '纯编辑', split: '双栏预览', preview: '纯预览' };
const OPEN_RE = /\.(md|markdown|mdown|mkd|mdx|txt|json)$/i;

function kindOf(name: string | null | undefined): DocKind {
  return name && /\.json$/i.test(name) ? 'json' : 'markdown';
}

// ---------- Persistent settings ----------

const settings = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem('mv.' + key);
      return v === null ? fallback : (JSON.parse(v) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown) {
    localStorage.setItem('mv.' + key, JSON.stringify(value));
  },
};

// ---------- Documents (one per tab) ----------

interface Doc {
  id: number;
  path: string | null;
  untitledName: string;
  kind: DocKind;
  /** JSON only: keep the tree panel open for this tab. */
  treeOpen: boolean;
  saved: string;
  state: EditorState;
  dirty: boolean;
  editorScroll: number;
  previewScroll: number;
}

const docs: Doc[] = [];
let active: Doc | null = null;
let nextId = 1;

const ui = {
  mode: settings.get<Mode>('mode', 'split'),
  lastEditMode: settings.get<Mode>('lastEditMode', 'split'),
  fontSize: settings.get<number>('fontSize', 15),
  previewStale: true,
};

const editor = createEditor($('editor-pane'), onDocChange, (line, col) => {
  statusCursor.textContent = `第 ${line} 行，第 ${col} 列`;
});

const sync = new ScrollSync(editor.view, previewPane, previewEl);
const previewSearch = new PreviewSearch($('preview-wrap'), previewPane, previewEl);
const jsonTree = createJsonTree($('json-tree-body'), $('json-tree-summary'));
let jsonTreeDocId = -1;
let jsonTreeTimer = 0;
let flashTimer = 0;

const tabs = new TabBar($('tabbar'), {
  onActivate: (id) => activate(docById(id)),
  onClose: (id) => void closeDoc(docById(id)),
  onContextMenu: (id, x, y) => showTabMenu(docById(id), x, y),
  onNew: () => newFile(),
});

const tree = new FileTree($('file-tree'), {
  onOpenFile: (p) => void openFile(p),
  onCloseRoot: (root) => void closeFolder(root),
  onContextMenu: (target, x, y) => showTreeMenu(target, x, y),
});

const docById = (id: number) => docs.find((d) => d.id === id) ?? null;
const docTitle = (d: Doc) => (d.path ? basename(d.path) : d.untitledName);
const docText = (d: Doc) => (d === active ? editor.view.state.doc.toString() : d.state.doc.toString());

function nextUntitledName() {
  for (let i = 1; ; i++) {
    const name = i === 1 ? '未命名.md' : `未命名-${i}.md`;
    if (!docs.some((d) => !d.path && d.untitledName === name)) return name;
  }
}

function createDoc(path: string | null, content: string, untitledName?: string): Doc {
  const name = untitledName ?? (path ? '' : nextUntitledName());
  const kind = kindOf(path ?? name);
  const doc: Doc = {
    id: nextId++,
    path,
    untitledName: name,
    kind,
    treeOpen: false,
    saved: content,
    state: editor.newState(content, kind),
    dirty: false,
    editorScroll: 0,
    previewScroll: 0,
  };
  const idx = active ? docs.indexOf(active) + 1 : docs.length;
  docs.splice(idx, 0, doc);
  return doc;
}

function stashActive() {
  if (!active) return;
  active.state = editor.view.state;
  active.editorScroll = editor.view.scrollDOM.scrollTop;
  active.previewScroll = previewPane.scrollTop;
}

function activate(doc: Doc | null) {
  if (doc && doc === active) return;
  stashActive();
  active = doc;
  appEl.classList.toggle('no-doc', !doc);
  if (doc) {
    editor.setState(doc.state);
    const head = doc.state.selection.main.head;
    const line = doc.state.doc.lineAt(head);
    statusCursor.textContent = `第 ${line.number} 行，第 ${head - line.from + 1} 列`;
    previewEl.replaceChildren();
    lastRenderMs = 0;
    ui.previewStale = true;
    applyView();
    if (doc.kind !== 'json' && ui.mode !== 'edit') renderPreview();
    requestAnimationFrame(() => {
      editor.view.scrollDOM.scrollTop = doc.editorScroll;
      previewPane.scrollTop = doc.previewScroll;
      if (doc.kind === 'json') editor.view.requestMeasure();
      sync.invalidate();
    });
    if (doc.kind === 'json' || ui.mode !== 'preview') editor.focus();
  } else {
    previewSearch.close();
    previewEl.replaceChildren();
    applyView();
  }
  updateCount();
  refreshChrome();
  persistSession();
}

/** Tabs, title, status bar, tree highlight, window dirty flag. */
function refreshChrome() {
  tabs.render(
    docs.map((d) => ({ id: d.id, title: docTitle(d), tooltip: d.path ?? '未保存的新文档', dirty: d.dirty })),
    active?.id ?? null,
  );
  const name = active ? docTitle(active) : 'Markdown View';
  docName.textContent = name;
  docName.title = active?.path ?? '';
  statusPath.textContent = active ? (active.path ?? '未保存的新文档') : '';
  document.title = active ? `${active.dirty ? '● ' : ''}${name} - Markdown View` : 'Markdown View';
  tree.setActive(active?.path ?? null);
  api.setDirty(docs.some((d) => d.dirty));
}

function persistSession() {
  settings.set('openFiles', docs.filter((d) => d.path).map((d) => d.path));
  settings.set('activeFile', active?.path ?? null);
}

// ---------- Rendering ----------

let renderTimer = 0;
let countTimer = 0;
let lastRenderMs = 0;

function onDocChange(text: string) {
  if (!active) return;
  const dirty = text !== active.saved;
  if (dirty !== active.dirty) {
    active.dirty = dirty;
    refreshChrome();
  }
  clearTimeout(countTimer);
  countTimer = window.setTimeout(updateCount, 300);
  if (active.kind === 'json') {
    if (active.treeOpen) scheduleJsonTree();
    return;
  }
  ui.previewStale = true;
  scheduleRender(text.length);
}

function scheduleRender(len: number) {
  if (ui.mode === 'edit' || active?.kind === 'json') return;
  clearTimeout(renderTimer);
  // Small docs update almost instantly; for big docs the debounce grows with
  // the measured render cost so typing is never interrupted mid-burst.
  const base = len < 20_000 ? 30 : len < 200_000 ? 120 : 250;
  const delay = Math.min(1500, Math.max(base, lastRenderMs * 2));
  renderTimer = window.setTimeout(renderPreview, delay);
}

function renderPreview() {
  clearTimeout(renderTimer);
  if (!ui.previewStale || !active || active.kind === 'json') return;
  ui.previewStale = false;
  const t0 = performance.now();
  patchPreview(previewEl, renderMarkdown(editor.getDoc(), active.path));
  lastRenderMs = performance.now() - t0;
  sync.invalidate();
  previewSearch.refresh();
}

// Images change layout after they load; rebuild the scroll map.
let rebuildTimer = 0;
const scheduleRebuild = () => {
  clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(() => sync.invalidate(), 100);
};
previewEl.addEventListener('load', scheduleRebuild, true);
new ResizeObserver(scheduleRebuild).observe(previewEl);

function updateCount() {
  if (!active) {
    statusCount.textContent = '';
    return;
  }
  const text = editor.getDoc();
  if (active.kind === 'json') {
    statusCount.textContent = `${editor.view.state.doc.lines} 行 · ${text.length} 字符`;
    return;
  }
  const cjkRe = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;
  const cjk = (text.match(cjkRe) || []).length;
  const words = (text.replace(cjkRe, ' ').match(/[A-Za-z0-9_\u00C0-\u024F'-]+/g) || []).length;
  statusCount.textContent = `${editor.view.state.doc.lines} 行 · ${cjk + words} 字`;
}

// ---------- Search routing ----------

// Remember which pane was used last so Ctrl+F in split view searches there.
let lastPane: 'editor' | 'preview' = 'editor';
$('editor-pane').addEventListener('focusin', () => (lastPane = 'editor'));
$('preview-wrap').addEventListener('focusin', () => (lastPane = 'preview'));
$('preview-wrap').addEventListener('mousedown', () => (lastPane = 'preview'));

function find(withReplace = false) {
  if (!active) return;
  if (active.kind === 'json') {
    openEditorSearch(editor.view, withReplace);
    return;
  }
  const usePreview = ui.mode === 'preview' || (ui.mode === 'split' && lastPane === 'preview' && !withReplace);
  if (usePreview) previewSearch.open();
  else openEditorSearch(editor.view, withReplace);
}

// ---------- Modes & layout ----------

/** Markdown keeps the edit / split / preview switch. JSON is the editor, plus an optional tree. */
function applyView() {
  const json = active?.kind === 'json';
  const tree = !!json && !!active?.treeOpen;
  appEl.classList.toggle('json-doc', !!json);
  $('mode-switch').hidden = !!json;
  $('json-bar').hidden = !json;
  $('btn-json-tree').classList.toggle('active', tree);
  $('btn-json-tree').setAttribute('aria-pressed', tree ? 'true' : 'false');
  const mode = json ? (tree ? 'json-tree' : 'json') : ui.mode;
  workspace.dataset.mode = mode;
  appEl.dataset.mode = mode;
  statusMode.textContent = json ? (tree ? 'JSON · 树形' : 'JSON') : MODE_LABEL[ui.mode];
  sync.enabled = !json && ui.mode === 'split';
  if (json) previewSearch.close();
  if (!json) {
    document.querySelectorAll<HTMLButtonElement>('#mode-switch button').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === ui.mode);
    });
  }
  if (tree) scheduleJsonTree(0);
}

function setMode(mode: Mode) {
  if (active?.kind === 'json') return;
  const prev = ui.mode;
  ui.mode = mode;
  if (mode !== 'preview') ui.lastEditMode = mode;
  settings.set('mode', mode);
  settings.set('lastEditMode', ui.lastEditMode);
  applyView();
  if (mode !== 'edit') renderPreview();
  else previewSearch.close();
  requestAnimationFrame(() => {
    sync.invalidate();
    // Keep the reading position when switching between views.
    if (prev === 'edit' && mode !== 'edit') syncPreviewToEditor();
    if (!active) return;
    if (mode === 'edit' || mode === 'split') editor.focus();
    else previewPane.focus();
  });
}

function syncPreviewToEditor() {
  const was = sync.enabled;
  sync.enabled = true;
  editor.view.scrollDOM.dispatchEvent(new Event('scroll'));
  sync.enabled = was;
}

document.querySelectorAll<HTMLButtonElement>('#mode-switch button').forEach((b) => {
  b.addEventListener('click', () => setMode(b.dataset.mode as Mode));
});

const sidebarHidden = () => appEl.classList.contains('sidebar-collapsed');
function setSidebarCollapsed(collapsed: boolean) {
  appEl.classList.toggle('sidebar-collapsed', collapsed);
  settings.set('sidebarCollapsed', collapsed);
}
setSidebarCollapsed(settings.get('sidebarCollapsed', false));

appEl.style.setProperty('--sidebar-width', settings.get('sidebarWidth', 240) + 'px');
workspace.style.setProperty('--split', String(settings.get('splitRatio', 0.5)));

function makeResizer(handle: HTMLElement, onMove: (e: PointerEvent) => void, onEnd: () => void) {
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => onMove(ev);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      onEnd();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

makeResizer(
  $('sidebar-resizer'),
  (e) => appEl.style.setProperty('--sidebar-width', Math.max(160, Math.min(600, e.clientX)) + 'px'),
  () => settings.set('sidebarWidth', sidebar.getBoundingClientRect().width),
);

makeResizer(
  $('split-resizer'),
  (e) => {
    const rect = workspace.getBoundingClientRect();
    workspace.style.setProperty('--split', String(Math.max(0.2, Math.min(0.8, (e.clientX - rect.left) / rect.width))));
  },
  () => {
    settings.set('splitRatio', Number(workspace.style.getPropertyValue('--split')));
    sync.invalidate();
  },
);

// ---------- Fonts ----------

interface FontOption {
  id: string;
  label: string;
  family: string; // primary family used for the "installed" check
  stack: string;
}

const FONT_OPTIONS: FontOption[] = [
  {
    id: 'sarasa',
    label: '更纱黑体 Sarasa Mono SC',
    family: 'Sarasa Mono SC',
    stack: "'Sarasa Mono SC', 'Sarasa Term SC', Consolas, 'Microsoft YaHei', monospace",
  },
  {
    id: 'yahei',
    label: '微软雅黑',
    family: 'Microsoft YaHei',
    stack: "'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif",
  },
  {
    id: 'consolas',
    label: 'Consolas + 雅黑',
    family: 'Consolas',
    stack: "Consolas, 'Microsoft YaHei', monospace",
  },
];

/** Detect a locally installed font by comparing glyph widths with fallbacks. */
function isFontInstalled(family: string): boolean {
  const ctx = document.createElement('canvas').getContext('2d')!;
  const sample = 'mmmmmmmmlli1WW汉字测试';
  return ['monospace', 'serif', 'sans-serif'].some((fallback) => {
    ctx.font = `32px ${fallback}`;
    const base = ctx.measureText(sample).width;
    ctx.font = `32px '${family}', ${fallback}`;
    return ctx.measureText(sample).width !== base;
  });
}

const installed = new Map(FONT_OPTIONS.map((f) => [f.id, isFontInstalled(f.family)]));
const firstInstalled = (prefer: string[]) => prefer.find((id) => installed.get(id)) ?? prefer[prefer.length - 1];

const fontState = {
  editorFont: settings.get<string>('editorFont', firstInstalled(['sarasa', 'yahei', 'consolas'])),
  previewFont: settings.get<string>('previewFont', firstInstalled(['yahei', 'sarasa'])),
};

const fontMenu = $('font-menu');
const fontBtn = $('btn-font');

function applyFonts() {
  const root = document.documentElement.style;
  const stackOf = (id: string) => (FONT_OPTIONS.find((f) => f.id === id) ?? FONT_OPTIONS[0]).stack;
  root.setProperty('--editor-font', stackOf(fontState.editorFont));
  root.setProperty('--preview-font', stackOf(fontState.previewFont));
  // Code inside the preview always uses a monospace face.
  root.setProperty('--code-font', stackOf(installed.get('sarasa') ? 'sarasa' : 'consolas'));
  settings.set('editorFont', fontState.editorFont);
  settings.set('previewFont', fontState.previewFont);
  renderFontMenu();
  editor.view.requestMeasure();
  scheduleRebuild();
}

function renderFontMenu() {
  fontMenu.querySelectorAll<HTMLElement>('.popover-options').forEach((group) => {
    const key = group.dataset.setting as keyof typeof fontState;
    group.replaceChildren(
      ...FONT_OPTIONS.map((f) => {
        const b = document.createElement('button');
        b.className = 'popover-option' + (fontState[key] === f.id ? ' selected' : '');
        b.style.fontFamily = f.stack;
        b.disabled = !installed.get(f.id);
        b.innerHTML = '<span class="check">✓</span>';
        b.append(f.label);
        if (!installed.get(f.id)) {
          const hint = document.createElement('span');
          hint.className = 'hint';
          hint.textContent = '未安装';
          b.append(hint);
        }
        b.addEventListener('click', () => {
          fontState[key] = f.id;
          applyFonts();
        });
        return b;
      }),
    );
  });
  $('font-size-value').textContent = String(ui.fontSize);
}

function toggleFontMenu(show = fontMenu.hidden) {
  fontMenu.hidden = !show;
  fontBtn.classList.toggle('on', show);
}
fontBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleFontMenu();
});
fontMenu.addEventListener('click', (e) => e.stopPropagation());
document.addEventListener('click', () => toggleFontMenu(false));

// 「标准」is the face's own weight: a centered text-stroke was drawing a second
// edge inside every stroke (the 重影). 「纤细」uses the light face. 「加粗」adds
// an outward-only hairline, painted under the fill so it doesn't double the glyph.
const WEIGHTS: Record<string, { text: string; ui: string; weight: string }> = {
  light: { text: '0px', ui: '0px', weight: '300' },
  normal: { text: '0px', ui: '0px', weight: '400' },
  medium: { text: '0.36px', ui: '0.28px', weight: '400' },
};
function setFontWeight(w: string) {
  const weight = WEIGHTS[w] ? w : 'normal';
  settings.set('fontWeight', weight);
  const spec = WEIGHTS[weight];
  const root = document.documentElement.style;
  root.setProperty('--text-stroke', spec.text);
  root.setProperty('--ui-stroke', spec.ui);
  root.setProperty('--ui-weight', spec.weight);
  document.querySelectorAll<HTMLButtonElement>('#weight-row button').forEach((b) => {
    b.classList.toggle('active', b.dataset.weight === weight);
  });
  editor.view.requestMeasure();
}
document.querySelectorAll<HTMLButtonElement>('#weight-row button').forEach((b) => {
  b.addEventListener('click', () => setFontWeight(b.dataset.weight!));
});
setFontWeight(settings.get<string>('fontWeight', 'normal'));

function setFontSize(px: number) {
  ui.fontSize = Math.max(11, Math.min(28, px));
  settings.set('fontSize', ui.fontSize);
  appEl.style.setProperty('--editor-font-size', ui.fontSize + 'px');
  appEl.style.setProperty('--preview-font-size', ui.fontSize + 1 + 'px');
  $('font-size-value').textContent = String(ui.fontSize);
  editor.view.requestMeasure();
  scheduleRebuild();
}
$('btn-font-dec').addEventListener('click', () => setFontSize(ui.fontSize - 1));
$('btn-font-inc').addEventListener('click', () => setFontSize(ui.fontSize + 1));
setFontSize(ui.fontSize);
applyFonts();

// ---------- File operations ----------

async function openFile(path: string) {
  const existing = docs.find((d) => samePath(d.path, path));
  if (existing) return activate(existing);
  try {
    const content = await api.readFile(path);
    // A pristine untitled tab (e.g. the welcome page) gets replaced.
    const replace = active && !active.path && !active.dirty && docs.length === 1 ? active : null;
    const doc = createDoc(path, content);
    activate(doc);
    if (replace) removeDoc(replace);
    // With an empty workspace, show the file's folder so its neighbours are browsable.
    if (tree.rootPaths.length === 0) await addFolder(dirname(path));
  } catch (err) {
    alert(`无法打开文件：\n${path}\n\n${(err as Error).message}`);
  }
}

function newFile() {
  activate(createDoc(null, ''));
}

async function addFolder(dir: string) {
  await tree.addRoot(dir);
  afterRootsChanged();
}

async function closeFolder(root: string) {
  await tree.removeRoot(root);
  afterRootsChanged();
}

async function closeAllFolders() {
  await tree.setRoots([]);
  afterRootsChanged();
}

function afterRootsChanged() {
  const roots = tree.rootPaths;
  sidebar.classList.toggle('has-folder', roots.length > 0);
  settings.set('roots', roots);
  settings.set('expanded', tree.getExpanded());
  void api.watch(roots);
  tree.setActive(active?.path ?? null);
}

async function save(doc: Doc | null = active): Promise<boolean> {
  if (!doc) return false;
  if (!doc.path) {
    if (doc !== active) activate(doc);
    const base = tree.rootPaths[0];
    const path = await api.saveDialog(base ? resolvePath(base, doc.untitledName) : doc.untitledName);
    if (!path) return false;
    return writeTo(doc, path);
  }
  return writeTo(doc, doc.path);
}

async function saveAs(doc: Doc | null = active): Promise<boolean> {
  if (!doc) return false;
  const path = await api.saveDialog(doc.path ?? doc.untitledName);
  return path ? writeTo(doc, path) : false;
}

async function writeTo(doc: Doc, path: string): Promise<boolean> {
  const content = docText(doc);
  try {
    await api.writeFile(path, content);
  } catch (err) {
    alert(`保存失败：\n${(err as Error).message}`);
    return false;
  }
  const pathChanged = !samePath(path, doc.path);
  doc.path = path;
  doc.saved = content;
  doc.dirty = false;
  if (pathChanged) {
    // Saving onto a file that is open in another tab: keep just this one.
    const dup = docs.find((d) => d !== doc && samePath(d.path, path));
    if (dup) removeDoc(dup);
    ensureKind(doc);
    if (doc === active && doc.kind !== 'json') {
      ui.previewStale = true; // relative image paths may resolve differently
      if (ui.mode !== 'edit') renderPreview();
    }
    if (tree.rootPaths.some((r) => isInside(path, r))) await tree.refresh();
    persistSession();
  }
  refreshChrome();
  return true;
}

async function saveAll(): Promise<boolean> {
  for (const d of docs.filter((x) => x.dirty)) {
    if (!(await save(d))) return false;
  }
  return true;
}

/** Remove a tab without prompting; picks a neighbour if it was active. */
function removeDoc(doc: Doc) {
  const idx = docs.indexOf(doc);
  if (idx < 0) return;
  docs.splice(idx, 1);
  if (doc === active) {
    active = null; // nothing to stash
    activate(docs[idx] ?? docs[idx - 1] ?? null);
  } else {
    refreshChrome();
    persistSession();
  }
}

/** Close a tab, asking to save first if needed. Returns false if cancelled. */
async function closeDoc(doc: Doc | null): Promise<boolean> {
  if (!doc) return true;
  if (doc.dirty || (doc === active && editor.getDoc() !== doc.saved)) {
    activate(doc);
    const choice = await api.confirmDiscard(docTitle(doc));
    if (choice === 'cancel') return false;
    if (choice === 'save' && !(await save(doc))) return false;
  }
  removeDoc(doc);
  return true;
}

async function closeMany(list: Doc[]) {
  for (const d of list) {
    if (!(await closeDoc(d))) return;
  }
}

function cycleTab(dir: 1 | -1) {
  if (docs.length < 2 || !active) return;
  const idx = docs.indexOf(active);
  activate(docs[(idx + dir + docs.length) % docs.length]);
}

// ---------- Context menus ----------

function showTabMenu(doc: Doc | null, x: number, y: number) {
  if (!doc) return;
  const idx = docs.indexOf(doc);
  const items: MenuItem[] = [
    { label: '关闭', shortcut: 'Ctrl+W', action: () => void closeDoc(doc) },
    { label: '关闭其他', disabled: docs.length < 2, action: () => void closeMany(docs.filter((d) => d !== doc)) },
    { label: '关闭右侧', disabled: idx === docs.length - 1, action: () => void closeMany(docs.slice(idx + 1)) },
    { label: '关闭已保存', action: () => void closeMany(docs.filter((d) => !d.dirty)) },
    { label: '全部关闭', action: () => void closeMany([...docs]) },
    { type: 'separator' },
    { label: '保存', shortcut: 'Ctrl+S', action: () => void save(doc) },
    { label: '复制路径', disabled: !doc.path, action: () => doc.path && api.copyText(doc.path) },
    { label: '在资源管理器中显示', disabled: !doc.path, action: () => doc.path && api.showItemInFolder(doc.path) },
  ];
  showMenu(items, x, y);
}

function showTreeMenu(target: { path: string; type: 'dir' | 'file' | 'root' }, x: number, y: number) {
  const items: MenuItem[] = [];
  if (target.type === 'file') {
    const open = docs.find((d) => samePath(d.path, target.path));
    items.push({ label: '打开', action: () => void openFile(target.path) });
    if (open) items.push({ label: '关闭文件', action: () => void closeDoc(open) });
  } else {
    items.push({ label: '展开 / 折叠', action: () => tree.toggle(target.path) });
  }
  if (target.type === 'root') {
    items.push({ label: '刷新', action: () => void tree.refresh() });
    items.push({ type: 'separator' }, { label: '关闭文件夹', action: () => void closeFolder(target.path) });
  }
  items.push(
    { type: 'separator' },
    { label: '复制路径', action: () => api.copyText(target.path) },
    { label: '在资源管理器中显示', action: () => api.showItemInFolder(target.path) },
  );
  showMenu(items, x, y);
}

// ---------- JSON ----------

function flash(message: string, error = false) {
  const el = $('status-flash');
  el.textContent = message;
  el.classList.toggle('error', error);
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    el.textContent = '';
    el.classList.remove('error');
  }, 2800);
}

function scheduleJsonTree(delay?: number) {
  clearTimeout(jsonTreeTimer);
  const wait = delay ?? (jsonTree.isHeavy() || editor.view.state.doc.length > 200_000 ? 280 : 80);
  jsonTreeTimer = window.setTimeout(renderJsonTree, wait);
}

function renderJsonTree() {
  if (!active || active.kind !== 'json' || !active.treeOpen) return;
  if (jsonTreeDocId !== active.id) {
    jsonTree.reset();
    jsonTreeDocId = active.id;
  }
  const parsed = parseJson(editor.getDoc());
  if (!parsed.ok) jsonTree.showError(parsed.message);
  else jsonTree.show(parsed.value);
}

function showJsonError(parsed: JsonFailure) {
  flash(`无法解析 JSON：${parsed.message}`, true);
  if (parsed.position != null) {
    const pos = Math.min(parsed.position, editor.view.state.doc.length);
    editor.view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    editor.focus();
  }
  if (active?.treeOpen) jsonTree.showError(parsed.message);
}

/** Returns false when the text is already in the requested shape. */
function replaceEditorText(next: string): boolean {
  const view = editor.view;
  if (view.state.doc.toString() === next) return false;
  const head = view.state.selection.main.head;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: next },
    selection: { anchor: Math.min(head, next.length) },
  });
  return true;
}

function formatActiveJson() {
  if (active?.kind !== 'json') return;
  const parsed = parseJson(editor.getDoc());
  if (!parsed.ok) {
    showJsonError(parsed);
    return;
  }
  flash(replaceEditorText(formatJson(parsed.value)) ? '已格式化' : '已经是格式化后的内容');
}

function compressActiveJson() {
  if (active?.kind !== 'json') return;
  const parsed = parseJson(editor.getDoc());
  if (!parsed.ok) {
    showJsonError(parsed);
    return;
  }
  flash(replaceEditorText(compressJson(parsed.value)) ? '已压缩' : '已经是压缩后的内容');
}

function compressCopyActiveJson() {
  if (active?.kind !== 'json') return;
  const parsed = parseJson(editor.getDoc());
  if (!parsed.ok) {
    showJsonError(parsed);
    return;
  }
  api.copyText(compressJson(parsed.value));
  flash('已复制压缩后的 JSON');
}

function copyActiveJson() {
  if (active?.kind !== 'json') return;
  api.copyText(editor.getDoc());
  flash('已复制');
}

function toggleJsonTree() {
  if (active?.kind !== 'json') return;
  active.treeOpen = !active.treeOpen;
  applyView();
  requestAnimationFrame(() => editor.view.requestMeasure());
}

/** Saving as .json / .md swaps the editor language without dropping the text. */
function ensureKind(doc: Doc) {
  const kind = kindOf(doc.path ?? doc.untitledName);
  if (kind === doc.kind) return;
  const text = docText(doc);
  const head = (doc === active ? editor.view.state : doc.state).selection.main.head;
  const scroll = doc === active ? editor.view.scrollDOM.scrollTop : doc.editorScroll;
  doc.kind = kind;
  doc.treeOpen = false;
  doc.state = editor.newState(text, kind);
  if (jsonTreeDocId === doc.id) {
    jsonTree.reset();
    jsonTreeDocId = -1;
  }
  if (doc === active) {
    editor.setState(doc.state);
    editor.view.dispatch({ selection: { anchor: Math.min(head, text.length) } });
    editor.view.scrollDOM.scrollTop = scroll;
    applyView();
  }
}

// ---------- Commands, menu bar & shortcuts ----------

const commands = {
  new: () => newFile(),
  'open-file': async () => {
    for (const p of await api.openFileDialog()) await openFile(p);
  },
  'open-folder': async () => {
    const d = await api.openFolderDialog();
    if (d) await addFolder(d);
  },
  save: () => void save(),
  'save-as': () => void saveAs(),
  'save-all': () => void saveAll(),
  'close-tab': () => void closeDoc(active),
  'close-all-tabs': () => void closeMany([...docs]),
  'close-folders': () => void closeAllFolders(),
  'next-tab': () => cycleTab(1),
  'prev-tab': () => cycleTab(-1),
  'mode-edit': () => setMode('edit'),
  'mode-split': () => setMode('split'),
  'mode-preview': () => setMode('preview'),
  'mode-toggle': () => setMode(ui.mode === 'preview' ? ui.lastEditMode : 'preview'),
  'json-format': () => formatActiveJson(),
  'json-compress': () => compressActiveJson(),
  'json-compress-copy': () => compressCopyActiveJson(),
  'json-copy': () => copyActiveJson(),
  'json-tree': () => toggleJsonTree(),
  'toggle-sidebar': () => setSidebarCollapsed(!sidebarHidden()),
  'zoom-in': () => setFontSize(ui.fontSize + 1),
  'zoom-out': () => setFontSize(ui.fontSize - 1),
  'zoom-reset': () => setFontSize(15),
  find: () => find(false),
  replace: () => find(true),
  undo: () => (active && document.activeElement?.closest('.cm-editor') ? undo(editor.view) : api.edit('undo')),
  redo: () => (active && document.activeElement?.closest('.cm-editor') ? redo(editor.view) : api.edit('redo')),
  fullscreen: () => api.toggleFullScreen(),
  devtools: () => api.toggleDevTools(),
  quit: () => api.quit(),
} satisfies Record<string, () => unknown>;

type Command = keyof typeof commands;
const run = (c: Command) => () => void commands[c]();

function viewChromeItems(): MenuItem[] {
  return [
    { type: 'separator' },
    { label: '侧边栏', shortcut: 'Ctrl+\\', checked: !sidebarHidden(), action: run('toggle-sidebar') },
    { label: '下一个标签页', shortcut: 'Ctrl+Tab', disabled: docs.length < 2, action: run('next-tab') },
    { label: '上一个标签页', shortcut: 'Ctrl+Shift+Tab', disabled: docs.length < 2, action: run('prev-tab') },
    { type: 'separator' },
    { label: '放大', shortcut: 'Ctrl+=', action: run('zoom-in') },
    { label: '缩小', shortcut: 'Ctrl+-', action: run('zoom-out') },
    { label: '重置字号', shortcut: 'Ctrl+0', action: run('zoom-reset') },
    { type: 'separator' },
    { label: '全屏', shortcut: 'F11', action: run('fullscreen') },
    { label: '开发者工具', shortcut: 'Ctrl+Shift+I', action: run('devtools') },
  ];
}

createMenuBar($('menubar'), [
  {
    label: '文件',
    items: () => [
      { label: '新建文件', shortcut: 'Ctrl+N', action: run('new') },
      { label: '打开文件…', shortcut: 'Ctrl+O', action: run('open-file') },
      { label: '添加文件夹到工作区…', shortcut: 'Ctrl+Shift+O', action: run('open-folder') },
      { type: 'separator' },
      { label: '保存', shortcut: 'Ctrl+S', disabled: !active, action: run('save') },
      { label: '另存为…', shortcut: 'Ctrl+Shift+S', disabled: !active, action: run('save-as') },
      { label: '全部保存', disabled: !docs.some((d) => d.dirty), action: run('save-all') },
      { type: 'separator' },
      { label: '关闭文件', shortcut: 'Ctrl+W', disabled: !active, action: run('close-tab') },
      { label: '关闭所有文件', disabled: docs.length === 0, action: run('close-all-tabs') },
      { label: '关闭工作区文件夹', disabled: tree.rootPaths.length === 0, action: run('close-folders') },
      { type: 'separator' },
      { label: '退出', action: run('quit') },
    ],
  },
  {
    label: '编辑',
    items: () => [
      { label: '撤销', shortcut: 'Ctrl+Z', action: run('undo') },
      { label: '重做', shortcut: 'Ctrl+Y', action: run('redo') },
      { type: 'separator' },
      { label: '剪切', shortcut: 'Ctrl+X', action: () => api.edit('cut') },
      { label: '复制', shortcut: 'Ctrl+C', action: () => api.edit('copy') },
      { label: '粘贴', shortcut: 'Ctrl+V', action: () => api.edit('paste') },
      { label: '全选', shortcut: 'Ctrl+A', action: () => api.edit('selectAll') },
      { type: 'separator' },
      { label: '查找', shortcut: 'Ctrl+F', disabled: !active, action: run('find') },
      { label: '替换', shortcut: 'Ctrl+H', disabled: !active || (active.kind !== 'json' && ui.mode === 'preview'), action: run('replace') },
    ],
  },
  {
    label: '视图',
    items: () =>
      active?.kind === 'json'
        ? [
            { label: '格式化', action: run('json-format') },
            { label: '压缩', action: run('json-compress') },
            { label: '压缩复制', action: run('json-compress-copy') },
            { label: '复制', action: run('json-copy') },
            { label: '树形展示', checked: active.treeOpen, action: run('json-tree') },
            ...viewChromeItems(),
          ]
        : [
            { label: '纯编辑', shortcut: 'Ctrl+1', checked: ui.mode === 'edit', action: run('mode-edit') },
            { label: '双栏预览', shortcut: 'Ctrl+2', checked: ui.mode === 'split', action: run('mode-split') },
            { label: '纯预览', shortcut: 'Ctrl+3', checked: ui.mode === 'preview', action: run('mode-preview') },
            { label: '切换编辑 / 预览', shortcut: 'Ctrl+E', action: run('mode-toggle') },
            ...viewChromeItems(),
          ],
  },
  {
    label: '帮助',
    items: () => [
      { label: 'Markdown 语法参考', action: () => api.openExternal('https://www.markdownguide.org/basic-syntax/') },
      { type: 'separator' },
      { label: '关于 Markdown View', action: () => api.about() },
    ],
  },
]);

// Keyboard shortcuts (there is no native menu, so the renderer owns them).
const SHORTCUTS: Record<string, Command> = {
  'Ctrl+N': 'new',
  'Ctrl+O': 'open-file',
  'Ctrl+Shift+O': 'open-folder',
  'Ctrl+S': 'save',
  'Ctrl+Shift+S': 'save-as',
  'Ctrl+W': 'close-tab',
  'Ctrl+F4': 'close-tab',
  'Ctrl+Tab': 'next-tab',
  'Ctrl+PageDown': 'next-tab',
  'Ctrl+Shift+Tab': 'prev-tab',
  'Ctrl+PageUp': 'prev-tab',
  'Ctrl+1': 'mode-edit',
  'Ctrl+2': 'mode-split',
  'Ctrl+3': 'mode-preview',
  'Ctrl+E': 'mode-toggle',
  'Ctrl+\\': 'toggle-sidebar',
  'Ctrl+=': 'zoom-in',
  'Ctrl++': 'zoom-in',
  'Ctrl+Shift++': 'zoom-in',
  'Ctrl+-': 'zoom-out',
  'Ctrl+0': 'zoom-reset',
  F11: 'fullscreen',
  'Ctrl+Shift+I': 'devtools',
};

function shortcutOf(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  parts.push(k === '_' ? '-' : k);
  return parts.join('+');
}

window.addEventListener('keydown', (e) => {
  if (e.defaultPrevented) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  const inEditor = (e.target as HTMLElement).closest?.('.cm-editor');
  if (mod && !e.shiftKey && !e.altKey && (key === 'f' || key === 'h')) {
    // Inside the editor CodeMirror's own keymap opens its search panel.
    if (inEditor && (active?.kind === 'json' || ui.mode !== 'preview')) return;
    e.preventDefault();
    find(key === 'h');
    return;
  }
  if (e.key === 'F3' && previewSearch.isOpen && !inEditor) {
    e.preventDefault();
    previewSearch.step(e.shiftKey ? -1 : 1);
    return;
  }
  const cmd = SHORTCUTS[shortcutOf(e)];
  if (cmd) {
    e.preventDefault();
    closeMenu();
    void commands[cmd]();
  }
});

// Toolbar & empty-state buttons
$('btn-new').addEventListener('click', run('new'));
$('btn-open-file').addEventListener('click', run('open-file'));
$('btn-open-file-empty').addEventListener('click', run('open-file'));
$('btn-open-folder').addEventListener('click', run('open-folder'));
$('btn-open-folder-empty').addEventListener('click', run('open-folder'));
$('btn-add-folder').addEventListener('click', run('open-folder'));
$('btn-save').addEventListener('click', run('save'));
$('btn-toggle-sidebar').addEventListener('click', run('toggle-sidebar'));
$('btn-hide-sidebar').addEventListener('click', () => setSidebarCollapsed(true));
$('btn-refresh').addEventListener('click', () => void tree.refresh());
$('btn-collapse-all').addEventListener('click', () => tree.collapseAll());
$('btn-close-workspace').addEventListener('click', run('close-folders'));
$('btn-json-format').addEventListener('click', run('json-format'));
$('btn-json-compress').addEventListener('click', run('json-compress'));
$('btn-json-compress-copy').addEventListener('click', run('json-compress-copy'));
$('btn-json-copy').addEventListener('click', run('json-copy'));
$('btn-json-tree').addEventListener('click', run('json-tree'));
$('btn-json-expand').addEventListener('click', () => {
  if (jsonTree.expandAll() === 'capped') flash('节点较多，已展开一部分');
});
$('btn-json-collapse').addEventListener('click', () => jsonTree.collapseAll());
document.querySelectorAll<HTMLButtonElement>('#empty-state [data-cmd]').forEach((b) => {
  b.addEventListener('click', run(b.dataset.cmd as Command));
});

api.on('open-path', (p) => void openFile(p));
api.on('app:save-and-close', async () => {
  if (await saveAll()) api.closeNow();
});
api.on('app:fullscreen', (on) => appEl.classList.toggle('fullscreen', on));

// Persist editor state (expanded folders) on exit.
window.addEventListener('beforeunload', () => settings.set('expanded', tree.getExpanded()));

// ---------- External changes ----------

api.on('fs:changed', async (paths) => {
  await tree.refresh();
  settings.set('expanded', tree.getExpanded());
  for (const doc of docs) {
    if (!doc.path || doc.dirty || !paths.some((p) => samePath(p, doc.path))) continue;
    if (!(await api.exists(doc.path))) continue;
    const content = await api.readFile(doc.path);
    if (content === doc.saved) continue;
    doc.saved = content;
    if (doc === active) {
      // Reload in place while preserving scroll positions.
      const top = editor.view.scrollDOM.scrollTop;
      const ptop = previewPane.scrollTop;
      doc.state = editor.newState(content, doc.kind);
      editor.setState(doc.state);
      if (doc.kind === 'json') {
        if (doc.treeOpen) scheduleJsonTree(0);
      } else {
        ui.previewStale = true;
        if (ui.mode !== 'edit') renderPreview();
      }
      editor.view.scrollDOM.scrollTop = top;
      previewPane.scrollTop = ptop;
      updateCount();
    } else {
      doc.state = editor.newState(content, doc.kind);
    }
  }
});

// ---------- Preview links ----------

previewEl.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest('a');
  if (!a) return;
  const href = a.getAttribute('href') || '';
  e.preventDefault();
  if (!href) return;
  if (href.startsWith('#')) {
    document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (/^(https?:|mailto:)/i.test(href)) {
    api.openExternal(href);
    return;
  }
  if (active?.path) {
    const clean = decodeURI(href.split('#')[0]);
    if (OPEN_RE.test(clean)) void openFile(resolvePath(dirname(active.path), clean));
  }
});

// ---------- Drag & drop ----------

const overlay = $('drop-overlay');
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  overlay.classList.add('show');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) overlay.classList.remove('show');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  overlay.classList.remove('show');
  for (const file of Array.from(e.dataTransfer?.files ?? [])) {
    const p = api.getPathForFile(file);
    if (!p) continue;
    if (await api.isDir(p)) await addFolder(p);
    else if (OPEN_RE.test(p)) await openFile(p);
  }
});

// ---------- Startup ----------

const WELCOME = `# 欢迎使用 Markdown View

这是一个轻量、专注的 **Markdown 桌面编辑器**，支持 **纯编辑 / 双栏预览 / 纯预览** 三种模式自由切换。

## 快捷操作

- **切换模式**：点击右上角按钮，或使用 \`Ctrl+1\`（纯编辑）、\`Ctrl+2\`（双栏）、\`Ctrl+3\`（纯预览），\`Ctrl+E\` 在编辑与预览间切换
- **文件管理**：\`Ctrl+O\` 打开文件、\`Ctrl+Shift+O\` 添加文件夹、\`Ctrl+N\` 新建、\`Ctrl+S\` 保存、\`Ctrl+W\` 关闭当前标签
- **侧边栏**：按 \`Ctrl+\\\` 显示或隐藏工作区，可同时打开多个文件夹，每个都能单独关闭
- **查找**：\`Ctrl+F\` 查找（编辑区与预览区均支持），\`Ctrl+H\` 替换
- **字体**：点击右上角的「Aa」按钮选择字体、字重与字号

## 渲染示例

> 专注写作与阅读，所写即所见。

### 任务清单

- [x] 支持 Markdown 实时编辑与渲染
- [x] 支持纯编辑 / 双栏 / 纯预览三种视图
- [x] 支持多标签页与多文件夹工作区

### 代码块

\`\`\`js
function greet(name) {
  return \`Hello, \${name}!\`;
}
\`\`\`

| 快捷键 | 功能 |
| ------ | ---- |
| Ctrl+B | 粗体 |
| Ctrl+I | 斜体 |
| Ctrl+K | 插入链接 |
`;

async function start() {
  setMode(ui.mode);
  appEl.classList.add('no-doc');

  // Workspace folders (migrating the single-folder setting of older versions).
  const legacy = settings.get<string | null>('lastFolder', null);
  const savedRoots = settings.get<string[]>('roots', legacy ? [legacy] : []);
  const roots: string[] = [];
  for (const r of savedRoots) if (await api.exists(r)) roots.push(r);
  await tree.setRoots(roots, settings.get<string[]>('expanded', []));
  afterRootsChanged();

  // Re-open the tabs from last session.
  const openFiles = settings.get<string[]>('openFiles', settings.get<string | null>('lastFile', null) ? [settings.get<string>('lastFile', '')] : []);
  const activeFile = settings.get<string | null>('activeFile', settings.get<string | null>('lastFile', null));
  let toActivate: Doc | null = null;
  for (const p of openFiles) {
    if (!(await api.exists(p))) continue;
    try {
      const d = createDoc(p, await api.readFile(p));
      if (samePath(p, activeFile)) toActivate = d;
    } catch {
      /* unreadable: skip */
    }
  }
  const pending = await api.takePendingFile();
  if (pending) await openFile(pending);
  else if (docs.length) activate(toActivate ?? docs[0]);
  else if (!settings.get('welcomed', false)) {
    settings.set('welcomed', true);
    activate(createDoc(null, WELCOME, '欢迎.md'));
  } else {
    refreshChrome();
  }
}

void start();
