// SQL console: anything typed here runs in the PGlite database this page started, with pgsmith 0.1.0 installed.
import { db, ready, onBoot, $, $$, esc, ms, nf, setChip, decodeQ, encodeQ } from '../db.js';
import { EXAMPLES, FUNCTIONS, DEFAULT_SQL } from '../examples.js';

const ROW_CAP = 500;
let root;
let editor;
let running = false;
let releaseTab = false;

const cell = (v) => {
  if (v === null || v === undefined) return '<td class="sqlc__null">null</td>';
  if (typeof v === 'bigint') return `<td class="sqlc__num">${v.toString()}</td>`;
  if (typeof v === 'number') return `<td class="sqlc__num">${v}</td>`;
  if (typeof v === 'boolean') return `<td class="${v ? 'on' : 'off'}">${v}</td>`;
  if (v instanceof Date) return `<td>${esc(v.toISOString())}</td>`;
  if (typeof v === 'string') return `<td${v.includes('\n') ? ' class="sqlc__pre"' : ''}>${esc(v)}</td>`;
  if (v instanceof Uint8Array) return `<td>\\x${[...v].map((b) => b.toString(16).padStart(2, '0')).join('')}</td>`;
  let s;
  try { s = JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)); } catch { s = String(v); }
  return `<td>${esc(s)}</td>`;
};

function table(res) {
  const rows = res.rows.slice(0, ROW_CAP);
  const head = res.fields.map((f) => `<th>${esc(f.name)}</th>`).join('');
  const body = rows.map((r) => `<tr>${res.fields.map((f) => cell(r[f.name])).join('')}</tr>`).join('');
  return `<div class="sqlc__scroll"><table class="res sqlc__res"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// Postgres-style error text, with the line the error points at when Postgres gives a position.
function errorBlock(e, sql) {
  const lines = [`ERROR:  ${e.message}`];
  if (e.code) lines.push(`SQLSTATE: ${e.code}`);
  if (e.detail) lines.push(`DETAIL:  ${e.detail}`);
  if (e.hint) lines.push(`HINT:  ${e.hint}`);
  if (e.where) lines.push(`CONTEXT:  ${e.where}`);
  const pos = Number(e.position);
  if (pos > 0) {
    const before = sql.slice(0, pos - 1).split('\n');
    const line = before.length;
    const col = before[before.length - 1].length + 1;
    const text = sql.split('\n')[line - 1] ?? '';
    lines.push(`LINE ${line}: ${text}`);
    lines.push(`${' '.repeat(`LINE ${line}: `.length + col - 1)}^`);
  }
  return `<pre class="sqlc__err" role="alert">${esc(lines.join('\n'))}</pre>`;
}

function render(results, notices, took, sql) {
  const out = [];
  if (notices.length) {
    out.push(`<pre class="sqlc__notice">${esc(notices.map((n) => `${n.severity || 'NOTICE'}:  ${n.message}`).join('\n'))}</pre>`);
  }
  let quiet = [];
  const flushQuiet = () => {
    if (!quiet.length) return;
    const label = quiet.length === 1 ? `Statement ${quiet[0]}` : `Statements ${quiet[0]} to ${quiet[quiet.length - 1]}`;
    out.push(`<p class="sqlc__meta">${label}: done, no rows returned</p>`);
    quiet = [];
  };
  let prevAffected = 0;
  results.forEach((r, i) => {
    const n = i + 1;
    if (r.fields.length) {
      flushQuiet();
      const total = r.rows.length;
      const capped = total > ROW_CAP ? `, showing the first ${nf.format(ROW_CAP)}` : '';
      out.push(`<p class="sqlc__meta">Statement ${n}: ${nf.format(total)} ${total === 1 ? 'row' : 'rows'}${capped}</p>`);
      out.push(table(r));
    } else if (r.affectedRows && r.affectedRows !== prevAffected) {
      flushQuiet();
      out.push(`<p class="sqlc__meta">Statement ${n}: ${nf.format(r.affectedRows)} ${r.affectedRows === 1 ? 'row' : 'rows'} affected</p>`);
    } else {
      quiet.push(n);
    }
    prevAffected = r.affectedRows || 0;
  });
  flushQuiet();
  if (!results.length) out.push('<p class="sqlc__meta">Nothing to run.</p>');
  $('[data-sql-out]', root).innerHTML = out.join('');
  $('[data-sql-time]', root).textContent = `${results.length} ${results.length === 1 ? 'statement' : 'statements'} in ${ms(took)}`;
}

async function checkRole() {
  const note = $('[data-sql-role]', root);
  try {
    const r = await db.query('select current_user as u');
    const u = r.rows[0].u;
    note.hidden = u === 'postgres';
    if (!note.hidden) $('[data-sql-role-name]', root).textContent = u;
  } catch { note.hidden = true; }
}

async function run() {
  if (running) return;
  const sql = editor.value;
  if (!sql.trim()) return;
  running = true;
  const btn = $('[data-sql-run]', root);
  btn.disabled = true;
  const status = $('[data-sql-time]', root);
  status.textContent = db ? 'Running' : 'Waiting for PostgreSQL to start';
  const notices = [];
  try {
    await ready;
    status.textContent = 'Running';
    const t = performance.now();
    let results;
    try {
      results = await db.exec(sql, { onNotice: (n) => notices.push(n) });
    } catch (e) {
      const took = performance.now() - t;
      const notes = notices.length ? `<pre class="sqlc__notice">${esc(notices.map((n) => `${n.severity || 'NOTICE'}:  ${n.message}`).join('\n'))}</pre>` : '';
      $('[data-sql-out]', root).innerHTML = notes + errorBlock(e, sql)
        + '<p class="sqlc__meta">Postgres runs a query string with several statements as one transaction, so nothing from this run was kept.</p>';
      status.textContent = `Failed after ${ms(took)}`;
      return;
    }
    render(results, notices, performance.now() - t, sql);
  } catch (e) {
    $('[data-sql-out]', root).innerHTML = `<pre class="sqlc__err" role="alert">${esc(e.message)}</pre>`;
    status.textContent = 'PostgreSQL did not start';
  } finally {
    running = false;
    btn.disabled = false;
    if (db) { checkRole(); loadSchema(); }
  }
}

function setSql(sql, why = '') {
  editor.value = sql;
  const w = $('[data-sql-why]', root);
  w.textContent = why;
  w.hidden = !why;
}

async function copyLink() {
  const url = `${location.origin}${location.pathname}#/sql?q=${encodeQ(editor.value)}`;
  const note = $('[data-sql-copied]', root);
  try {
    await navigator.clipboard.writeText(url);
    note.textContent = 'Link copied';
  } catch {
    window.prompt('Copy this link', url);
    note.textContent = '';
  }
  setTimeout(() => { note.textContent = ''; }, 2500);
}

let schemaSeq = 0;
async function loadSchema() {
  const seq = ++schemaSeq;
  try {
    await ready;
    const t = await db.query(`select n.nspname as schema, c.relname as name, c.relkind as kind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'v', 'm', 'p')
        and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
        and n.nspname not like 'pg_temp%'
      order by n.nspname = 'flagsmith', n.nspname, c.relname`);
    const counts = {};
    for (const r of t.rows) {
      if (r.schema === 'flagsmith' || r.kind !== 'r') continue;
      try {
        const c = await db.query(`select count(*)::int as n from ${JSON.stringify(r.schema)}.${JSON.stringify(r.name)}`);
        counts[`${r.schema}.${r.name}`] = c.rows[0].n;
      } catch { /* a policy or a revoked grant can hide a table */ }
    }
    if (seq !== schemaSeq) return;
    $('[data-sql-tables]', root).innerHTML = t.rows.map((r) => {
      const q = `${r.schema}.${r.name}`;
      const n = counts[q];
      return `<li><button type="button" class="sqlc__item" data-table="${esc(q)}"><span>${esc(q)}</span>`
        + `${n === undefined ? '' : `<span class="sqlc__count">${nf.format(n)}</span>`}</button></li>`;
    }).join('');
  } catch (e) {
    if (seq === schemaSeq) $('[data-sql-tables]', root).innerHTML = `<li class="note">${esc(e.message)}</li>`;
  }
}

function markup() {
  const groups = [...new Set(EXAMPLES.map((e) => e.group))];
  const examples = groups.map((g) => `<div class="sqlc__group"><p class="pane-label">${esc(g)}</p><ul>`
    + EXAMPLES.map((e, i) => (e.group === g ? `<li><button type="button" class="sqlc__item" data-example="${i}">${esc(e.title)}</button></li>` : '')).join('')
    + '</ul></div>').join('');
  const fns = FUNCTIONS.map(([name], i) => `<li><button type="button" class="sqlc__fn" data-fn="${i}">${esc(name)}</button></li>`).join('');
  return `<div class="wrap app-page">
  <header class="app-head">
    <p class="t-label">pgsmith 0.1.0 on PostgreSQL 19</p>
    <h1>SQL console</h1>
    <p class="t-lead">When this page opened it started PostgreSQL 19 (PGlite, compiled to WebAssembly) and installed the pgsmith 0.1.0 release, with two Flagsmith environments and 10,000 made-up users in <code>app.users</code>. Anything you type runs in that database. It is single-user and lives only as long as this page.</p>
  </header>
  <div class="pgw sqlc" data-ui>
    <div class="pgw__bar"><span class="pgw__dots"><i></i><i></i><i></i></span><b>psql</b><span class="hide-sm">postgres@pglite · pgsmith 0.1.0</span><span class="pgw__sp"></span><span class="chip" data-sql-state data-state="busy">Starting</span></div>
    <div class="pgw__body pgw__body--wide sqlc__body">
      <aside class="pgw__side sqlc__side" aria-label="Examples and schema">
        <div class="sqlc__examples">${examples}</div>
        <div class="sqlc__group"><p class="pane-label">Tables</p><ul data-sql-tables><li class="note">Waiting for PostgreSQL</li></ul></div>
        <div class="sqlc__group"><p class="pane-label">Functions in flagsmith</p><ul class="sqlc__fns">${fns}</ul></div>
      </aside>
      <div class="pgw__main sqlc__main">
        <p class="note sqlc__why" data-sql-why hidden></p>
        <label class="sqlc__label" for="sqlc-editor">Query</label>
        <textarea id="sqlc-editor" class="sqlc__editor" spellcheck="false" autocomplete="off" autocapitalize="off" rows="10" aria-describedby="sqlc-keys"></textarea>
        <div class="sqlc__tools">
          <button type="button" class="btn btn--primary sqlc__run" data-sql-run>Run</button>
          <button type="button" class="ctl" data-sql-copy>Copy link</button>
          <button type="button" class="ctl" data-sql-clear>Clear</button>
          <span class="note" id="sqlc-keys">Ctrl+Enter or ⌘+Enter runs. Tab indents; press Esc, then Tab, to leave the editor.</span>
          <span class="pgw__sp"></span>
          <span class="note" data-sql-copied role="status"></span>
          <span class="note sqlc__time" data-sql-time role="status"></span>
        </div>
        <p class="sqlc__role" data-sql-role hidden>This session is now running as role <code data-sql-role-name></code>, and every page shares it. <button type="button" class="ctl" data-sql-reset-role>Reset role</button></p>
        <div class="sqlc__out" data-sql-out aria-live="polite"><p class="sqlc__meta">Results appear here.</p></div>
      </div>
    </div>
  </div>
</div>`;
}

export function mount(el) {
  root = el;
  el.innerHTML = markup();
  editor = $('#sqlc-editor', el);
  setSql(DEFAULT_SQL);

  onBoot((b) => {
    const chip = $('[data-sql-state]', el);
    if (b.state === 'ready') setChip(chip, 'ready', 'Ready');
    else if (b.state === 'error') setChip(chip, 'error', 'Stopped');
    else setChip(chip, 'busy', 'Starting');
  });
  loadSchema();
  // Show a result on arrival: run the default query once PostgreSQL is up, unless a link brought other SQL.
  ready.then(() => { if (editor.value === DEFAULT_SQL && !running) run(); }).catch(() => {});

  editor.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); return; }
    if (e.key === 'Escape') { releaseTab = true; return; }
    if (e.key === 'Tab' && !e.shiftKey && !releaseTab) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: t } = editor;
      editor.setRangeText('  ', s, t, 'end');
      return;
    }
    releaseTab = false;
  });
  editor.addEventListener('blur', () => { releaseTab = false; });

  $('[data-sql-run]', el).addEventListener('click', run);
  $('[data-sql-copy]', el).addEventListener('click', copyLink);
  $('[data-sql-clear]', el).addEventListener('click', () => { setSql(''); editor.focus(); });
  $('[data-sql-reset-role]', el).addEventListener('click', async () => {
    await ready;
    await db.exec('reset role');
    checkRole();
  });
  el.addEventListener('click', (e) => {
    const ex = e.target.closest('[data-example]');
    if (ex) {
      const x = EXAMPLES[Number(ex.dataset.example)];
      $$('[data-example]', el).forEach((b) => b.removeAttribute('aria-current'));
      ex.setAttribute('aria-current', 'true');
      setSql(x.sql, x.why);
      run();
      return;
    }
    const tb = e.target.closest('[data-table]');
    if (tb) { setSql(`select * from ${tb.dataset.table} limit 50;`); run(); return; }
    const fn = e.target.closest('[data-fn]');
    if (fn) { setSql(FUNCTIONS[Number(fn.dataset.fn)][1]); editor.focus(); }
  });
}

export function show(params) {
  if (!root) return;
  const q = params?.get('q');
  if (q) {
    const sql = decodeQ(q);
    if (sql !== null) {
      $$('[data-example]', root).forEach((b) => b.removeAttribute('aria-current'));
      setSql(sql);
      if (params.get('run') === '1') run();
    }
  }
}
