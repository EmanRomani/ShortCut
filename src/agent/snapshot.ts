// In-page snapshot: tags interactive elements with data-sc-ref and lists them.
// Kept as a string so the bundler can't inject helpers (e.g. __name) that don't
// exist inside the page.

export interface SnapshotElement {
  ref: number;
  role: string;
  name: string;
  value?: string;
  placeholder?: string;
  href?: string;
  checked?: boolean;
  disabled?: boolean;
}

export interface Snapshot {
  url: string;
  title: string;
  elements: SnapshotElement[];
  /** Visible page text, trimmed. The agent reads answers (codes, statuses) from it. */
  text: string;
}

export const MAX_ELEMENTS = 60;
export const MAX_TEXT_CHARS = 2000;

export const SNAPSHOT_SCRIPT = `(() => {
  const MAX = ${MAX_ELEMENTS};
  document.querySelectorAll('[data-sc-ref]').forEach((e) => e.removeAttribute('data-sc-ref'));
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[role=option],[contenteditable=""],[contenteditable=true],[onclick]';
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  const visible = (el) => {
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const labelOf = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria;
    const by = el.getAttribute('aria-labelledby');
    if (by) { const l = document.getElementById(by); if (l) return l.innerText; }
    if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) return l.innerText; }
    const wrap = el.closest('label');
    if (wrap && wrap !== el) return wrap.innerText;
    if (el.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(el.type)) return el.value;
    return el.innerText || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || '';
  };
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r;
    if (el.tagName === 'A') return 'link';
    if (el.tagName === 'BUTTON' || el.tagName === 'SUMMARY') return 'button';
    if (el.tagName === 'SELECT') return 'combobox';
    if (el.tagName === 'TEXTAREA') return 'textbox';
    if (el.tagName === 'INPUT') {
      const t = el.type;
      if (t === 'checkbox' || t === 'radio') return t;
      if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
      return 'textbox';
    }
    return 'clickable';
  };
  const out = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (n >= MAX) break;
    if (!visible(el)) continue;
    n += 1;
    el.setAttribute('data-sc-ref', String(n));
    const item = { ref: n, role: roleOf(el), name: clean(labelOf(el)) };
    const isField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
    if (isField && el.type !== 'password' && item.role === 'textbox' && el.value) item.value = clean(el.value);
    if (el.getAttribute('placeholder')) item.placeholder = clean(el.getAttribute('placeholder'));
    if (el.tagName === 'A') { try { const u = new URL(el.href); item.href = u.origin === location.origin ? u.pathname + u.search : u.href; } catch (e) {} }
    if (el.type === 'checkbox' || el.type === 'radio') item.checked = !!el.checked;
    if (el.disabled) item.disabled = true;
    out.push(item);
  }
  const text = (document.body ? document.body.innerText : '').replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').trim().slice(0, ${MAX_TEXT_CHARS});
  return { url: location.href, title: document.title, elements: out, text };
})()`;

/** Focus an element by ref and clear its value, so typing replaces it. */
export function clearFieldScript(ref: number): string {
  return `(() => {
    const e = document.querySelector('[data-sc-ref="${ref}"]');
    if (!e) return false;
    e.focus();
    if ('value' in e) { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); }
    return true;
  })()`;
}

/** One line per element: [3] button "RSVP" */
export function formatElement(e: SnapshotElement): string {
  let line = `[${e.ref}] ${e.role} ${JSON.stringify(e.name)}`;
  if (e.value) line += ` value=${JSON.stringify(e.value)}`;
  if (e.placeholder) line += ` placeholder=${JSON.stringify(e.placeholder)}`;
  if (e.href) line += ` -> ${e.href}`;
  if (e.checked !== undefined) line += e.checked ? " (checked)" : " (unchecked)";
  if (e.disabled) line += " (disabled)";
  return line;
}

/** Short human label for the step list, e.g. 'button "RSVP"'. */
export function elementLabel(e: SnapshotElement): string {
  return `${e.role} ${JSON.stringify(e.name)}`;
}
