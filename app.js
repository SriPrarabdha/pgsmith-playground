// pgsmith playground: real PostgreSQL (PGlite, WebAssembly) in this tab, with the released pgsmith 0.1.0 installed.
// Everything below is a query to that database; nothing is sent anywhere except the fetch of Flagsmith's own test
// cases (engine-test-data, from its repository through jsDelivr) when you press run.
import { PGlite } from 'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.1/dist/index.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ms = (t) => (t < 1000 ? `${Math.round(t)} ms` : `${(t / 1000).toFixed(2)} s`);
const show = (v) => (v === null || v === undefined ? 'null' : typeof v === 'string' ? v : JSON.stringify(v));
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const nf = new Intl.NumberFormat('en');
const tick = () => new Promise((r) => requestAnimationFrame(() => r()));

async function text(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} answered HTTP ${r.status}`);
  return r.text();
}
function setChip(el, state, label) { el.dataset.state = state; el.textContent = label; }

// ---- boot -------------------------------------------------------------------------------------------------------
let db;
async function step(name, fn) {
  const li = $(`[data-boot="${name}"]`);
  li.setAttribute('data-active', '');
  const t = performance.now();
  const out = await fn();
  li.removeAttribute('data-active');
  li.setAttribute('data-done', '');
  li.querySelector('time').textContent = ms(performance.now() - t);
  return out;
}
async function boot() {
  const ext = text('data/pgsmith--0.1.0.sql');
  const docs = Promise.all(['production', 'staging'].map((e) => text(`data/${e}.json`)));
  const users = text('data/demo-users.sql');
  db = await step('pg', () => PGlite.create());
  // the release's plain extension script, run as a script: drop the psql guard and the dump registration,
  // which only mean something inside CREATE EXTENSION
  const sql = (await ext).replace(/^\\echo .*$/m, '').replace(/^SELECT pg_catalog\.pg_extension_config_dump\(.*\);$/gm, '');
  await step('ext', () => db.exec(`BEGIN;${sql};COMMIT;`));
  await step('env', async () => {
    for (const d of await docs) await db.query("select * from flagsmith.load_document($1::json, 'playground')", [d]);
  });
  await step('users', async () => db.exec(await users));
  setChip($('[data-boot-state]'), 'ready', 'Ready');
}
const ready = boot().catch((e) => {
  setChip($('[data-boot-state]'), 'error', 'Stopped');
  $('[data-hero-result] tbody').innerHTML = `<tr><td colspan="4" class="off">${esc(e.message)}</td></tr>`;
  throw e;
});

function flagRows(rows) {
  return rows.map((f) => `<tr><td>${esc(f.feature)}</td><td class="${f.enabled ? 'on' : 'off'}">${f.enabled ? 'on' : 'off'}</td>`
    + `<td>${esc(show(f.value))}</td><td>${esc(f.reason)}</td></tr>`).join('');
}

ready.then(async () => {
  const t = performance.now();
  const r = await db.query(`select feature, enabled, value, reason from flagsmith.flags('user42', '{"plan": "pro"}')`);
  $('[data-hero-result] tbody').innerHTML = flagRows(r.rows);
  $('[data-hero-time]').textContent = `${r.rows.length} rows in ${ms(performance.now() - t)}, evaluated by pgsmith in this tab`;
  runFlags();
  runPlan();
});

// ---- engine-test-data ------------------------------------------------------------------------------------------
const TD = 'https://cdn.jsdelivr.net/gh/Flagsmith/engine-test-data@v3.13.2';
const TD_LIST = 'https://data.jsdelivr.com/v1/packages/gh/Flagsmith/engine-test-data@v3.13.2?structure=flat';
const norm = (r) => JSON.stringify({
  flags: Object.fromEntries(Object.entries(r.flags || {}).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, f]) => [k, [f.enabled, f.value ?? null, f.reason, f.variant ?? null]])),
  segments: (r.segments || []).map((s) => s.name).sort(),
});
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
let testing = false;
async function runTests() {
  if (testing) return;
  testing = true;
  const btn = $('[data-run-tests-btn]');
  const chip = $('[data-tests-state]');
  const status = $('[data-tests-time]');
  btn.disabled = true;
  setChip(chip, 'busy', 'Fetching cases');
  status.textContent = '';
  try {
    await ready;
    const names = (await (await fetch(TD_LIST)).json()).files.map((f) => f.name).filter((n) => n.startsWith('/test_cases/')).sort();
    const cells = {};
    for (const tier of ['interpreter', 'compiled']) {
      const box = $(`[data-cells="${tier}"]`);
      box.innerHTML = names.map(() => '<i></i>').join('');
      cells[tier] = [...box.children];
    }
    const texts = await pool(names, 16, (n) => text(TD + n));
    setChip(chip, 'busy', 'Running');
    const tally = { interpreter: { pass: 0, fail: 0, design: 0 }, compiled: { pass: 0, fail: 0, design: 0 } };
    const paint = (tier) => {
      const t = tally[tier];
      $(`[data-tally="${tier}"]`).innerHTML = `${t.pass} / ${names.length - t.design}<small>passed${t.design ? ` · ${t.design} interpreter by design` : ''}${t.fail ? ` · ${t.fail} failed` : ''}</small>`;
    };
    const t0 = performance.now();
    for (let i = 0; i < texts.length; i++) {
      // the case's own text goes to Postgres as is: JSON.parse would turn 2.0 into 2, which Flagsmith treats differently
      const clean = texts[i].replace(/^\s*\/\/.*$/gm, '');
      const want = norm(JSON.parse(clean).result);
      for (const tier of ['interpreter', 'compiled']) {
        let r;
        try {
          const q = await db.query("select flagsmith.evaluate_context(($1::json)->'context', $2) as r", [clean, tier === 'compiled']);
          r = norm(q.rows[0].r) === want ? 'pass' : 'fail';
        } catch (e) {
          r = /no compiled code/.test(e.message) ? 'design' : 'fail';
        }
        tally[tier][r]++;
        cells[tier][i].dataset.r = r;
      }
      if (i % 6 === 5 || i === texts.length - 1) { paint('interpreter'); paint('compiled'); await tick(); }
    }
    const fails = tally.interpreter.fail + tally.compiled.fail;
    setChip(chip, fails ? 'error' : 'ready', fails ? `${fails} failed` : 'All passed');
    status.textContent = `${nf.format(names.length * 2)} evaluations in ${ms(performance.now() - t0)}, cases fetched from Flagsmith’s repository`;
    btn.textContent = 'Run them again';
  } catch (e) {
    setChip(chip, 'error', 'Could not run');
    status.textContent = e.message;
  } finally {
    testing = false;
    btn.disabled = false;
  }
}
$('[data-run-tests-btn]').addEventListener('click', runTests);
$$('[data-run-tests]').forEach((a) => a.addEventListener('click', () => runTests()));

// ---- flags for one identity --------------------------------------------------------------------------------------
const form = $('[data-flags-form]');
let flagsTimer;
form.addEventListener('input', () => { clearTimeout(flagsTimer); flagsTimer = setTimeout(runFlags, 120); });
form.addEventListener('submit', (e) => e.preventDefault());
async function runFlags() {
  await ready;
  const env = form.env.value;
  const id = form.identifier.value;
  const traits = form.traits.value.trim() || '{}';
  const err = $('[data-flags-error]');
  try {
    const o = JSON.parse(traits);
    if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new Error();
  } catch {
    err.textContent = 'Write the traits as a JSON object, like {"plan": "pro"}.';
    return;
  }
  err.textContent = '';
  $('[data-flags-sql]').innerHTML = `<span class="k">SELECT</span> feature, enabled, value, reason\n<span class="k">FROM</span> flagsmith.get_flags(`
    + `<span class="s">${esc(lit(id))}</span>, <span class="s">${esc(lit(traits))}</span>, <span class="s">${esc(lit(env))}</span>);`;
  const t = performance.now();
  try {
    // the traits text goes to Postgres untouched, so 1.0 stays a float as Flagsmith's SDKs send it
    const r = await db.query('select feature, enabled, value, reason from flagsmith.get_flags($1, $2::jsonb, $3)', [id, traits, env]);
    $('[data-flags-result] tbody').innerHTML = flagRows(r.rows);
    $('[data-flags-time]').textContent = ms(performance.now() - t);
  } catch (e) {
    err.textContent = e.message;
  }
}

// ---- FlagShift: move the quarter_rollout split and plan it over every user -----------------------------------------
const slider = $('#r-pct');
let planTimer;
let planSeq = 0;
let live;
slider.addEventListener('input', () => {
  $('[data-pct]').textContent = `${slider.value}%`;
  clearTimeout(planTimer);
  planTimer = setTimeout(runPlan, 220);
});
function setSplit(rules, pct) {
  for (const r of rules || []) {
    for (const c of r.conditions || []) if (c.operator === 'PERCENTAGE_SPLIT') c.value = String(pct);
    setSplit(r.rules, pct);
  }
}
async function runPlan() {
  await ready;
  const seq = ++planSeq;
  live ??= (await db.query("select env_key, context::text as ctx, identity_overrides::text as io from flagsmith.live_context('production')")).rows[0];
  const ctx = JSON.parse(live.ctx);
  const seg = Object.values(ctx.segments).find((s) => s.name === 'quarter_rollout');
  setSplit(seg.rules, slider.value);
  $('[data-plan-time]').textContent = 'planning';
  const t = performance.now();
  const sid = (await db.query('select flagsmith.load_candidate($1::json, $2, $3::json) as sid', [JSON.stringify(ctx), live.env_key, live.io])).rows[0].sid;
  const p = await db.query("select feature, users_changed, turned_on, turned_off from flagsmith.plan('production', $1, 'app.users') order by users_changed desc, feature", [sid]);
  if (seq !== planSeq) return;
  $('[data-plan-sql]').innerHTML = `<span class="k">SELECT</span> feature, users_changed, turned_on, turned_off\n<span class="k">FROM</span> flagsmith.plan(<span class="s">'production'</span>, ${esc(sid)}, <span class="s">'app.users'</span>);`;
  $('[data-plan-result] tbody').innerHTML = p.rows.map((r) => {
    const n = Number(r.users_changed);
    return `<tr><td>${esc(r.feature)}</td><td><span class="bar-cell"><span>${nf.format(n)}</span><i style="width:${(n / 10000) * 100}%"></i></span></td>`
      + `<td class="${Number(r.turned_on) ? 'on' : 'off'}">${nf.format(Number(r.turned_on))}</td><td class="off">${nf.format(Number(r.turned_off))}</td></tr>`;
  }).join('');
  $('[data-plan-time]').textContent = `10,000 users, two configurations, ${ms(performance.now() - t)}`;
}

// ---- import an environment document and run the doctor on it -------------------------------------------------------
const importChip = $('[data-import-state]');
function importError(msg) {
  setChip(importChip, 'error', 'Not loaded');
  $('[data-import-result] tbody').innerHTML = `<tr><td colspan="3" class="off">${esc(msg)}</td></tr>`;
}
async function importDoc(docText) {
  setChip(importChip, 'busy', 'Reading');
  await ready;
  let doc;
  try { doc = JSON.parse(docText); } catch { importError('That file is not JSON.'); return; }
  if (!doc || typeof doc.api_key !== 'string' || !Array.isArray(doc.feature_states)) {
    importError('That is not an environment document. Export it with: flagsmith get -e environment');
    return;
  }
  try {
    await db.query("select * from flagsmith.load_document($1::json, 'import')", [docText]);
    const r = await db.query('select topic, status, detail, fix from flagsmith.doctor($1) where environment is not null', [doc.api_key]);
    $('[data-import-sql]').innerHTML = `<span class="k">SELECT</span> topic, status, detail\n<span class="k">FROM</span> flagsmith.doctor(<span class="s">${esc(lit(doc.name || doc.api_key))}</span>);`;
    $('[data-import-result] tbody').innerHTML = r.rows.map((d) => `<tr><td>${esc(d.topic)}</td><td class="st st--${esc(d.status)}">${esc(d.status)}</td>`
      + `<td>${esc(d.detail)}${d.fix ? `<br><span class="off">fix: ${esc(d.fix)}</span>` : ''}</td></tr>`).join('');
    setChip(importChip, 'ready', `${doc.name || 'Environment'} loaded`);
    const sel = form.env;
    if (![...sel.options].some((o) => o.value === doc.api_key)) sel.add(new Option(`${doc.name || doc.api_key} (yours)`, doc.api_key));
  } catch (e) {
    importError(e.message);
  }
}
$('#i-file').addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) importDoc(await f.text()); });
$('[data-import-demo]').addEventListener('click', async () => importDoc(await text('data/staging.json')));
