// Rollouts: FlagShift plans a change to the quarter_rollout split over every user before it ships.
import { db, ready, $, esc, ms, nf, hl, show as fmt, openInSql } from '../db.js';

let root;
let timer;
let seq = 0;


export function mount(el) {
  root = el;
  el.innerHTML = `<div class="wrap app-page">
    <header class="app-head">
      <p class="t-label">Rollouts</p>
      <h1>See who a rollout moves before you ship it</h1>
      <p class="t-lead">In Production the <code>quarter_rollout</code> segment is a 25% split, and it turns on <code>dark_mode</code> and serves <code>new_checkout</code> v2. Drag the split. FlagShift loads your change as a candidate configuration that is never served, evaluates both versions for all 10,000 users in <code>app.users</code>, and counts who would see something different.</p>
    </header>
    <div class="pgw frame-app">
      <div class="pgw__bar"><span class="pgw__dots"><i></i><i></i><i></i></span><b>flagshift plan</b><span class="hide-sm">production · app.users</span><span class="pgw__sp"></span><span class="note" data-time></span></div>
      <div class="pgw__body">
        <div class="pgw__side">
          <div class="fld"><label for="r-pct">quarter_rollout split, per cent of users</label>
            <div class="range"><input id="r-pct" type="range" min="0" max="100" step="5" value="50"><output for="r-pct" data-pct>50%</output></div></div>
          <p class="note">Live in Production: 25%. At 25% nothing changes, which is a quick way to check the plan itself.</p>
          <button class="ctl" type="button" data-open>Open this plan in the SQL console</button>
        </div>
        <div class="pgw__main">
          <pre class="sql" data-sql></pre>
          <table class="res" data-result><thead><tr><th>feature</th><th>users who change</th><th>turned on</th><th>turned off</th></tr></thead><tbody></tbody></table>
          <p class="pane-label">Some of the users who would change</p>
          <table class="res" data-diff><thead><tr><th>feature</th><th>change</th><th>users</th><th>for example</th></tr></thead><tbody></tbody></table>
        </div>
      </div>
    </div>
  </div>`;
  const slider = $('#r-pct', el);
  slider.addEventListener('input', () => {
    $('[data-pct]', el).textContent = `${slider.value}%`;
    clearTimeout(timer);
    timer = setTimeout(run, 220);
  });
  $('[data-open]', el).addEventListener('click', () => openInSql(planSql(lastSid ?? 'NULL'), { run: false }));
}

let lastSid = null;
const planSql = (sid) => `-- the candidate configuration ${sid} was loaded with flagsmith.load_candidate()\nselect feature, users_changed, turned_on, turned_off\nfrom flagsmith.plan('production', ${sid}, 'app.users')\norder by users_changed desc;\n\nselect feature, from_enabled, to_enabled, from_value, to_value, users, sample_identities[1:3]\nfrom flagsmith.plan_diff('production', ${sid}, 'app.users')\nwhere changed\norder by users desc;`;

function setSplit(rules, pct) {
  for (const r of rules || []) {
    for (const c of r.conditions || []) if (c.operator === 'PERCENTAGE_SPLIT') c.value = String(pct);
    setSplit(r.rules, pct);
  }
}
const state = (en, v) => (en ? `on${v === null || v === undefined || v === '' ? '' : ` (${fmt(v)})`}` : 'off');

async function run() {
  await ready;
  const my = ++seq;
  const pct = $('#r-pct', root).value;
  // read the live configuration every time: the SQL console can change Production (apply_context, pin)
  const live = (await db.query("select env_key, context::text as ctx, identity_overrides::text as io from flagsmith.live_context('production')")).rows[0];
  const ctx = JSON.parse(live.ctx);
  const seg = Object.values(ctx.segments).find((s) => s.name === 'quarter_rollout');
  setSplit(seg.rules, pct);
  $('[data-time]', root).textContent = 'planning';
  const t = performance.now();
  const sid = (await db.query('select flagsmith.load_candidate($1::json, $2, $3::json) as sid', [JSON.stringify(ctx), live.env_key, live.io])).rows[0].sid;
  const p = await db.query("select feature, users_changed, turned_on, turned_off from flagsmith.plan('production', $1, 'app.users') order by users_changed desc, feature", [sid]);
  const took = performance.now() - t;
  const d = await db.query("select feature, from_enabled, to_enabled, from_value, to_value, users, sample_identities from flagsmith.plan_diff('production', $1, 'app.users') where changed order by users desc, feature limit 8", [sid]);
  if (my !== seq) return;
  lastSid = sid;
  $('[data-sql]', root).innerHTML = hl(`select feature, users_changed, turned_on, turned_off\nfrom flagsmith.plan('production', ${sid}, 'app.users');`);
  $('[data-result] tbody', root).innerHTML = p.rows.map((r) => {
    const n = Number(r.users_changed);
    return `<tr><td>${esc(r.feature)}</td><td><span class="bar-cell"><span>${nf.format(n)}</span><i style="width:${(n / 10000) * 100}%"></i></span></td>`
      + `<td class="${Number(r.turned_on) ? 'on' : 'off'}">${nf.format(Number(r.turned_on))}</td><td class="off">${nf.format(Number(r.turned_off))}</td></tr>`;
  }).join('');
  $('[data-diff] tbody', root).innerHTML = d.rows.length
    ? d.rows.map((r) => `<tr><td>${esc(r.feature)}</td><td>${esc(state(r.from_enabled, r.from_value))} → ${esc(state(r.to_enabled, r.to_value))}</td>`
      + `<td>${nf.format(Number(r.users))}</td><td>${(r.sample_identities || []).slice(0, 3).map((x) => `<code>${esc(x)}</code>`).join(', ')}</td></tr>`).join('')
    : '<tr><td colspan="4" class="off">Nobody changes at this split.</td></tr>';
  $('[data-time]', root).textContent = `10,000 users, two configurations, ${ms(took)}`;
}

export function show() {
  $('[data-pct]', root).textContent = `${$('#r-pct', root).value}%`;
  run();
}
