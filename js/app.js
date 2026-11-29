// The playground's router and its Home page. Pages are views of one app (hash routes), so the database in js/db.js
// boots once and every page shares it.
import { ready, onBoot, boot, BOOT_STEPS, $, $$, esc, ms, show, nf, setChip } from './db.js';

// ---- the boot list, in the hero window and in the nav pill ------------------------------------------------------------
onBoot((b) => {
  for (const list of $$('[data-boot-list]')) {
    list.innerHTML = BOOT_STEPS.map((s) => {
      const st = b.steps[s.id];
      const attr = st?.state === 'done' ? ' data-done' : st?.state === 'busy' ? ' data-active' : '';
      return `<li${attr}>${esc(s.label)}<time>${st?.ms ? ms(st.ms) : ''}</time></li>`;
    }).join('');
  }
  const label = b.state === 'ready' ? 'Postgres ready' : b.state === 'error' ? 'Postgres stopped' : 'Starting Postgres';
  for (const chip of $$('[data-boot-state]')) setChip(chip, b.state, chip.closest('.dbpill') ? label : b.state === 'ready' ? 'Ready' : b.state === 'error' ? 'Stopped' : 'Starting');
  const note = $('[data-boot-note]');
  if (note) note.textContent = b.state === 'ready' ? `Ready in ${ms(b.total)}. Everything since runs in this page; reload to start over.` : b.error || '';
  if (b.state === 'ready') {
    $('[data-fact="version"]').textContent = `${b.version.split(' on ')[0]}, compiled to 32-bit WebAssembly. Ready ${ms(b.total)} after the page opened.`;
    $('[data-fact="ext"]').innerHTML = `<a href="https://github.com/SriPrarabdha/pgsmith/releases/tag/v0.1.0">The 0.1.0 release file</a> (${nf.format(Math.round(b.bytes / 1024))} KB, sha256 <code>${b.sha256.slice(0, 16)}…</code>), unchanged apart from two lines that only work inside CREATE EXTENSION. It installed in ${ms(b.steps.ext.ms)}.`;
  }
  if (b.state === 'error') $('[data-hero-result] tbody').innerHTML = `<tr><td colspan="4" class="off">${esc(b.error)}</td></tr>`;
});

ready.then(async (db) => {
  const t = performance.now();
  const r = await db.query(`select feature, enabled, value, reason from flagsmith.flags('user42', '{"plan": "pro"}')`);
  $('[data-hero-result] tbody').innerHTML = r.rows.map((f) => `<tr><td>${esc(f.feature)}</td><td class="${f.enabled ? 'on' : 'off'}">${f.enabled ? 'on' : 'off'}</td>`
    + `<td>${esc(show(f.value))}</td><td>${esc(f.reason)}</td></tr>`).join('');
  $('[data-hero-time]').textContent = `${r.rows.length} rows in ${ms(performance.now() - t)}, from the PostgreSQL this page started`;
}).catch(() => {});

// ---- routes ---------------------------------------------------------------------------------------------------------
const VIEWS = {
  sql: { load: () => import('./views/sql.js'), title: 'SQL console' },
  tests: { load: () => import('./views/tests.js'), title: 'Engine tests' },
  flags: { load: () => import('./views/flags.js'), title: 'Flags' },
  rollouts: { load: () => import('./views/rollouts.js'), title: 'Rollouts' },
  flagsmith: { load: () => import('./views/flagsmith.js'), title: 'Flagsmith' },
};
// links from the one-page version of the playground
const OLD = { tests: 'tests', flags: 'flags', rollout: 'rollouts', import: 'flagsmith' };
const mounted = {};
let current = null;

async function route() {
  let h = location.hash.replace(/^#/, '');
  if (OLD[h]) { location.replace(`#/${OLD[h]}`); return; }
  if (!h.startsWith('/')) h = '/'; // in-page anchors (#install, #main) belong to Home
  const [path, qs] = h.slice(1).split('?');
  const name = VIEWS[path] ? path : 'home';
  const changed = name !== current;
  current = name;
  for (const el of $$('[data-view]')) el.hidden = el.dataset.view !== name;
  for (const a of $$('[data-route]')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  document.title = name === 'home' ? 'pgsmith playground' : `${VIEWS[name].title} · pgsmith playground`;
  document.documentElement.dataset.page = name;
  $('.nav')?.classList.remove('is-open');
  $('[data-db-pill]')?.removeAttribute('open');
  const anchor = location.hash.startsWith('#/') ? null : document.getElementById(location.hash.slice(1));
  if (name === 'home') {
    if (anchor) anchor.scrollIntoView(); else if (changed) window.scrollTo(0, 0);
    return;
  }
  if (changed) window.scrollTo(0, 0);
  const el = $(`[data-view="${name}"]`);
  try {
    const m = await VIEWS[name].load();
    if (!mounted[name]) { mounted[name] = true; m.mount(el); }
    m.show?.(new URLSearchParams(qs || ''));
  } catch (e) {
    console.error(e);
    el.innerHTML = `<div class="wrap app-page"><p class="note">This page failed to load: ${esc(e.message)}</p></div>`;
  }
}
window.addEventListener('hashchange', route);
route();
