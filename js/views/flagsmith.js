// The Flagsmith page: fetch a live environment document from Flagsmith's API (Flagsmith.com or self-hosted), load it
// into the PostgreSQL this page started, keep it in sync, and check pgsmith's answers against Flagsmith's own API.
// Keys stay in this module's memory: never stored, and sent only to the API URL typed in the form.
import { db, ready, $, esc, ms, show, lit, nf, hl, text, setChip, dataUrl } from '../db.js';

// A read-only server-side key for a throwaway Flagsmith.com project made for this playground (public on purpose).
const DEMO_KEY = '';
const DEMO_API = 'https://edge.api.flagsmith.com/api/v1/';
const POLL_MS = 5000;
const PARITY_USERS = 50;

const state = { api: null, key: null, doc: null, body: null, hash: null, snapshot: null, timer: null, checks: 0, busy: false };

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
const clock = () => new Date().toLocaleTimeString('en-GB');
async function sha256(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const normApi = (u) => { const s = u.trim(); return s.endsWith('/') ? s : `${s}/`; };
const announce = () => window.dispatchEvent(new CustomEvent('pgsmith:environments'));

const TEMPLATE = `
<div class="wrap app-page">
  <header class="app-head">
    <p class="t-label">Your Flagsmith</p>
    <h1>Connect a real Flagsmith</h1>
    <p class="t-lead">This page calls Flagsmith’s API from your browser, loads the environment document into the PostgreSQL
    this page started, and checks pgsmith’s answers against the ones Flagsmith’s API gives for the same users.</p>
  </header>

  <div class="pgw fs-panel" data-ui data-visual>
    <div class="pgw__bar"><span class="pgw__dots"><i></i><i></i><i></i></span><b>GET environment-document</b><span class="hide-sm">Flagsmith API</span><span class="pgw__sp"></span><span class="chip" data-fs-state>Not connected</span></div>
    <div class="pgw__body">
      <form class="pgw__side" data-fs-form autocomplete="off">
        <div class="fld"><label for="fs-api">API URL</label><input id="fs-api" name="api" value="${DEMO_API}" spellcheck="false" inputmode="url"></div>
        <p class="note">Self-hosted works too, for example <code>http://localhost:8000/api/v1/</code>.</p>
        <div class="fld"><label for="fs-key">Server-side key</label><input id="fs-key" name="key" type="password" autocomplete="off" spellcheck="false" placeholder="ser.…"></div>
        <p class="note">Environment settings → Keys in Flagsmith. The key stays in this page’s memory and is sent only to the API URL above.</p>
        <button class="ctl" type="submit" data-fs-load>Load the environment</button>
        <button class="ctl" type="button" data-fs-demo hidden>Use the public demo project</button>
      </form>
      <div class="pgw__main">
        <code class="cmd" data-fs-req>No request yet.</code>
        <p class="note fs-err" data-fs-err role="status"></p>
        <div class="fs-out" data-fs-out hidden>
          <p class="pane-label">The environment’s flags, from Postgres</p>
          <pre class="sql" data-fs-flags-sql></pre>
          <table class="res" data-fs-flags><thead><tr><th>feature</th><th>enabled</th><th>value</th></tr></thead><tbody></tbody></table>
          <p class="pane-label">The doctor’s checks of this environment</p>
          <pre class="sql" data-fs-doc-sql></pre>
          <table class="res fs-doctor" data-fs-doctor><thead><tr><th>topic</th><th>status</th><th>detail</th></tr></thead><tbody></tbody></table>
        </div>
      </div>
    </div>
  </div>

  <div class="fs-pair">
    <div class="pgw fs-panel" data-ui>
      <div class="pgw__bar"><b>sync</b><span class="hide-sm">every 5 seconds</span><span class="pgw__sp"></span><span class="chip" data-sync-state>Off</span></div>
      <div class="fs-pad">
        <p class="note">Fetches the document again every 5 seconds and compares a SHA-256 of the body. When it changes,
        <code>flagsmith.load_document()</code> loads the new version and the changed flags are listed here. Change a flag in
        Flagsmith to see it arrive.</p>
        <label class="fs-toggle"><input type="checkbox" data-sync-toggle disabled> Keep in sync with Flagsmith</label>
        <p class="note" data-sync-count></p>
        <ol class="fs-log" data-sync-log></ol>
      </div>
    </div>

    <div class="pgw fs-panel" data-ui>
      <div class="pgw__bar"><b>parity</b><span class="hide-sm">POST identities/</span><span class="pgw__sp"></span><span class="chip" data-par-state>Not run</span></div>
      <div class="fs-pad">
        <p class="note">Makes up ${PARITY_USERS} users with traits taken from the environment’s segment rules, asks Flagsmith’s
        <code>identities/</code> endpoint for their flags (as transient identities, so nothing is saved), and asks
        <code>flagsmith.get_flags()</code> the same question.</p>
        <button class="ctl" type="button" data-par-run disabled>Check ${PARITY_USERS} users against Flagsmith</button>
        <p class="fs-sum" data-par-sum></p>
        <table class="res" data-par-table hidden><thead><tr><th>user</th><th>feature</th><th>Flagsmith API</th><th>pgsmith</th></tr></thead><tbody></tbody></table>
        <ol class="fs-log fs-log--users" data-par-log></ol>
      </div>
    </div>
  </div>

  <div class="pgw fs-panel" data-ui>
    <div class="pgw__bar"><b>pgsmith doctor</b><span class="hide-sm">from a file</span><span class="pgw__sp"></span><span class="chip" data-import-state>No document yet</span></div>
    <div class="pgw__body">
      <div class="pgw__side">
        <p class="note">No key to hand? Export the document with Flagsmith’s CLI and open the file. It is read here and never uploaded.</p>
        <code class="cmd">npx flagsmith-cli get ser.YOUR_KEY -e environment -o flagsmith.json</code>
        <div class="drop fld"><label for="fs-file">Open flagsmith.json</label><input id="fs-file" type="file" accept="application/json,.json"></div>
        <button class="ctl" type="button" data-import-demo>Check the demo’s Staging document</button>
      </div>
      <div class="pgw__main">
        <pre class="sql" data-import-sql>${hl('SELECT topic, status, detail FROM flagsmith.doctor();')}</pre>
        <table class="res fs-doctor" data-import-result><thead><tr><th>topic</th><th>status</th><th>detail</th></tr></thead><tbody><tr><td colspan="3" class="off">Open a document to check it.</td></tr></tbody></table>
      </div>
    </div>
  </div>
</div>`;

let root;
const q = (s) => $(s, root);

// ---- shared ---------------------------------------------------------------------------------------------------------
async function envFlags(envKey) {
  const r = await db.query('select feature, enabled, value from flagsmith.get_flags(NULL, \'{}\'::jsonb, $1) order by feature', [envKey]);
  return r.rows;
}
async function doctorRows(envKey) {
  return (await db.query('select topic, status, detail, fix from flagsmith.doctor($1) where environment is not null', [envKey])).rows;
}
function doctorHtml(rows) {
  return rows.map((d) => `<tr><td>${esc(d.topic)}</td><td class="st st--${esc(d.status)}">${esc(d.status)}</td>`
    + `<td>${esc(d.detail)}${d.fix ? `<br><span class="off">fix: ${esc(d.fix)}</span>` : ''}</td></tr>`).join('');
}
function checkDoc(doc) {
  if (!doc || typeof doc.api_key !== 'string' || !Array.isArray(doc.feature_states)) {
    throw new Error('That is not an environment document. Flagsmith’s CLI exports one with: flagsmith get -e environment');
  }
}
async function loadBody(body, source) {
  const doc = JSON.parse(body);
  checkDoc(doc);
  const r = await db.query('select snapshot_id, outcome from flagsmith.load_document($1::json, $2)', [body, source]);
  announce();
  return { doc, snapshot: r.rows[0]?.snapshot_id ?? null, outcome: r.rows[0]?.outcome };
}

// ---- 1. load from Flagsmith -------------------------------------------------------------------------------------------
function httpMessage(status, api) {
  if (status === 401 || status === 403) return `Flagsmith refused the key (HTTP ${status}). The environment document needs a server-side key, the one that starts with ser., from Environment settings → Keys.`;
  if (status === 404) return `Nothing at ${api}environment-document/ (HTTP 404). The API URL usually ends in /api/v1/.`;
  if (status === 429) return 'Flagsmith is rate-limiting this key (HTTP 429). Try again in a minute.';
  return `Flagsmith answered HTTP ${status}.`;
}
async function fetchDoc(api, key) {
  const url = `${api}environment-document/`;
  const t = performance.now();
  let r;
  try {
    r = await fetch(url, { headers: { 'X-Environment-Key': key }, cache: 'no-store' });
  } catch {
    const host = (() => { try { return new URL(api).host; } catch { return api; } })();
    throw Object.assign(new Error(`The request did not reach ${host}. Check the URL. A self-hosted Flagsmith has to allow requests from other sites (CORS), and for a localhost address your browser may ask for permission first.`), { url });
  }
  const body = await r.text();
  return { url, status: r.status, ok: r.ok, body, t: performance.now() - t };
}
function reqLine(method, url, status, bytes, t) {
  return `${method} ${esc(url)}  →  ${status}${bytes != null ? ` · ${kb(bytes)}` : ''}${t != null ? ` · ${ms(t)}` : ''}`;
}
async function connect(api, key) {
  if (state.busy) return;
  state.busy = true;
  const chip = q('[data-fs-state]');
  const err = q('[data-fs-err]');
  err.textContent = '';
  setChip(chip, 'busy', 'Fetching');
  stopSync();
  try {
    if (!/^https?:\/\//.test(api)) throw new Error('The API URL starts with https:// (or http:// for a local Flagsmith).');
    if (!key) throw new Error('Paste a server-side key first.');
    const f = await fetchDoc(api, key);
    q('[data-fs-req]').innerHTML = reqLine('GET', f.url, f.status, f.body.length, f.t);
    if (!f.ok) throw new Error(httpMessage(f.status, api));
    setChip(chip, 'busy', 'Loading');
    await ready;
    let loaded;
    try { loaded = await loadBody(f.body, 'flagsmith-api'); } catch (e) { throw new Error(`Postgres could not load it: ${e.message}`); }
    Object.assign(state, { api, key, doc: loaded.doc, body: f.body, hash: await sha256(f.body), snapshot: loaded.snapshot, checks: 0 });
    await renderEnv();
    setChip(chip, 'ready', `${loaded.doc.name || 'Environment'} loaded`);
    q('[data-sync-toggle]').disabled = false;
    q('[data-par-run]').disabled = false;
    q('[data-sync-count]').textContent = '';
    q('[data-sync-log]').innerHTML = '';
    logSync(`Loaded ${esc(loaded.doc.name || loaded.doc.api_key)} (snapshot ${esc(String(loaded.snapshot))}, ${loaded.doc.feature_states.length} features)`);
  } catch (e) {
    setChip(chip, 'error', 'Not loaded');
    err.textContent = e.message;
    if (e.url) q('[data-fs-req]').innerHTML = reqLine('GET', e.url, 'no answer');
  } finally {
    state.busy = false;
  }
}
async function renderEnv() {
  const envKey = state.doc.api_key;
  q('[data-fs-out]').hidden = false;
  q('[data-fs-flags-sql]').innerHTML = hl(`SELECT feature, enabled, value FROM flagsmith.get_flags(NULL, '{}', ${lit(state.doc.name || 'this environment')});`);
  const flags = await envFlags(envKey);
  q('[data-fs-flags] tbody').innerHTML = flags.map((f) => `<tr><td>${esc(f.feature)}</td><td class="${f.enabled ? 'on' : 'off'}">${f.enabled ? 'on' : 'off'}</td><td>${esc(show(f.value))}</td></tr>`).join('');
  q('[data-fs-doc-sql]').innerHTML = hl(`SELECT topic, status, detail FROM flagsmith.doctor(${lit(state.doc.name || 'this environment')});`);
  q('[data-fs-doctor] tbody').innerHTML = doctorHtml(await doctorRows(envKey));
}

// ---- 2. keep in sync --------------------------------------------------------------------------------------------------
function logSync(html, cls = '') {
  const li = document.createElement('li');
  if (cls) li.className = cls;
  li.innerHTML = `<time>${clock()}</time><span>${html}</span>`;
  const log = q('[data-sync-log]');
  log.prepend(li);
  while (log.children.length > 40) log.lastChild.remove();
}
function diffFlags(before, after) {
  const a = new Map(before.map((f) => [f.feature, f]));
  const b = new Map(after.map((f) => [f.feature, f]));
  const out = [];
  for (const [name, f] of b) {
    const o = a.get(name);
    if (!o) { out.push(`${name}: new, ${f.enabled ? 'on' : 'off'}`); continue; }
    if (o.enabled !== f.enabled) out.push(`${name}: ${o.enabled ? 'on' : 'off'} → ${f.enabled ? 'on' : 'off'}`);
    if (JSON.stringify(o.value) !== JSON.stringify(f.value)) out.push(`${name}: value ${show(o.value)} → ${show(f.value)}`);
  }
  for (const name of a.keys()) if (!b.has(name)) out.push(`${name}: removed`);
  return out;
}
async function poll() {
  if (document.hidden || state.busy || !state.doc) return;
  state.busy = true;
  try {
    const f = await fetchDoc(state.api, state.key);
    if (!f.ok) { logSync(`Flagsmith answered HTTP ${f.status}`, 'bad'); return; }
    const h = await sha256(f.body);
    state.checks++;
    if (h === state.hash) {
      q('[data-sync-count]').textContent = `${nf.format(state.checks)} ${state.checks === 1 ? 'check' : 'checks'} so far, last one ${ms(f.t)}`;
      return;
    }
    const before = await envFlags(state.doc.api_key);
    const loaded = await loadBody(f.body, 'flagsmith-sync');
    if (loaded.outcome === 'unchanged') {
      // the body differs byte for byte (Flagsmith's workers can serialise it differently) but the configuration doesn't
      state.hash = h;
      q('[data-sync-count]').textContent = `${nf.format(state.checks)} ${state.checks === 1 ? 'check' : 'checks'} so far, last one ${ms(f.t)}`;
      return;
    }
    const after = await envFlags(loaded.doc.api_key);
    Object.assign(state, { doc: loaded.doc, body: f.body, hash: h, snapshot: loaded.snapshot });
    const changes = diffFlags(before, after);
    logSync(changes.length
      ? `<b>Changed in Flagsmith</b>, loaded as snapshot ${esc(String(loaded.snapshot))}<br>${changes.map(esc).join('<br>')}`
      : `New document (snapshot ${esc(String(loaded.snapshot))}): the environment’s default flags are unchanged; segment or identity rules changed`, 'chg');
    q('[data-sync-count]').textContent = `${nf.format(state.checks)} checks so far`;
    await renderEnv();
  } catch (e) {
    logSync(esc(e.message), 'bad');
  } finally {
    state.busy = false;
  }
}
function startSync() {
  stopSync();
  setChip(q('[data-sync-state]'), 'ready', 'Every 5 s');
  state.timer = setInterval(poll, POLL_MS);
  poll();
}
function stopSync() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  if (root) {
    setChip(q('[data-sync-state]'), 'info', 'Off');
    q('[data-sync-toggle]').checked = false;
  }
}

// ---- 3. parity against Flagsmith's API -----------------------------------------------------------------------------
function conditions(rules, out = []) {
  for (const r of rules || []) {
    for (const c of r.conditions || []) out.push(c);
    conditions(r.rules, out);
  }
  return out;
}
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rid = () => Math.random().toString(36).slice(2, 8);
function traitPool(doc) {
  const pool = new Map();
  const add = (k, v) => { if (!pool.has(k)) pool.set(k, new Set()); if (v !== undefined) pool.get(k).add(v); };
  for (const s of doc.project?.segments || []) {
    for (const c of conditions(s.rules)) {
      const k = c.property_ ?? c.property;
      if (!k || k.startsWith('$.') || c.operator === 'PERCENTAGE_SPLIT') continue;
      const v = c.value == null ? '' : String(c.value);
      add(k);
      if (c.operator === 'IN') v.split(',').forEach((x) => add(k, x.trim()));
      else if (/:semver$/.test(v)) {
        const [maj, min, pat] = v.replace(/:semver$/, '').split(/[.-]/).map(Number);
        add(k, `${maj}.${min}.${pat}`); add(k, `${maj + 1}.0.0`); add(k, `${Math.max(0, maj - 1)}.9.0`);
      } else if (c.operator === 'REGEX') { add(k, `ana@acme.com`); add(k, `bo@example.com`); }
      else if (v === 'true' || v === 'false') { add(k, v === 'true'); add(k, v !== 'true'); }
      else if (v !== '' && Number.isFinite(Number(v)) && ['GREATER_THAN', 'GREATER_THAN_INCLUSIVE', 'LESS_THAN', 'LESS_THAN_INCLUSIVE'].includes(c.operator)) {
        const n = Number(v); add(k, n - 1); add(k, n); add(k, n + 1);
      } else { add(k, v); add(k, `${v}x`); }
    }
  }
  return [...pool].map(([k, vals]) => [k, [...vals, `other-${rid()}`]]);
}
function makeUsers(doc, n) {
  const pool = traitPool(doc);
  return Array.from({ length: n }, (_, i) => {
    const traits = {};
    for (const [k, vals] of pool) if (Math.random() < 0.75) traits[k] = pick(vals);
    return { identifier: `playground-${rid()}-${i}`, traits };
  });
}
async function apiFlags(api, clientKey, u) {
  const r = await fetch(`${api}identities/`, {
    method: 'POST',
    headers: { 'X-Environment-Key': clientKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: u.identifier, traits: Object.entries(u.traits).map(([trait_key, trait_value]) => ({ trait_key, trait_value })), transient: true }),
  });
  if (!r.ok) throw new Error(`Flagsmith answered HTTP ${r.status} for ${u.identifier}`);
  const body = await r.json();
  return new Map((body.flags || []).map((f) => [f.feature.name, { enabled: f.enabled, value: f.feature_state_value ?? null, reason: f.reason ?? null }]));
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}
const fmt = (f) => (f ? `${f.enabled ? 'on' : 'off'} · ${show(f.value)}` : 'missing');
async function runParity() {
  if (!state.doc) return;
  const btn = q('[data-par-run]');
  const chip = q('[data-par-state]');
  const sum = q('[data-par-sum]');
  const table = q('[data-par-table]');
  const log = q('[data-par-log]');
  btn.disabled = true;
  table.hidden = true;
  table.querySelector('tbody').innerHTML = '';
  log.innerHTML = '';
  setChip(chip, 'busy', 'Asking Flagsmith');
  const { api, doc } = state;
  const envKey = doc.api_key;
  const users = makeUsers(doc, PARITY_USERS);
  const diffs = [];
  let agree = 0; let compared = 0; let failed = 0; let done = 0;
  const t0 = performance.now();
  try {
    await pool(users, 5, async (u) => {
      let want;
      try { want = await apiFlags(api, envKey, u); } catch (e) { failed++; log.insertAdjacentHTML('afterbegin', `<li class="bad"><span>${esc(e.message)}</span></li>`); return; }
      const got = new Map((await db.query('select feature, enabled, value, reason from flagsmith.get_flags($1, $2::jsonb, $3)', [u.identifier, JSON.stringify(u.traits), envKey])).rows
        .map((r) => [r.feature, { enabled: r.enabled, value: r.value ?? null, reason: r.reason ?? null }]));
      let ok = true;
      for (const name of new Set([...want.keys(), ...got.keys()])) {
        const a = want.get(name); const b = got.get(name);
        compared++;
        const same = a && b && a.enabled === b.enabled && JSON.stringify(a.value) === JSON.stringify(b.value);
        if (!same) { ok = false; diffs.push({ u, name, a, b }); }
      }
      if (ok) agree++;
      const traits = Object.entries(u.traits).map(([k, v]) => `${k}=${show(v)}`).join(', ') || 'no traits';
      log.insertAdjacentHTML('afterbegin', `<li class="${ok ? 'ok' : 'bad'}"><span>${ok ? '✓' : '✗'} ${esc(u.identifier)}</span><span class="off">${esc(traits)}</span></li>`);
      done++;
      sum.textContent = `${agree} of ${done} agree so far`;
    });
    const asked = users.length - failed;
    sum.innerHTML = `<b>${agree} of ${asked}</b> users get the same flags from pgsmith as from Flagsmith’s API`
      + ` <span class="off">(${nf.format(compared)} flags compared, ${ms(performance.now() - t0)})</span>`
      + (failed ? ` <span class="st--warn">${failed} requests failed</span>` : '');
    if (diffs.length) {
      table.hidden = false;
      table.querySelector('tbody').innerHTML = diffs.slice(0, 100).map((d) => `<tr><td>${esc(d.u.identifier)}<br><span class="off">${esc(JSON.stringify(d.u.traits))}</span></td>`
        + `<td>${esc(d.name)}</td><td>${esc(fmt(d.a))}<br><span class="off">${esc(d.a?.reason ?? '')}</span></td><td>${esc(fmt(d.b))}<br><span class="off">${esc(d.b?.reason ?? '')}</span></td></tr>`).join('');
    }
    setChip(chip, diffs.length || failed ? 'error' : 'ready', diffs.length ? `${diffs.length} differ` : failed ? 'Incomplete' : 'All agree');
    // record it, so flagsmith.doctor() and flagsmith.health() report this check like the CLI's parity command
    if (asked && state.snapshot != null) {
      await db.query("select flagsmith.record_parity($1, $2, 'api', $3, $4, $5, $6::jsonb)",
        [envKey, state.snapshot, asked, compared, diffs.length, JSON.stringify(diffs.slice(0, 100).map((d) => ({ identifier: d.u.identifier, feature: d.name, expected: d.a, actual: d.b })))]);
      q('[data-fs-doctor] tbody').innerHTML = doctorHtml(await doctorRows(envKey));
    }
  } catch (e) {
    setChip(chip, 'error', 'Stopped');
    sum.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

// ---- 4. import a file --------------------------------------------------------------------------------------------------
function importError(msg) {
  setChip(q('[data-import-state]'), 'error', 'Not loaded');
  q('[data-import-result] tbody').innerHTML = `<tr><td colspan="3" class="off">${esc(msg)}</td></tr>`;
}
async function importDoc(body) {
  setChip(q('[data-import-state]'), 'busy', 'Reading');
  await ready;
  let doc;
  try { doc = JSON.parse(body); } catch { importError('That file is not JSON.'); return; }
  try { checkDoc(doc); } catch (e) { importError(e.message); return; }
  try {
    await loadBody(body, 'import');
    q('[data-import-sql]').innerHTML = hl(`SELECT topic, status, detail FROM flagsmith.doctor(${lit(doc.name || doc.api_key)});`);
    q('[data-import-result] tbody').innerHTML = doctorHtml(await doctorRows(doc.api_key));
    setChip(q('[data-import-state]'), 'ready', `${doc.name || 'Environment'} loaded`);
  } catch (e) {
    importError(e.message);
  }
}

// ---- mount ----------------------------------------------------------------------------------------------------------------
export function mount(el) {
  root = el;
  el.innerHTML = TEMPLATE;
  const form = q('[data-fs-form]');
  form.addEventListener('submit', (e) => { e.preventDefault(); connect(normApi(form.api.value), form.key.value.trim()); });
  const demo = q('[data-fs-demo]');
  if (DEMO_KEY) {
    demo.hidden = false;
    demo.addEventListener('click', () => { form.api.value = DEMO_API; form.key.value = ''; connect(DEMO_API, DEMO_KEY); });
  }
  q('[data-sync-toggle]').addEventListener('change', (e) => (e.target.checked ? startSync() : stopSync()));
  q('[data-par-run]').addEventListener('click', runParity);
  q('#fs-file').addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) importDoc(await f.text()); });
  q('[data-import-demo]').addEventListener('click', async () => importDoc(await text(dataUrl('staging.json'))));
  setChip(q('[data-sync-state]'), 'info', 'Off');
  setChip(q('[data-par-state]'), 'info', 'Not run');
}

