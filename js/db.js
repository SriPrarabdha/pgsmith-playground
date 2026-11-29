// The one database every page shares: PGlite (PostgreSQL 19 compiled to WebAssembly) with the pgsmith 0.1.0
// release installed, two Flagsmith environments loaded and 10,000 made-up users. It boots once per visit; the pages
// are views of the same app, so a table made in the SQL console is still there on the Flags page.
import { PGlite } from 'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.1/dist/index.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const ms = (t) => (t < 1 ? `${t.toFixed(2)} ms` : t < 1000 ? `${t < 10 ? t.toFixed(1) : Math.round(t)} ms` : `${(t / 1000).toFixed(2)} s`);
export const show = (v) => (v === null || v === undefined ? 'null' : typeof v === 'string' ? v : JSON.stringify(v));
export const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
export const nf = new Intl.NumberFormat('en');
export const tick = () => new Promise((r) => requestAnimationFrame(() => r()));
export function setChip(el, state, label) { if (!el) return; el.dataset.state = state; el.textContent = label; }
export async function text(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url} answered HTTP ${r.status}`);
  return r.text();
}

// Light SQL highlighting for display only (keywords and string literals).
const KW = /\b(select|from|where|and|or|not|in|as|on|join|left|group by|order by|limit|create|table|policy|using|for|to|insert|into|values|update|set|delete|with|explain|analyze|case|when|then|else|end|is|null|true|false|returning|alter|enable|row level security|role|grant|drop|if|exists|begin|commit|rollback|distinct|count|filter|union|all|desc|asc|over|partition by|do|language|returns|function|replace|or replace)\b/gi;
export function hl(sql) {
  return String(sql).split(/('(?:[^']|'')*')/).map((part, i) => (i % 2
    ? `<span class="s">${esc(part)}</span>`
    : esc(part).replace(/(--[^\n]*)/g, '<span class="c">$1</span>').replace(KW, (m) => `<span class="k">${m}</span>`))).join('');
}

// ---- boot ------------------------------------------------------------------------------------------------------------
export const BOOT_STEPS = [
  { id: 'pg', label: 'PostgreSQL 19 started (PGlite, WebAssembly)' },
  { id: 'ext', label: 'pgsmith 0.1.0 installed from the release file' },
  { id: 'env', label: 'Two Flagsmith environments loaded' },
  { id: 'users', label: '10,000 made-up users in app.users' },
];
export const boot = { state: 'busy', steps: {}, error: null, sha256: null, bytes: 0, version: null, total: 0 };
const listeners = new Set();
export function onBoot(fn) { listeners.add(fn); fn(boot); return () => listeners.delete(fn); }
const emit = () => listeners.forEach((fn) => { try { fn(boot); } catch (e) { console.error(e); } });

export let db;
async function step(id, fn) {
  boot.steps[id] = { state: 'busy' };
  emit();
  const t = performance.now();
  const out = await fn();
  boot.steps[id] = { state: 'done', ms: performance.now() - t };
  emit();
  return out;
}
async function sha256(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export const dataUrl = (f) => new URL(`../data/${f}`, import.meta.url).href;
async function start() {
  const t0 = performance.now();
  const ext = text(dataUrl('pgsmith--0.1.0.sql'));
  const docs = Promise.all(['production', 'staging'].map((e) => text(dataUrl(`${e}.json`))));
  const users = text(dataUrl('demo-users.sql'));
  db = await step('pg', () => PGlite.create());
  const raw = await ext;
  boot.sha256 = await sha256(raw);
  boot.bytes = raw.length;
  // The release's plain extension script, run as a script: drop the psql guard and the dump registration, which only
  // mean something inside CREATE EXTENSION.
  const sql = raw.replace(/^\\echo .*$/m, '').replace(/^SELECT pg_catalog\.pg_extension_config_dump\(.*\);$/gm, '');
  await step('ext', () => db.exec(`BEGIN;${sql};COMMIT;`));
  await step('env', async () => {
    for (const d of await docs) await db.query("select * from flagsmith.load_document($1::json, 'playground')", [d]);
  });
  await step('users', async () => db.exec(await users));
  boot.version = (await db.query('select version() as v')).rows[0].v;
  boot.total = performance.now() - t0;
  boot.state = 'ready';
  emit();
  return db;
}
export const ready = start().catch((e) => {
  boot.state = 'error';
  boot.error = e.message;
  emit();
  throw e;
});

// ---- links between pages ---------------------------------------------------------------------------------------------
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
export const encodeQ = b64;
export const decodeQ = (s) => { try { return unb64(s); } catch { return null; } };
// Open the SQL console with this query in the editor (run: also run it).
export function openInSql(sql, { run = false } = {}) {
  location.hash = `#/sql?q=${b64(sql)}${run ? '&run=1' : ''}`;
}
