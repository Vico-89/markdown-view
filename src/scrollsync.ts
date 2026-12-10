import type { EditorView } from '@codemirror/view';

interface Anchor {
  line: number; // 0-based source line
  top: number; // offset inside the preview scroll container
}

/**
 * Two-way scroll sync between the CodeMirror view and the preview pane,
 * using the data-line attributes emitted by the markdown renderer.
 */
export class ScrollSync {
  private anchors: Anchor[] = [];
  private lock: 'editor' | 'preview' | null = null;
  private unlockTimer = 0;
  enabled = true;

  constructor(
    private view: EditorView,
    private previewScroller: HTMLElement,
    private preview: HTMLElement,
  ) {
    view.scrollDOM.addEventListener('scroll', () => this.onEditorScroll(), { passive: true });
    previewScroller.addEventListener('scroll', () => this.onPreviewScroll(), { passive: true });
  }

  private stale = true;

  /** Mark the line -> offset map outdated; it is rebuilt on the next scroll. */
  invalidate(): void {
    this.stale = true;
  }

  private ensure(): void {
    if (this.stale) {
      this.stale = false;
      this.rebuild();
    }
  }

  private rebuild(): void {
    const scrollerTop = this.previewScroller.getBoundingClientRect().top - this.previewScroller.scrollTop;
    const list: Anchor[] = [{ line: 0, top: 0 }];
    for (const el of this.preview.querySelectorAll<HTMLElement>('[data-line]')) {
      const line = Number(el.dataset.line);
      if (!Number.isFinite(line)) continue;
      const top = el.getBoundingClientRect().top - scrollerTop;
      const prev = list[list.length - 1];
      // Keep the map monotonic in both line and offset.
      if (line > prev.line && top >= prev.top) list.push({ line, top });
      else if (line === prev.line) prev.top = Math.min(prev.top, top);
    }
    const doc = this.view.state.doc;
    list.push({ line: doc.lines, top: this.previewScroller.scrollHeight });
    this.anchors = list;
  }

  private hold(source: 'editor' | 'preview'): boolean {
    if (!this.enabled) return false;
    if (this.lock && this.lock !== source) return false;
    this.lock = source;
    clearTimeout(this.unlockTimer);
    this.unlockTimer = window.setTimeout(() => (this.lock = null), 80);
    return true;
  }

  private onEditorScroll(): void {
    if (!this.hold('editor')) return;
    this.ensure();
    if (this.anchors.length < 2) return;
    const scroller = this.view.scrollDOM;
    if (scroller.scrollTop <= 0) {
      this.previewScroller.scrollTop = 0;
      return;
    }
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) {
      this.previewScroller.scrollTop = this.previewScroller.scrollHeight;
      return;
    }
    // Fractional source line at the top of the editor viewport.
    const h = Math.max(0, scroller.scrollTop - this.view.documentPadding.top);
    const block = this.view.lineBlockAtHeight(h);
    const lineNo = this.view.state.doc.lineAt(block.from).number - 1;
    const frac = block.height > 0 ? (h - block.top) / block.height : 0;
    const line = lineNo + Math.max(0, Math.min(1, frac));

    const a = this.anchors;
    let i = 0;
    while (i < a.length - 2 && a[i + 1].line <= line) i++;
    const from = a[i];
    const to = a[i + 1];
    const ratio = to.line === from.line ? 0 : (line - from.line) / (to.line - from.line);
    this.previewScroller.scrollTop = from.top + (to.top - from.top) * ratio;
  }

  private onPreviewScroll(): void {
    if (!this.hold('preview')) return;
    this.ensure();
    if (this.anchors.length < 2) return;
    const top = this.previewScroller.scrollTop;
    const scroller = this.view.scrollDOM;
    if (top <= 0) {
      scroller.scrollTop = 0;
      return;
    }
    if (top + this.previewScroller.clientHeight >= this.previewScroller.scrollHeight - 1) {
      scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    const a = this.anchors;
    let i = 0;
    while (i < a.length - 2 && a[i + 1].top <= top) i++;
    const from = a[i];
    const to = a[i + 1];
    const ratio = to.top === from.top ? 0 : (top - from.top) / (to.top - from.top);
    const line = from.line + (to.line - from.line) * ratio;

    const doc = this.view.state.doc;
    const lineNo = Math.min(doc.lines, Math.floor(line) + 1);
    const block = this.view.lineBlockAt(doc.line(lineNo).from);
    const frac = line - Math.floor(line);
    scroller.scrollTop = block.top + this.view.documentPadding.top + block.height * frac;
  }
}
