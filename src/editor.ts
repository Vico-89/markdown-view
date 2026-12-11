import { EditorState, EditorSelection, type Extension } from '@codemirror/state';
import {
  EditorView,
  keymap,
  drawSelection,
  highlightActiveLine,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightSpecialChars,
  placeholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo, redo } from '@codemirror/commands';

export { undo, redo };
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching } from '@codemirror/language';
import {
  searchKeymap,
  highlightSelectionMatches,
  search,
  SearchQuery,
  setSearchQuery,
  getSearchQuery,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  closeSearchPanel,
  openSearchPanel,
  searchPanelOpen,
} from '@codemirror/search';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
import type { Panel, ViewUpdate } from '@codemirror/view';
import { FindWidget, type FindOptions } from './findwidget';

const zhPhrases = EditorState.phrases.of({
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  'by word': '全字匹配',
  regexp: '正则表达式',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'current match': '当前匹配',
  'replaced $ matches': '已替换 $ 处',
  'replaced match on line $': '已替换第 $ 行的匹配',
  'on line': '位于第',
  'Go to line': '跳转到行',
  go: '跳转',
  'Control character': '控制字符',
  'Selection deleted': '已删除选中内容',
});

const MAX_COUNT = 10000;

/** CodeMirror search panel rendered with our own (Chinese) find widget. */
function createSearchPanel(view: EditorView): Panel {
  let committed = getSearchQuery(view.state);
  let countTimer = 0;

  const toQuery = (o: FindOptions) =>
    new SearchQuery({
      search: o.search,
      replace: o.replace,
      caseSensitive: o.caseSensitive,
      wholeWord: o.wholeWord,
      regexp: o.regexp,
    });

  const commit = () => {
    const q = toQuery(widget.options);
    if (!q.eq(getSearchQuery(view.state))) {
      committed = q;
      view.dispatch({ effects: setSearchQuery.of(q) });
    }
  };

  const updateCount = () => {
    clearTimeout(countTimer);
    countTimer = window.setTimeout(() => {
      const q = getSearchQuery(view.state);
      if (!q.search) return widget.setCount(0, 0);
      if (!q.valid) return widget.setCount(0, 0, true);
      const sel = view.state.selection.main;
      let total = 0;
      let current = 0;
      const cursor = q.getCursor(view.state) as Iterator<{ from: number; to: number }>;
      for (let r = cursor.next(); !r.done && total < MAX_COUNT; r = cursor.next()) {
        total++;
        if (r.value.from === sel.from && r.value.to === sel.to) current = total;
      }
      widget.setCount(current, total);
    }, 60);
  };

  const widget = new FindWidget(
    {
      onChange: () => {
        commit();
        updateCount();
      },
      onNext: () => {
        commit();
        findNext(view);
      },
      onPrev: () => {
        commit();
        findPrevious(view);
      },
      onReplace: () => {
        commit();
        replaceNext(view);
      },
      onReplaceAll: () => {
        commit();
        replaceAll(view);
      },
      onClose: () => {
        closeSearchPanel(view);
        view.focus();
      },
    },
    true,
  );
  widget.setOptions(committed);

  return {
    dom: widget.dom,
    top: true,
    mount() {
      widget.focus();
      updateCount();
    },
    update(u: ViewUpdate) {
      for (const tr of u.transactions) {
        for (const e of tr.effects) {
          // Query set from outside (e.g. Ctrl+F with a selection) — reflect it.
          if (e.is(setSearchQuery) && !e.value.eq(committed)) {
            committed = e.value;
            widget.setOptions(e.value);
          }
        }
      }
      if (u.docChanged || u.selectionSet || u.transactions.some((tr) => tr.effects.length)) updateCount();
    },
  };
}

/** Open the editor search panel, optionally with the replace row expanded. */
export function openEditorSearch(view: EditorView, withReplace = false) {
  openSearchPanel(view);
  if (withReplace) {
    const dom = view.dom.querySelector<HTMLElement>('.find-widget');
    if (dom) {
      dom.classList.add('replace-open');
      dom.querySelectorAll<HTMLInputElement>('input')[1]?.focus();
    }
  }
}

export { searchPanelOpen };

const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, class: 'cm-h1' },
  { tag: t.heading2, class: 'cm-h2' },
  { tag: t.heading3, class: 'cm-h3' },
  { tag: [t.heading4, t.heading5, t.heading6], class: 'cm-h4' },
  { tag: t.strong, class: 'cm-strong' },
  { tag: t.emphasis, class: 'cm-em' },
  { tag: t.strikethrough, class: 'cm-strike' },
  { tag: [t.link, t.url], class: 'cm-link' },
  { tag: t.monospace, class: 'cm-code' },
  { tag: t.quote, class: 'cm-quote' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], class: 'cm-mark' },
  { tag: t.list, class: 'cm-listmark' },
  // Fenced code inner languages
  { tag: t.keyword, class: 'tok-keyword' },
  { tag: [t.string, t.special(t.string)], class: 'tok-string' },
  { tag: [t.number, t.bool, t.null, t.atom], class: 'tok-number' },
  { tag: t.comment, class: 'tok-comment' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], class: 'tok-fn' },
  { tag: [t.typeName, t.className], class: 'tok-type' },
  { tag: [t.propertyName, t.attributeName], class: 'tok-prop' },
  { tag: [t.tagName], class: 'tok-tag' },
]);

const jsonHighlight = HighlightStyle.define([
  { tag: t.propertyName, class: 'tok-prop' },
  { tag: [t.string, t.special(t.string)], class: 'tok-string' },
  { tag: t.number, class: 'tok-number' },
  { tag: [t.bool, t.null], class: 'tok-keyword' },
]);

/** Wrap the selection (or word at cursor) with a marker like ** or `. */
function wrapWith(marker: string) {
  return (view: EditorView): boolean => {
    const changes = view.state.changeByRange((range) => {
      const text = view.state.sliceDoc(range.from, range.to);
      const before = view.state.sliceDoc(range.from - marker.length, range.from);
      const after = view.state.sliceDoc(range.to, range.to + marker.length);
      if (before === marker && after === marker) {
        return {
          changes: [
            { from: range.from - marker.length, to: range.from, insert: '' },
            { from: range.to, to: range.to + marker.length, insert: '' },
          ],
          range: rangeOf(range.from - marker.length, range.to - marker.length),
        };
      }
      return {
        changes: { from: range.from, to: range.to, insert: marker + text + marker },
        range: rangeOf(range.from + marker.length, range.to + marker.length),
      };
    });
    view.dispatch(changes, { scrollIntoView: true, userEvent: 'input' });
    return true;
  };
}

function rangeOf(from: number, to: number) {
  return EditorSelection.range(from, to);
}

function insertLink(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to) || '链接文字';
  const insert = `[${text}](url)`;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + text.length + 3, head: from + text.length + 6 },
    scrollIntoView: true,
  });
  return true;
}

export type DocKind = 'markdown' | 'json';

export interface EditorHandle {
  view: EditorView;
  /** A fresh state (own undo history) for a newly opened document. */
  newState(text: string, kind?: DocKind): EditorState;
  /** Swap the visible document, e.g. when switching tabs. */
  setState(state: EditorState): void;
  getDoc(): string;
  focus(): void;
}

export function createEditor(
  parent: HTMLElement,
  onChange: (doc: string) => void,
  onCursor: (line: number, col: number) => void,
): EditorHandle {
  const shared: Extension[] = [
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true, createPanel: createSearchPanel }),
    zhPhrases,
    EditorView.lineWrapping,
    keymap.of([
      {
        key: 'Mod-h',
        run: (v) => {
          openEditorSearch(v, true);
          return true;
        },
      },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc.toString());
      if (u.selectionSet || u.docChanged) {
        const head = u.state.selection.main.head;
        const line = u.state.doc.lineAt(head);
        onCursor(line.number, head - line.from + 1);
      }
    }),
    EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
  ];

  const markdownExtras: Extension[] = [
    placeholder('开始写作…'),
    markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true }),
    syntaxHighlighting(mdHighlight),
    keymap.of([
      { key: 'Mod-b', run: wrapWith('**') },
      { key: 'Mod-i', run: wrapWith('*') },
      { key: 'Mod-`', run: wrapWith('`') },
      { key: 'Mod-k', run: insertLink },
    ]),
  ];

  const jsonExtras: Extension[] = [
    placeholder('输入 JSON…'),
    json(),
    syntaxHighlighting(jsonHighlight),
  ];

  const makeState = (doc: string, kind: DocKind = 'markdown') =>
    EditorState.create({
      doc,
      extensions: [...shared, ...(kind === 'json' ? jsonExtras : markdownExtras)],
    });

  const view = new EditorView({ parent, state: makeState('') });

  return {
    view,
    newState: makeState,
    setState(state: EditorState) {
      view.setState(state);
    },
    getDoc() {
      return view.state.doc.toString();
    },
    focus() {
      view.focus();
    },
  };
}
