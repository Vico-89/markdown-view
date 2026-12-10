import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import hljs from 'highlight.js/lib/common';
import DOMPurify from 'dompurify';
import { dirname, isAbsolute, resolvePath, toLocalFileUrl } from './paths';

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: false,
  breaks: false,
});
md.use(taskLists, { enabled: false, label: true });

// markdown-it rejects file: URLs by default; allow them for local images,
// but keep blocking script-capable schemes.
md.validateLink = (url: string) => {
  const u = url.trim().toLowerCase();
  if (/^(javascript|vbscript):/.test(u)) return false;
  if (u.startsWith('data:')) return /^data:image\/(gif|png|jpeg|webp|svg\+xml);/.test(u);
  return true;
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function highlight(code: string, lang: string): string {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      /* fall through */
    }
  }
  return escapeHtml(code);
}

// Code blocks: wrap in <pre data-line> so scroll sync can find them.
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const info = token.info ? token.info.trim() : '';
  const lang = info.split(/\s+/)[0] || '';
  const line = token.map ? ` data-line="${token.map[0]}"` : '';
  const cls = lang ? ` class="hljs language-${escapeHtml(lang)}"` : ' class="hljs"';
  return `<pre${line}><code${cls}>${highlight(token.content, lang)}</code></pre>\n`;
};

// Attach source line numbers to block tokens, add heading anchors,
// and note whether the document contains raw HTML (which needs sanitizing).
md.core.ruler.push('source_lines', (state) => {
  const slugCounts = new Map<string, number>();
  const tokens = state.tokens;
  let hasHtml = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'html_block') hasHtml = true;
    else if (t.type === 'inline' && t.children?.some((c) => c.type === 'html_inline')) hasHtml = true;
    if (t.map && t.nesting === 1) t.attrSet('data-line', String(t.map[0]));
    if (t.type === 'heading_open') {
      const inline = tokens[i + 1];
      const text = inline && inline.type === 'inline' ? inline.content : '';
      let slug = text
        .trim()
        .toLowerCase()
        .replace(/[\s]+/g, '-')
        .replace(/[^\p{L}\p{N}\-_]/gu, '');
      const n = slugCounts.get(slug) ?? 0;
      slugCounts.set(slug, n + 1);
      if (n > 0) slug += '-' + n;
      t.attrSet('id', slug);
    }
  }
  state.env.hasHtml = hasHtml;
});

let currentBaseDir: string | null = null;

// Resolve relative image paths against the open document's folder.
const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const src = String(token.attrGet('src') ?? '');
  token.attrSet('src', resolveAsset(src));
  return defaultImage(tokens, idx, options, env, self);
};

function resolveAsset(src: string): string {
  if (!src || /^(https?:|data:|blob:|local-file:)/i.test(src)) return src;
  let p = src;
  if (/^file:\/\//i.test(p)) {
    p = p.replace(/^file:\/\/\/?/i, '');
  }
  try {
    p = decodeURI(p);
  } catch {
    /* keep raw */
  }
  p = p.split(/[?#]/)[0];
  if (isAbsolute(p)) return toLocalFileUrl(p);
  if (!currentBaseDir) return src;
  return toLocalFileUrl(resolvePath(currentBaseDir, p));
}

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  // Raw HTML <img> tags also need local path resolution.
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src');
    if (src) node.setAttribute('src', resolveAsset(src));
  }
});

const PURIFY_CONFIG = {
  ADD_ATTR: ['data-line', 'target'],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|local-file|data|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
};

export function renderMarkdown(source: string, filePath: string | null): string {
  currentBaseDir = filePath ? dirname(filePath) : null;
  const env: { hasHtml?: boolean } = {};
  const html = md.render(source, env);
  // Without raw HTML, markdown-it output is already escaped and link-validated.
  return env.hasHtml ? (DOMPurify.sanitize(html, PURIFY_CONFIG) as unknown as string) : html;
}

// ---------- Incremental DOM patching ----------

const keyOf = new WeakMap<Node, string>();
const LINE_ATTR_RE = / data-line="\d+"/g;

function nodeKey(node: Node): string {
  let k = keyOf.get(node);
  if (k === undefined) {
    k = node instanceof Element ? node.outerHTML.replace(LINE_ATTR_RE, '') : (node.textContent ?? '');
    keyOf.set(node, k);
  }
  return k;
}

function copyLineNumbers(from: Node, to: Node) {
  if (!(from instanceof Element) || !(to instanceof Element)) return;
  const a = [from, ...from.querySelectorAll('[data-line]')];
  const b = [to, ...to.querySelectorAll('[data-line]')];
  for (let i = 0; i < a.length && i < b.length; i++) {
    const v = a[i].getAttribute('data-line');
    if (v !== null && b[i].getAttribute('data-line') !== v) b[i].setAttribute('data-line', v);
  }
}

/**
 * Replace the preview content with `html`, touching only the top-level
 * blocks that actually changed. Unchanged blocks (and their images) stay
 * in place, which avoids flicker and keeps layout work small.
 */
export function patchPreview(container: HTMLElement, html: string): void {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const next = [...tpl.content.childNodes];
  const prev = [...container.childNodes];

  if (prev.length === 0) {
    container.replaceChildren(...next);
    return;
  }

  let start = 0;
  while (start < prev.length && start < next.length && nodeKey(prev[start]) === nodeKey(next[start])) {
    copyLineNumbers(next[start], prev[start]);
    start++;
  }
  let endPrev = prev.length - 1;
  let endNext = next.length - 1;
  while (endPrev >= start && endNext >= start && nodeKey(prev[endPrev]) === nodeKey(next[endNext])) {
    copyLineNumbers(next[endNext], prev[endPrev]);
    endPrev--;
    endNext--;
  }

  const anchor = prev[endPrev + 1] ?? null;
  for (let i = start; i <= endPrev; i++) container.removeChild(prev[i]);
  const frag = document.createDocumentFragment();
  for (let i = start; i <= endNext; i++) frag.appendChild(next[i]);
  container.insertBefore(frag, anchor);
}
