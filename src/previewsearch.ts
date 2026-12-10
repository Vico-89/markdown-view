import { FindWidget, type FindOptions } from './findwidget';

const MAX_MATCHES = 10000;
const HL_ALL = 'mv-find';
const HL_CURRENT = 'mv-find-current';

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildRegExp(o: FindOptions): RegExp | null {
  if (!o.search) return null;
  let src = o.regexp ? o.search : escapeRegExp(o.search);
  if (o.wholeWord) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  try {
    return new RegExp(src, 'gu' + (o.caseSensitive ? '' : 'i'));
  } catch {
    return null;
  }
}

/**
 * Find-in-page for the rendered preview. Matches are painted with the CSS
 * Custom Highlight API, so the preview DOM itself is never modified.
 */
export class PreviewSearch {
  private widget: FindWidget;
  private ranges: Range[] = [];
  private index = -1;
  private refreshTimer = 0;
  isOpen = false;

  constructor(
    host: HTMLElement,
    private scroller: HTMLElement,
    private content: HTMLElement,
  ) {
    this.widget = new FindWidget(
      {
        onChange: () => this.run(true),
        onNext: () => this.step(1),
        onPrev: () => this.step(-1),
        onClose: () => this.close(),
      },
      false,
    );
    this.widget.dom.hidden = true;
    host.appendChild(this.widget.dom);
  }

  open() {
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed && this.content.contains(sel.anchorNode) ? sel.toString().trim() : '';
    if (text && !text.includes('\n')) this.widget.setOptions({ search: text });
    this.isOpen = true;
    this.widget.dom.hidden = false;
    this.widget.focus();
    this.run(true);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.widget.dom.hidden = true;
    this.clear();
    this.scroller.focus({ preventScroll: true });
  }

  /** Re-run the search after the preview content changed. */
  refresh() {
    if (!this.isOpen) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => this.run(false), 120);
  }

  step(dir: 1 | -1) {
    if (this.ranges.length === 0) return;
    this.index = (this.index + dir + this.ranges.length) % this.ranges.length;
    this.paintCurrent();
    this.reveal();
  }

  private clear() {
    CSS.highlights.delete(HL_ALL);
    CSS.highlights.delete(HL_CURRENT);
    this.ranges = [];
    this.index = -1;
  }

  private run(jump: boolean) {
    const opts = this.widget.options;
    const re = buildRegExp(opts);
    const prevRange = this.ranges[this.index];
    const prevTop = prevRange ? prevRange.getBoundingClientRect().top : null;
    this.clear();
    if (!opts.search) return this.widget.setCount(0, 0);
    if (!re) return this.widget.setCount(0, 0, true);

    // Flatten visible text nodes so matches can span inline elements.
    const nodes: Text[] = [];
    const starts: number[] = [];
    let text = '';
    const walker = document.createTreeWalker(this.content, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text;
      if (!t.data) continue;
      nodes.push(t);
      starts.push(text.length);
      text += t.data;
    }

    const locate = (offset: number, isEnd: boolean): [Text, number] => {
      let lo = 0;
      let hi = nodes.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] < offset || (!isEnd && starts[mid] === offset)) lo = mid;
        else hi = mid - 1;
      }
      return [nodes[lo], offset - starts[lo]];
    };

    for (const m of text.matchAll(re)) {
      if (m[0].length === 0) continue;
      const [sn, so] = locate(m.index!, false);
      const [en, eo] = locate(m.index! + m[0].length, true);
      const r = document.createRange();
      r.setStart(sn, so);
      r.setEnd(en, eo);
      this.ranges.push(r);
      if (this.ranges.length >= MAX_MATCHES) break;
    }

    if (this.ranges.length === 0) return this.widget.setCount(0, 0);
    CSS.highlights.set(HL_ALL, new Highlight(...this.ranges));

    // Pick the match nearest to the previous one (or the top of the viewport).
    const anchor = prevTop ?? this.scroller.getBoundingClientRect().top;
    this.index = 0;
    for (let i = 0; i < this.ranges.length; i++) {
      if (this.ranges[i].getBoundingClientRect().top >= anchor - 2) {
        this.index = i;
        break;
      }
    }
    this.paintCurrent();
    if (jump) this.reveal();
  }

  private paintCurrent() {
    const r = this.ranges[this.index];
    if (r) CSS.highlights.set(HL_CURRENT, new Highlight(r));
    this.widget.setCount(this.index + 1, this.ranges.length);
  }

  private reveal() {
    const r = this.ranges[this.index];
    if (!r) return;
    const rect = r.getBoundingClientRect();
    const view = this.scroller.getBoundingClientRect();
    if (rect.top < view.top + 48 || rect.bottom > view.bottom - 24) {
      this.scroller.scrollTop += rect.top - view.top - view.height / 3;
    }
  }
}
