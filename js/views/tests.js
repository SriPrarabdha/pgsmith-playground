// Engine tests: Flagsmith's engine-test-data, fetched when you press Run and evaluated on both of pgsmith's tiers in
// the PostgreSQL this page started. You can break pgsmith on purpose and watch the cases catch it, and compare
// pgsmith with Flagsmith's own Python engine on inputs made up on the spot.
import { db, ready, $, esc, ms, lit, nf, hl, text, tick, setChip, openInSql } from '../db.js';

const TAG = 'v3.13.2';
const TD = `https://cdn.jsdelivr.net/gh/Flagsmith/engine-test-data@${TAG}`;
const TD_LIST = `https://data.jsdelivr.com/v1/packages/gh/Flagsmith/engine-test-data@${TAG}?structure=flat`;
const GH = `https://github.com/Flagsmith/engine-test-data/blob/${TAG}/test_cases/`;
const TIERS = ['interpreter', 'compiled'];
const SQL_RUN = "select flagsmith.evaluate_context(($1::json)->'context', $2)::text as r";

// The engine's result, reduced to what the SDKs expose: per flag (enabled, value, reason, variant) and segment names.
const normObj = (r) => ({
  flags: Object.fromEntries(Object.entries(r?.flags || {}).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, f]) => [k, { enabled: f.enabled, value: f.value ?? null, reason: f.reason, variant: f.variant ?? null }])),
  segments: (r?.segments || []).map((s) => s.name).sort(),
});
const norm = (r) => JSON.stringify(normObj(r));
const pretty = (o) => JSON.stringify(o, null, 2);
const shortName = (n) => n.replace(/^\/?test_cases\//, '');

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

// A small line diff (LCS) for the inspector.
function lineDiff(a, b) {
  const x = a.split('\n'); const y = b.split('\n');
  const n = x.length; const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push([' ', x[i]]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) { out.push(['-', x[i++]]); } else { out.push(['+', y[j++]]); }
  }
  while (i < n) out.push(['-', x[i++]]);
  while (j < m) out.push(['+', y[j++]]);
  return out;
}

// ---- state ----------------------------------------------------------------------------------------------------------
let root;
let cases = [];          // { name, clean, want, wantObj, res: { interpreter: {...}, compiled: {...} } }
let running = false;
let broken = false;
let savedDef = null;
const SABOTAGE = `-- The bug: hash "identity,feature" where Flagsmith hashes "feature,identity".
-- hash_pct(text, text) is behind every percentage split and multivariate weight.
CREATE OR REPLACE FUNCTION flagsmith.hash_pct(a text, b text) RETURNS float8
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
AS $$ SELECT flagsmith.md5_mod9999(md5(convert_to(b || ',' || a, 'UTF8')))::float8 / 9998 * 100 $$;`;

const log = (html, cls = '') => {
  const ol = $('[data-tt-log]', root);
  const li = document.createElement('li');
  if (cls) li.className = cls;
  li.innerHTML = html;
  ol.append(li);
  while (ol.children.length > 1500) ol.firstElementChild.remove();
  return li;
};
const clearLog = () => { $('[data-tt-log]', root).innerHTML = ''; };
const scrollLog = () => { const ol = $('[data-tt-log]', root); ol.scrollTop = ol.scrollHeight; };

function paintTally(tier) {
  const t = { pass: 0, fail: 0, design: 0 };
  for (const c of cases) { const r = c.res[tier]?.r; if (r) t[r]++; }
  const total = cases.length || 230;
  const want = total - t.design;
  $(`[data-tally="${tier}"]`, root).innerHTML = `${t.pass} / ${tier === 'compiled' && !cases.length ? 211 : want}<small>passed${t.design ? ` · ${t.design} run by the interpreter by design` : ''}${t.fail ? ` · <span class="tt-bad">${t.fail} failed</span>` : ''}</small>`;
  return t;
}

// ---- fetch --------------------------------------------------------------------------------------------------------------
async function fetchCases() {
  if (cases.length) return;
  const t0 = performance.now();
  const lr = await fetch(TD_LIST);
  const listing = await lr.json();
  const names = listing.files.map((f) => f.name).filter((n) => n.startsWith('/test_cases/')).sort();
  log(`<span class="tt-k">GET</span> ${esc(TD_LIST.replace('https://', ''))} <span class="tt-ok">${lr.status}</span> · ${names.length} case files · ${ms(performance.now() - t0)}`);
  const progress = log(`<span class="tt-k">GET</span> ${esc(TD.replace('https://', ''))}/test_cases/… <span data-p>0 / ${names.length}</span>`);
  let done = 0; let bytes = 0;
  const t1 = performance.now();
  const texts = await pool(names, 16, async (n) => {
    const s = await text(TD + n);
    done++; bytes += s.length;
    if (done % 10 === 0 || done === names.length) $('[data-p]', progress).textContent = `${done} / ${names.length} · ${nf.format(Math.round(bytes / 1024))} KB`;
    return s;
  });
  $('[data-p]', progress).innerHTML = `<span class="tt-ok">${done} / ${names.length}</span> · ${nf.format(Math.round(bytes / 1024))} KB · ${ms(performance.now() - t1)}`;
  cases = names.map((n, i) => {
    // the case's own text goes to Postgres as is: JSON.parse would turn 2.0 into 2, which Flagsmith treats differently
    const clean = texts[i].replace(/^\s*\/\/.*$/gm, '');
    const wantObj = normObj(JSON.parse(clean).result);
    return { name: shortName(n), clean, wantObj, want: JSON.stringify(wantObj), res: {} };
  });
  buildCells();
}

function buildCells() {
  for (const tier of TIERS) {
    const box = $(`[data-cells="${tier}"]`, root);
    box.innerHTML = cases.map((c, i) => `<button type="button" tabindex="-1" data-case="${i}" data-tier="${tier}" title="${esc(c.name)}"></button>`).join('');
  }
}

// ---- run ---------------------------------------------------------------------------------------------------------------
async function evalCase(c, tier) {
  const t = performance.now();
  try {
    const q = await db.query(SQL_RUN, [c.clean, tier === 'compiled']);
    const got = JSON.parse(q.rows[0].r);
    const gotObj = normObj(got);
    return { r: JSON.stringify(gotObj) === c.want ? 'pass' : 'fail', ms: performance.now() - t, gotObj };
  } catch (e) {
    const design = /no compiled code/.test(e.message);
    return { r: design ? 'design' : 'fail', ms: performance.now() - t, err: e.message };
  }
}

async function runTests() {
  if (running) return;
  running = true;
  setBusy(true);
  const chip = $('[data-tests-state]', root);
  try {
    if (!cases.length) { setChip(chip, 'busy', 'Fetching cases'); clearLog(); }
    await ready;
    await fetchCases();
    setChip(chip, 'busy', 'Running');
    for (const c of cases) c.res = {};
    for (const tier of TIERS) for (const b of $(`[data-cells="${tier}"]`, root).children) delete b.dataset.r;
    paintTally('interpreter'); paintTally('compiled');
    log(`<span class="tt-k">run</span> ${nf.format(cases.length)} cases × 2 tiers${broken ? ' · <span class="tt-bad">with the broken hash_pct</span>' : ''} · <code>${esc(SQL_RUN)}</code>`, 'tt-head');
    const t0 = performance.now();
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      for (const tier of TIERS) {
        c.res[tier] = await evalCase(c, tier);
        $(`[data-cells="${tier}"] [data-case="${i}"]`, root).dataset.r = c.res[tier].r;
      }
      const ri = c.res.interpreter; const rc = c.res.compiled;
      const bad = ri.r === 'fail' || rc.r === 'fail';
      const line = log(`<button type="button" class="tt-line" data-case="${i}"><span class="tt-mark ${bad ? 'tt-bad' : 'tt-ok'}">${bad ? '✗' : '✓'}</span>`
        + `<span class="tt-name">${esc(c.name)}</span>`
        + `<span class="tt-t">${ri.r === 'fail' ? '<span class="tt-bad">interpreter failed</span>' : `interpreter ${ms(ri.ms)}`}</span>`
        + `<span class="tt-t">${rc.r === 'design' ? 'compiled: interpreter by design' : rc.r === 'fail' ? '<span class="tt-bad">compiled failed</span>' : `compiled ${ms(rc.ms)}`}</span></button>`, bad ? 'tt-fail' : '');
      if (bad && !$('[data-tt-insp]', root).dataset.case) inspect(i, ri.r === 'fail' ? 'interpreter' : 'compiled');
      if (i % 6 === 5 || i === cases.length - 1) { paintTally('interpreter'); paintTally('compiled'); scrollLog(); await tick(); }
      void line;
    }
    const ti = paintTally('interpreter'); const tc = paintTally('compiled');
    const fails = ti.fail + tc.fail;
    const total = performance.now() - t0;
    log(`<span class="tt-k">done</span> interpreter ${ti.pass} / ${cases.length - ti.design} · compiled ${tc.pass} / ${cases.length - tc.design}${fails ? ` · <span class="tt-bad">${fails} failures</span>` : ''} · ${nf.format(cases.length * 2)} evaluations in ${ms(total)}`, 'tt-head');
    scrollLog();
    setChip(chip, fails ? 'error' : 'ready', fails ? `${fails} failed` : 'All passed');
    $('[data-tests-time]', root).textContent = `${nf.format(cases.length * 2)} evaluations in ${ms(total)}`;
    $('[data-run-tests-btn]', root).textContent = 'Run them again';
    root.dataset.lastRun = JSON.stringify({ interpreter: ti, compiled: tc, ms: Math.round(total), broken });
  } catch (e) {
    setChip(chip, 'error', 'Could not run');
    log(`<span class="tt-bad">${esc(e.message)}</span>`);
  } finally {
    running = false;
    setBusy(false);
  }
}

function setBusy(b) {
  for (const el of root.querySelectorAll('[data-busy-off]')) el.disabled = b;
}

// ---- inspector --------------------------------------------------------------------------------------------------------
function sqlFor(c, compiled) {
  return `select jsonb_pretty(flagsmith.evaluate_context((${lit(c.clean.trim())}::json)->'context', ${compiled})::jsonb);`;
}
// Changed lines with three lines of context around each change; the rest folds to an ellipsis.
function diffHtml(a, b) {
  const d = lineDiff(a, b);
  const near = d.map((_, i) => d.slice(Math.max(0, i - 3), i + 4).some(([k]) => k !== ' '));
  const out = [];
  d.forEach(([k, l], i) => {
    if (near[i]) out.push(`<span class="tt-d tt-d--${k === '+' ? 'add' : k === '-' ? 'del' : 'eq'}">${k} ${esc(l)}</span>`);
    else if (near[i - 1] || i === 0) out.push('<span class="tt-d tt-d--eq">  …</span>');
  });
  return out.join('\n');
}
function inspect(i, tier) {
  const c = cases[i];
  if (!c) return;
  const box = $('[data-tt-insp]', root);
  box.dataset.case = i;
  tier ??= c.res.interpreter?.r === 'fail' ? 'interpreter' : c.res.compiled?.r === 'fail' ? 'compiled' : (c.res.compiled?.r === 'pass' ? 'compiled' : 'interpreter');
  const res = c.res[tier] || {};
  const ctx = JSON.parse(c.clean).context;
  const want = pretty(c.wantObj);
  const got = res.gotObj ? pretty(res.gotObj) : null;
  const compiledOk = c.res.compiled?.r && c.res.compiled.r !== 'design';
  const tabs = TIERS.map((t) => `<button type="button" class="tt-tab" data-insp-tier="${t}" aria-pressed="${t === tier}">${t}${c.res[t]?.r ? ` · ${c.res[t].r === 'design' ? 'by design' : c.res[t].r}` : ''}</button>`).join('');
  $('[data-tt-insp-title]', root).textContent = c.name;
  box.innerHTML = `
    <p class="tt-ilinks"><a href="${GH}${encodeURIComponent(c.name)}" target="_blank" rel="noopener">Open the case on GitHub</a>
      <button type="button" class="ctl ctl--sm" data-open-sql>Open in the SQL console</button></p>
    <div class="tt-tabs" role="group" aria-label="Tier">${tabs}</div>
    <p class="pane-label">The SQL that ran (${esc(tier)} tier${res.ms != null ? `, ${ms(res.ms)}` : ''})</p>
    <pre class="sql tt-pre">${hl(`select flagsmith.evaluate_context(($1::json)->'context', ${tier === 'compiled'})`)}\n<span class="c">-- $1 is the case file below, ${nf.format(Math.round(c.clean.length / 102.4) / 10)} KB, sent as text</span></pre>
    ${res.err ? `<p class="pane-label">PostgreSQL answered</p><pre class="sql tt-pre tt-bad">${esc(res.err)}</pre>` : ''}
    ${res.r === 'fail' && got ? `<p class="pane-label">Difference (− expected by Flagsmith, + pgsmith)</p><pre class="sql tt-pre tt-diff">${diffHtml(want, got)}</pre>` : ''}
    <div class="tt-sides">
      <div><p class="pane-label">pgsmith returned</p><pre class="sql tt-pre">${got ? esc(got) : '<span class="c">not run yet</span>'}</pre></div>
      <div><p class="pane-label">Flagsmith expects</p><pre class="sql tt-pre">${esc(want)}</pre></div>
    </div>
    <p class="pane-label">The context: environment, identity, segments and features</p>
    <pre class="sql tt-pre tt-ctx">${esc(pretty(ctx))}</pre>`;
  $('[data-open-sql]', box).addEventListener('click', () => openInSql(sqlFor(c, compiledOk ? 'true' : 'false'), { run: true }));
  for (const b of box.querySelectorAll('[data-insp-tier]')) b.addEventListener('click', () => inspect(i, b.dataset.inspTier));
  for (const el of root.querySelectorAll('.tt-sel')) el.classList.remove('tt-sel');
  for (const t of TIERS) $(`[data-cells="${t}"] [data-case="${i}"]`, root)?.classList.add('tt-sel');
}

// ---- break and repair --------------------------------------------------------------------------------------------------
async function breakIt() {
  if (running) return;
  await ready;
  savedDef ??= (await db.query("select pg_get_functiondef('flagsmith.hash_pct(text,text)'::regprocedure) as d")).rows[0].d;
  await db.exec(SABOTAGE);
  broken = true;
  paintBreak();
  log('<span class="tt-k">sql</span> <span class="tt-bad">CREATE OR REPLACE FUNCTION flagsmith.hash_pct(a text, b text) … hashes b,a</span>', 'tt-head');
  $('[data-tt-insp]', root).dataset.case = '';
  await runTests();
}
async function repairIt() {
  if (running || !savedDef) return;
  await db.exec(savedDef);
  broken = false;
  paintBreak();
  log('<span class="tt-k">sql</span> the original flagsmith.hash_pct(text, text), restored from pg_get_functiondef', 'tt-head');
  $('[data-tt-insp]', root).dataset.case = '';
  await runTests();
}
function paintBreak() {
  root.dataset.broken = broken ? 'yes' : 'no';
  setChip($('[data-break-state]', root), broken ? 'error' : 'ready', broken ? 'Broken: hash_pct hashes b,a' : 'pgsmith as released');
  $('[data-break]', root).hidden = broken;
  $('[data-repair]', root).hidden = !broken;
}

// ---- fuzz against flagsmith-flag-engine (Python, Pyodide) ----------------------------------------------------------------
const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];
const rid = () => pick(['user', 'u', 'acct', 'device', 'id', '']) + pick(['-', '_', '', '.']) + Math.random().toString(36).slice(2, 2 + 2 + rnd(8));
function walkConditions(rules, out) {
  for (const r of rules || []) {
    for (const c of r.conditions || []) out.push(c);
    walkConditions(r.rules, out);
  }
  return out;
}
function poolFrom(conds) {
  const vals = new Set();
  for (const c of conds) {
    const v = c.value;
    if (Array.isArray(v)) v.forEach((x) => vals.add(x));
    else if (typeof v === 'string') {
      vals.add(v);
      for (const part of v.split(/[,|]/)) vals.add(part.trim());
      if (v.endsWith(':semver')) vals.add(v.slice(0, -7));
      try { const j = JSON.parse(v); if (Array.isArray(j)) j.forEach((x) => vals.add(x)); } catch { /* not JSON */ }
    }
  }
  const out = [];
  for (const v of vals) {
    out.push(v);
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) out.push(Number(v));
  }
  return out;
}
function randomValue(pool) {
  switch (rnd(9)) {
    case 0: return rnd(2) === 0;
    case 1: return null;
    case 2: return rnd(200) - 50;
    case 3: return Math.round((Math.random() * 100 - 20) * 100) / 100;
    case 4: return pick(['', 'pro', 'free', 'a@b.com', '1.2.3', 'True', '007', 'x,y', 'é']);
    default: return pool.length ? pick(pool) : rid();
  }
}
// One new input: a test case's context with a made-up identity and new trait values.
function mutate(c) {
  const ctx = JSON.parse(c.clean).context;
  const conds = Object.values(ctx.segments || {}).flatMap((s) => walkConditions(s.rules, []));
  const pool = poolFrom(conds);
  const props = [...new Set(conds.map((x) => x.property).filter((p) => p && !p.startsWith('$.')))];
  if (!ctx.identity && rnd(3) === 0) return { ctx, id: null, traits: null };
  const id = rnd(5) === 0 && pool.length ? String(pick(pool)) : rid();
  const traits = {};
  for (const k of new Set([...props, ...Object.keys(ctx.identity?.traits || {})])) if (rnd(6)) traits[k] = randomValue(pool);
  ctx.identity = { ...(ctx.identity || {}), identifier: id, key: `${ctx.environment?.key ?? 'env'}_${id}`, traits };
  return { ctx, id, traits };
}

let fuzzing = false;
async function fuzz() {
  if (fuzzing || running) return;
  fuzzing = true;
  setBusy(true);
  const btn = $('[data-fuzz-btn]', root);
  const chip = $('[data-fuzz-state]', root);
  const flog = (h, cls) => { const ol = $('[data-fuzz-log]', root); const li = document.createElement('li'); if (cls) li.className = cls; li.innerHTML = h; ol.append(li); ol.scrollTop = ol.scrollHeight; return li; };
  const counts = { made: 0, agree: 0, differ: 0, skipped: 0 };
  const paint = () => { for (const k in counts) $(`[data-fz="${k}"]`, root).textContent = nf.format(counts[k]); };
  try {
    setChip(chip, 'busy', 'Loading the engine');
    const { loadEngine } = await import('../pyengine.js');
    const t0 = performance.now();
    const eng = await loadEngine((s) => flog(`<span class="tt-k">py</span> ${esc(s)} <span class="tt-t">${ms(performance.now() - t0)}</span>`));
    $('[data-fuzz-ver]', root).textContent = `flagsmith-flag-engine ${eng.version} · Pyodide 0.28.3`;
    await ready;
    if (!cases.length) { setChip(chip, 'busy', 'Fetching cases'); await fetchCases(); }
    setChip(chip, 'busy', 'Comparing');
    const N = 300;
    const t1 = performance.now();
    for (let n = 0; n < N; n++) {
      const ci = rnd(cases.length);
      const c = cases[ci];
      const { ctx, id, traits } = mutate(c);
      const ctxText = JSON.stringify(ctx);
      counts.made++;
      const want = eng.evaluate(ctxText);
      const wantObj = JSON.parse(want);
      const who = id === null ? 'environment flags (no identity)' : `<b>${esc(id)}</b> ${esc(JSON.stringify(traits))}`;
      if (wantObj.skipped) {
        counts.skipped++;
        flog(`<span class="tt-t">skip</span> ${esc(c.name)} · ${who} · ${esc(wantObj.skipped)}`, 'tt-dim');
        continue;
      }
      let differ = null;
      const tiers = [];
      for (const tier of TIERS) {
        let got;
        try {
          got = (await db.query('select flagsmith.evaluate_context($1::json, $2)::text as r', [ctxText, tier === 'compiled'])).rows[0].r;
        } catch (e) {
          if (/no compiled code/.test(e.message)) continue;
          got = JSON.stringify({ error: e.message });
        }
        tiers.push(tier);
        const r = eng.compare(want, got);
        if (!r.equal) { differ = { tier, got, diff: r.diff }; break; }
      }
      if (differ) {
        counts.differ++;
        flog(`<button type="button" class="tt-line" data-fz-case="${counts.made}"><span class="tt-mark tt-bad">✗</span><span class="tt-name">${esc(c.name)} · ${who}</span><span class="tt-t tt-bad">${esc(differ.tier)} differs</span></button>`, 'tt-fail');
        fuzzDiffs[counts.made] = { c, ctxText, want, ...differ };
        inspectFuzz(counts.made);
      } else {
        counts.agree++;
        flog(`<span class="tt-mark tt-ok">✓</span> ${esc(c.name)} · ${who} <span class="tt-t">${tiers.join(' and ')}</span>`);
      }
      if (n % 5 === 4) { paint(); await tick(); }
    }
    paint();
    const total = performance.now() - t1;
    flog(`<span class="tt-k">done</span> ${counts.made} made up · ${counts.agree} agree · ${counts.differ} differ · ${counts.skipped} skipped (the Python engine raised) · ${ms(total)}`, 'tt-head');
    setChip(chip, counts.differ ? 'error' : 'ready', counts.differ ? `${counts.differ} differ` : `${counts.agree} agree`);
    btn.textContent = 'Make up 300 more';
    root.dataset.lastFuzz = JSON.stringify({ ...counts, ms: Math.round(total) });
  } catch (e) {
    setChip(chip, 'error', 'Could not load');
    flog(`<span class="tt-bad">${esc(e.message)}</span>`);
    root.dataset.lastFuzz = JSON.stringify({ error: e.message });
  } finally {
    fuzzing = false;
    setBusy(false);
  }
}
const fuzzDiffs = {};
function inspectFuzz(k) {
  const d = fuzzDiffs[k];
  if (!d) return;
  const box = $('[data-tt-insp]', root);
  box.dataset.case = `fuzz-${k}`;
  let got = d.got; try { got = pretty(JSON.parse(d.got)); } catch { /* error text */ }
  $('[data-tt-insp-title]', root).textContent = `Made-up input #${k}, from ${d.c.name}`;
  box.innerHTML = `
    <p class="tt-ilinks"><button type="button" class="ctl ctl--sm" data-open-sql>Open in the SQL console</button></p>
    <p class="pane-label">What differs (${esc(d.tier)} tier; compared in Python, so 2 and 2.0 count as different)</p>
    <pre class="sql tt-pre tt-bad">${esc(d.diff.join('\n'))}</pre>
    <div class="tt-sides">
      <div><p class="pane-label">pgsmith returned</p><pre class="sql tt-pre">${esc(got)}</pre></div>
      <div><p class="pane-label">flagsmith-flag-engine returned</p><pre class="sql tt-pre">${esc(pretty(JSON.parse(d.want)))}</pre></div>
    </div>
    <p class="pane-label">The input</p>
    <pre class="sql tt-pre tt-ctx">${esc(pretty(JSON.parse(d.ctxText)))}</pre>`;
  $('[data-open-sql]', box).addEventListener('click', () => openInSql(`select jsonb_pretty(flagsmith.evaluate_context(${lit(d.ctxText)}::json, ${d.tier === 'compiled'})::jsonb);`, { run: true }));
}

// ---- markup ------------------------------------------------------------------------------------------------------------
export function mount(el) {
  root = el;
  el.innerHTML = `
  <div class="wrap app-page tt">
    <header class="app-head">
      <p class="t-label">Engine tests</p>
      <h1>Flagsmith's engine tests</h1>
      <p class="t-lead">Flagsmith keeps the cases every SDK engine must pass in <a href="https://github.com/Flagsmith/engine-test-data/tree/${TAG}">engine-test-data</a>. Press Run and this page downloads the 230 cases of ${TAG} from GitHub, through jsDelivr, then evaluates each one twice in the PostgreSQL this page started: with pgsmith's PL/pgSQL interpreter and with its compiled SQL. Click any square to see the case, the query and both answers. If you doubt the run is real, break pgsmith further down and run it again.</p>
    </header>

    <div class="pgw" role="group" aria-label="Engine test results" data-ui data-visual>
      <div class="pgw__bar"><span class="pgw__dots"><i></i><i></i><i></i></span><b>engine-test-data ${TAG}</b><span class="hide-sm">github.com/Flagsmith/engine-test-data</span><span class="pgw__sp"></span><span class="chip" data-tests-state>Not run yet</span></div>
      <div class="tiers">
        <div class="tier"><div class="tier__h"><h3>Interpreter</h3><p class="note">PL/pgSQL, runs every case</p></div><div class="cells" data-cells="interpreter"></div><p class="tally" data-tally="interpreter">0 / 230<small>passed</small></p></div>
        <div class="tier"><div class="tier__h"><h3>Compiled</h3><p class="note">plain SQL the planner can inline</p></div><div class="cells" data-cells="compiled"></div><p class="tally" data-tally="compiled">0 / 211<small>passed</small></p></div>
      </div>
      <div class="pgw__foot"><span class="legend"><span style="--c: var(--p-accent)">passed</span><span style="--c: #50605a">left to the interpreter by design</span><span style="--c: #e59a8a">failed</span></span><span class="pgw__sp" data-tests-time role="status"></span><button class="ctl ctl--go" type="button" data-run-tests-btn data-busy-off>Run the 230 cases</button></div>
    </div>

    <div class="tt-grid">
      <div class="pgw tt-box">
        <div class="pgw__bar"><b>Log</b><span class="hide-sm">every request and every case, as it happens</span></div>
        <ol class="tt-log" data-tt-log role="log" aria-live="off"><li class="tt-dim">Nothing has run yet. Press Run the 230 cases.</li></ol>
      </div>
      <div class="pgw tt-box">
        <div class="pgw__bar"><b data-tt-insp-title>Case</b></div>
        <div class="tt-insp" data-tt-insp><p class="note">Click a square or a line in the log to see that case: the context Flagsmith wrote, the SQL that ran, what pgsmith returned and what Flagsmith expects.</p></div>
      </div>
    </div>

    <div class="pgw tt-panel" data-ui>
      <div class="pgw__bar"><b>Break pgsmith on purpose</b><span class="pgw__sp"></span><span class="chip" data-break-state data-state="ready">pgsmith as released</span></div>
      <div class="tt-panel__body">
        <div class="tt-panel__text">
          <p>The button runs this SQL in the database. It replaces <code>flagsmith.hash_pct(text, text)</code> with a version that hashes the two ids in the wrong order. Every percentage split and multivariate weight goes through that function, so about a third of the cases should fail on both tiers.</p>
          <p class="note">Repair runs the original definition again. It was saved with <code>pg_get_functiondef</code> before the change. While pgsmith is broken, the other pages get the wrong answers too.</p>
          <p class="tt-btns"><button class="ctl" type="button" data-break data-busy-off>Break it and run the cases</button><button class="ctl ctl--go" type="button" data-repair data-busy-off hidden>Repair it and run the cases</button></p>
        </div>
        <pre class="sql tt-pre">${hl(SABOTAGE)}</pre>
      </div>
    </div>

    <div class="pgw tt-panel" data-ui>
      <div class="pgw__bar"><b>Compare with Flagsmith's own engine</b><span class="hide-sm" data-fuzz-ver>flagsmith-flag-engine 11.1.2 · Pyodide 0.28.3</span><span class="pgw__sp"></span><span class="chip" data-fuzz-state data-state="ready">Not loaded</span></div>
      <div class="tt-panel__body">
        <div class="tt-panel__text">
          <p>The 230 cases have fixed answers. This check makes up new inputs. It takes a random case, gives it a made-up identity and new trait values (drawn from that case's own conditions, plus numbers, booleans, null and odd strings), and asks two engines for the answer.</p>
          <p>One engine is Flagsmith's Python engine, <code>flagsmith-flag-engine</code> 11.1.2, installed from PyPI into Pyodide (CPython compiled to WebAssembly, about 12 MB on first use). The other is pgsmith, on both tiers. Every flag's enabled state, value, variant, reason and metadata must match, and so must the segments. The comparison runs in Python, so 2 and 2.0 count as different, the same strict check pgsmith's CI fuzzer uses.</p>
          <dl class="tt-counts">
            <div><dt>made up</dt><dd data-fz="made">0</dd></div>
            <div><dt>agree</dt><dd data-fz="agree">0</dd></div>
            <div><dt>differ</dt><dd data-fz="differ">0</dd></div>
            <div><dt>skipped</dt><dd data-fz="skipped">0</dd></div>
          </dl>
          <p class="tt-btns"><button class="ctl ctl--go" type="button" data-fuzz-btn data-busy-off>Make up 300 inputs and compare</button></p>
        </div>
        <ol class="tt-log tt-log--fuzz" data-fuzz-log role="log" aria-live="off"><li class="tt-dim">Skipped means Flagsmith's engine itself raised on the input, so there is no answer to compare.</li></ol>
      </div>
    </div>
  </div>`;

  $('[data-run-tests-btn]', el).addEventListener('click', runTests);
  $('[data-break]', el).addEventListener('click', breakIt);
  $('[data-repair]', el).addEventListener('click', repairIt);
  $('[data-fuzz-btn]', el).addEventListener('click', fuzz);
  el.addEventListener('click', (e) => {
    const cell = e.target.closest('.cells [data-case]');
    if (cell) { inspect(Number(cell.dataset.case), cell.dataset.tier); return; }
    const line = e.target.closest('.tt-line[data-case]');
    if (line) { inspect(Number(line.dataset.case)); return; }
    const fz = e.target.closest('[data-fz-case]');
    if (fz) inspectFuzz(Number(fz.dataset.fzCase));
  });
  $$cells(el);
}
function $$cells(el) {
  // empty walls before the first run, so the page has its shape
  for (const tier of TIERS) $(`[data-cells="${tier}"]`, el).innerHTML = '<i></i>'.repeat(tier === 'compiled' ? 230 : 230);
}

// #/tests?run=1 starts the run on arrival
export function show(params) {
  if (params?.get('run') === '1' && !running && !$('[data-tests-state]', root).dataset.state) runTests();
}
