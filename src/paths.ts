// Minimal path helpers for the renderer (no Node access in the sandbox).

export const SEP = navigator.userAgent.includes('Windows') ? '\\' : '/';

export function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i <= 0 ? p : p.slice(0, i);
}

export function isAbsolute(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\');
}

export function resolvePath(baseDir: string, rel: string): string {
  if (isAbsolute(rel)) return normalize(rel);
  return normalize(baseDir + SEP + rel);
}

export function normalize(p: string): string {
  const unc = p.startsWith('\\\\');
  const parts = p.split(/[\\/]+/);
  const out: string[] = [];
  for (const part of parts) {
    if (part === '.' || (part === '' && out.length > 0)) continue;
    if (part === '..') {
      if (out.length > 1) out.pop();
      continue;
    }
    out.push(part);
  }
  const joined = out.join(SEP);
  return unc ? '\\\\' + joined.replace(/^[\\/]+/, '') : joined;
}

export function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const na = normalize(a);
  const nb = normalize(b);
  return SEP === '\\' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function isInside(child: string, parent: string): boolean {
  const c = normalize(child);
  const p = normalize(parent);
  const cc = SEP === '\\' ? c.toLowerCase() : c;
  const pp = SEP === '\\' ? p.toLowerCase() : p;
  return cc === pp || cc.startsWith(pp.endsWith(SEP) ? pp : pp + SEP);
}

export function toLocalFileUrl(absPath: string): string {
  return 'local-file://local/' + encodeURIComponent(absPath);
}
