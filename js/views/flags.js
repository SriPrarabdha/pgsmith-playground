// Flags: one identity, every feature, with the engine's reason, and the segments it is in.
import { db, ready, $, esc, ms, show as fmt, lit, hl, openInSql } from '../db.js';

let root;
let timer;
let seq = 0;

export function mount(el) {
  root = el;
  el.innerHTML = `<div class="wrap app-page">
    <header class="app-head">
      <p class="t-label">Flags</p>
      <h1>Flags for one identity</h1>
      <p class="t-lead">Pick an environment and type an identifier with its traits. Each change reruns <code>flagsmith.get_flags()</code> and <code>flagsmith.get_segments()</code> and shows the reason Flagsmith’s engine gives for each answer.</p>
    </header>
    <div class="pgw frame-app">
      <div class="pgw__bar"><span class="pgw__dots"><i></i><i></i><i></i></span><b>get_flags</b><span class="hide-sm">one identity, every feature</span><span class="pgw__sp"></span><span class="note" data-time></span></div>
      <div class="pgw__body">
        <form class="pgw__side" data-form>
          <div class="fld"><label for="f-env">Environment</label><select id="f-env" name="env"></select></div>
          <div class="fld"><label for="f-id">Identifier</label><input id="f-id" name="identifier" value="user42" autocomplete="off" spellcheck="false"></div>
          <div class="fld"><label for="f-traits">Traits, as JSON</label><textarea id="f-traits" name="traits" spellcheck="false">{"plan": "enterprise", "country": "IN", "device": "ios"}</textarea></div>
          <button class="ctl" type="button" data-random>Use a random user from app.users</button>
          <p class="note" data-error role="status"></p>
        </form>
        <div class="pgw__main">
          <pre class="sql" data-sql></pre>
          <table class="res" data-result><thead><tr><th>feature</th><th>enabled</th><th>value</th><th>reason</th></tr></thead><tbody></tbody></table>
          <p class="pane-label">Segments this identity is in</p>
          <p class="note" data-segments>None yet.</p>
          <div><button class="ctl" type="button" data-open>Open this query in the SQL console</button></div>
        </div>
      </div>
    </div>
  </div>`;
  const form = $('[data-form]', el);
  form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  form.addEventListener('submit', (e) => e.preventDefault());
  $('[data-random]', el).addEventListener('click', async () => {
    await ready;
    const r = (await db.query('select identifier, traits::text as traits from app.users order by random() limit 1')).rows[0];
    form.identifier.value = r.identifier;
    form.traits.value = JSON.stringify(JSON.parse(r.traits), null, 1).replace(/\n\s*/g, ' ');
    run();
  });
  $('[data-open]', el).addEventListener('click', () => openInSql(currentSql()));
  window.addEventListener('pgsmith:environments', () => envs());
}

function currentSql() {
  const f = $('[data-form]', root);
  return `-- every flag for one identity, with the engine's reason\nselect feature, enabled, value, reason\nfrom flagsmith.get_flags(${lit(f.identifier.value)}, ${lit(f.traits.value.trim() || '{}')}, ${lit(f.env.value)});\n\n-- the segments it is in\nselect * from flagsmith.get_segments(${lit(f.identifier.value)}, ${lit(f.traits.value.trim() || '{}')}, ${lit(f.env.value)});`;
}

async function envs() {
  await ready;
  const sel = $('[data-form]', root).env;
  const keep = sel.value;
  const rows = (await db.query('select env_key, name, alias from flagsmith.environments() order by is_default desc, name')).rows;
  sel.innerHTML = rows.map((e) => `<option value="${esc(e.alias || e.env_key)}">${esc(e.name || e.env_key)}${e.alias ? ` (${esc(e.alias)})` : ''}</option>`).join('');
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

async function run() {
  await ready;
  const my = ++seq;
  const f = $('[data-form]', root);
  const err = $('[data-error]', root);
  const traits = f.traits.value.trim() || '{}';
  try {
    const o = JSON.parse(traits);
    if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new Error();
  } catch {
    err.textContent = 'Write the traits as a JSON object, like {"plan": "pro"}.';
    return;
  }
  err.textContent = '';
  $('[data-sql]', root).innerHTML = hl(`select feature, enabled, value, reason\nfrom flagsmith.get_flags(${lit(f.identifier.value)}, ${lit(traits)}, ${lit(f.env.value)});`);
  const t = performance.now();
  try {
    // the traits text goes to Postgres untouched, so 1.0 stays a float as Flagsmith's SDKs send it
    const r = await db.query('select feature, enabled, value, reason from flagsmith.get_flags($1, $2::jsonb, $3)', [f.identifier.value, traits, f.env.value]);
    const took = performance.now() - t;
    const s = await db.query('select * from flagsmith.get_segments($1, $2::jsonb, $3)', [f.identifier.value, traits, f.env.value]);
    if (my !== seq) return;
    $('[data-result] tbody', root).innerHTML = r.rows.map((x) => `<tr><td>${esc(x.feature)}</td><td class="${x.enabled ? 'on' : 'off'}">${x.enabled ? 'on' : 'off'}</td>`
      + `<td>${esc(fmt(x.value))}</td><td>${esc(x.reason)}</td></tr>`).join('');
    const names = s.rows.map((x) => x.name ?? x.segment ?? Object.values(x)[0]);
    $('[data-segments]', root).innerHTML = names.length ? names.map((n) => `<code>${esc(n)}</code>`).join(', ') : 'None. Only the environment defaults apply.';
    $('[data-time]', root).textContent = `get_flags ${ms(took)}`;
  } catch (e) {
    err.textContent = e.message;
  }
}

export async function show() {
  await envs();
  run();
}
