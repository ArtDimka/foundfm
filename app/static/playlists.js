/* FoundFM playlists (edit mode): pick a builder, adjust its rules, build a preview, save it to Spotify.
   Talks to /api/admin/playlists*. Needs admin.js (post, toast, busy, modal). */
(() => {
'use strict';
const F = window.FFM, A = window.FFM_ADMIN;
const { esc, fmt } = F;
const $ = (s, el = document) => el.querySelector(s);
const DAY = 86400;
let OV = null, poll = null;

const when = ts => ts ? new Date(ts * 1000).toLocaleString('en-GB', { timeZone: F.tz(), day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const ymd = ts => ts ? new Date(ts * 1000).toISOString().slice(0, 10) : '';
const list = v => (v || []).join(', ');

/* ---------------------------------------------------------------- the rule form */
// [key, label, kind, modes, hint]  kind: n = number, d = date, s = comma list, sel:<opts>, chk
const FIELDS = [
  ['days', 'Last N days', 'n', 'hd', 'Period, counted back from your last scrobble'],
  ['from', 'From', 'd', 'hd', ''],
  ['to', 'To', 'd', 'hd', ''],
  ['min_plays', 'Min plays', 'n', 'h', 'In the period'],
  ['max_plays', 'Max plays', 'n', 'h', 'In the period'],
  ['not_played_days', 'Not played for (days)', 'n', 'h', 'Last play at least this long ago'],
  ['genres', 'Genres', 's', 'hd', 'Comma-separated; any of them'],
  ['exclude_genres', 'Leave out genres', 's', 'hd', ''],
  ['artists', 'Only artists', 's', 'hd', 'Discover: use them as the seeds'],
  ['exclude_artists', 'Leave out artists', 's', 'hd', ''],
  ['size', 'Tracks', 'n', 'hd', 'Up to 100'],
  ['per_artist', 'Per artist (max)', 'n', 'hd', ''],
  ['per_genre', 'Per genre (max)', 'n', 'hd', ''],
  ['sort', 'Order', 'sel:plays,recent,oldest,shuffle', 'h', ''],
  ['seeds', 'Seed artists', 'n', 'd', 'Your top 10 always, the rest drawn at random'],
  ['per_seed', 'Per seed (max)', 'n', 'd', 'New artists found through one seed'],
  ['min_fans', 'Min Deezer fans', 'n', 'd', 'Skips empty profiles'],
  ['max_fans', 'Max Deezer fans', 'n', 'd', 'Only small artists'],
  ['hops', 'Similarity steps', 'sel:1,2', 'd', '2 reaches further, smaller artists'],
  ['no_repeat_weeks', 'No repeat (weeks)', 'n', 'd', 'Artists saved recently are left out'],
  ['avoid_builders', 'Not in playlists', 's', 'd', 'Builder names, e.g. new-artists'],
  ['public', 'Public playlist', 'chk', 'hd', ''],
];

function field([k, label, kind, modes, hint], r) {
  const v = r[k];
  const cls = `pl-f ${modes === 'h' ? 'pl-h' : modes === 'd' ? 'pl-d' : ''}`;
  const id = `plf-${k}`;
  let input;
  if (kind === 'chk') return `<label class="${cls} chk"><input type="checkbox" id="${id}" data-k="${k}" ${v ? 'checked' : ''}> ${esc(label)}</label>`;
  if (kind.startsWith('sel:')) input = `<select id="${id}" data-k="${k}">${kind.slice(4).split(',').map(o => `<option ${String(v) === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  else if (kind === 'd') input = `<input type="date" id="${id}" data-k="${k}" value="${ymd(v)}">`;
  else if (kind === 's') input = `<input type="text" id="${id}" data-k="${k}" value="${esc(list(v))}" autocomplete="off">`;
  else input = `<input type="number" min="0" inputmode="numeric" id="${id}" data-k="${k}" value="${v ?? ''}">`;
  return `<label class="${cls}" for="${id}"><span>${esc(label)}</span>${input}${hint ? `<i>${esc(hint)}</i>` : ''}</label>`;
}

function readForm(form) {
  const r = { mode: $('#plf-mode', form).value };
  for (const [k, , kind] of FIELDS) {
    const el = $(`[data-k="${k}"]`, form);
    if (kind === 'chk') r[k] = el.checked;
    else if (kind === 'd') r[k] = el.value ? Date.parse(el.value + 'T00:00:00Z') / 1000 + (k === 'to' ? DAY - 1 : 0) : null;
    else if (kind === 's') r[k] = el.value.split(',').map(s => s.trim()).filter(Boolean);
    else if (kind.startsWith('sel:')) r[k] = k === 'hops' ? +el.value : el.value;
    else r[k] = el.value === '' ? null : +el.value;
  }
  return r;
}

/* ---------------------------------------------------------------- the page */
function spotifyNote(sp) {
  if (sp.save) return '';
  if (sp.scopes_missing?.length && sp.search) return `<div class="pl-note warn"><span><b>Reconnect Spotify</b> to save playlists. Your login is from before the playlist builder and lacks: ${esc(sp.scopes_missing.join(', '))}. Scrobbling keeps working meanwhile.</span><button class="pri" data-ad="sp-on">Reconnect Spotify</button></div>`;
  return `<div class="pl-note"><span>${esc(sp.why || 'Spotify is not connected')}: previews still work, saving needs <a href="#/spotify">Spotify</a>.</span></div>`;
}

function previewHtml(p, sp) {
  if (!p) return '<p class="muted" style="margin:0">No preview yet: press <b>Build preview</b>.</p>';
  const row = (t, i) => `<div class="pl-row${t.uri || !p.spotify ? '' : ' off'}"><span class="rk num">${i + 1}</span>
    <span class="tx"><b>${esc(t.track)}</b><i>${esc(t.artist)}</i></span>
    <span class="why">${esc(t.why || '')}${(t.genres || []).filter(g => !(t.why || '').includes(g)).slice(0, 1).map(g => ` <i>${esc(g)}</i>`).join('')}${t.fans != null ? ` <i>${fmt(t.fans)} fans</i>` : ''}</span>
    <span class="cn num">${t.plays ? fmt(t.plays) + '×' : 'new'}${p.spotify ? (t.uri ? ' <i class="src" title="On Spotify">●</i>' : '') : ''}</span></div>`;
  const st = p.stats || {};
  const facts = [`${p.tracks.length} tracks`, p.spotify ? `${p.unmatched.length} not found on Spotify` : 'Spotify not checked',
    st.pool != null ? `${fmt(st.pool)} matched the rules` : '', st.candidates != null ? `${fmt(st.candidates)} candidates from ${fmt(st.seeds)} seeds` : '',
    st.requests ? `${fmt(st.requests)} requests to Deezer / ListenBrainz` : '', `built ${when(p.built_at)}`].filter(Boolean).join(' · ');
  const notes = (p.notes || []).length ? `<ul class="pl-notes">${p.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
  const um = p.unmatched.length ? `<details class="pl-um"><summary>Not found on Spotify (${p.unmatched.length}): left out</summary>${p.unmatched.map(row).join('')}</details>` : '';
  return `<p class="muted" style="margin:0 0 10px;font-size:13px">${facts}</p>${notes}<div class="pl-list">${p.tracks.map(row).join('') || '<p class="muted">Nothing matched these rules.</p>'}</div>${um}`;
}

async function page(token, q) {
  OV = await F.api('/api/admin/playlists');
  const bs = OV.builders;
  const cur = q.get('b') === 'new' ? null : bs.find(b => b.name === q.get('b')) || bs[0];
  const tabs = bs.map(b => `<a class="segb ${cur && b.name === cur.name ? 'on' : ''}" href="#/playlists?b=${encodeURIComponent(b.name)}">${esc(b.title)}</a>`).join('')
    + `<a class="segb ${cur ? '' : 'on'}" href="#/playlists?b=new">+ New</a>`;
  const b = cur || { name: '', title: '', rules: { ...OV.defaults }, template: false };
  const r = b.rules;
  const p = cur ? (await F.api('/api/admin/playlists/preview', { name: cur.name })).preview : null;
  const sp = OV.spotify;
  const job = OV.job.running ? OV.job : null;
  const saveOk = sp.save && p && p.tracks.some(t => t.uri);
  const link = b.playlist_url ? `<a class="btn" href="${esc(b.playlist_url)}" target="_blank" rel="noopener">Open in Spotify ↗</a>` : '';
  const form = `<form class="pl-form" id="pl-form" data-mode="${esc(r.mode)}" onsubmit="return false">
    <div class="pl-top">
      <label class="pl-f"><span>Title</span><input type="text" id="plf-title" value="${esc(b.title)}" maxlength="100" required></label>
      ${cur ? '' : '<label class="pl-f"><span>Short name</span><input type="text" id="plf-name" maxlength="40" placeholder="e.g. late-night" pattern="[a-z0-9][a-z0-9-]*"><i>Lowercase letters, digits, dashes</i></label>'}
      <label class="pl-f"><span>Kind</span><select id="plf-mode"><option value="history" ${r.mode === 'history' ? 'selected' : ''}>From my history</option><option value="discover" ${r.mode === 'discover' ? 'selected' : ''}>Artists I never played</option></select></label>
    </div>
    <div class="pl-grid">${FIELDS.map(f => field(f, r)).join('')}</div>
    <div class="cu-act pl-act">
      <button type="button" data-pl="save-rules">${cur ? 'Save rules' : 'Create'}</button>
      ${cur ? `<button type="button" class="pri" data-pl="build" ${job ? 'disabled' : ''}>Build preview</button>
      <button type="button" class="pri" data-pl="spotify" ${saveOk && !job ? '' : 'disabled'} title="${sp.save ? (p ? '' : 'Build a preview first') : esc(sp.why || '')}">Save to Spotify</button>
      ${link}
      <button type="button" data-pl="delete">${b.template ? 'Reset to template' : 'Delete'}</button>` : ''}
    </div>
    ${cur && b.saved_at ? `<p class="muted" style="font-size:13px;margin:8px 0 0">Last saved to Spotify ${when(b.saved_at)}. Saving again replaces the tracks of the same playlist.</p>` : ''}
  </form>`;
  const head = `<div class="page-h"><h1>Playlists</h1><p class="muted" style="margin:6px 0 18px">Build a playlist from rules, check the preview, then save it to Spotify. FoundFM creates one playlist per builder and only ever changes those; your other playlists and Liked Songs are never touched.${OV.discovery ? '' : ' Discovery sources are switched off on this instance (<code>FOUNDFM_NO_DISCOVERY</code>).'}</p></div>`;
  const prev = cur ? `<h2 style="margin:28px 0 10px">Preview</h2><div id="pl-prev">${job ? `<div class="pl-job"><i></i>${esc(job.step || 'Building')}…</div>` : previewHtml(p, sp)}</div>` : '';
  if (job) watch(cur && cur.name);
  return head + spotifyNote(sp) + `<div class="seg tabs" style="margin:4px 0 20px">${tabs}</div>` + form + prev;
}

/* ---------------------------------------------------------------- actions */
function watch(name) {
  clearInterval(poll);
  poll = setInterval(async () => {
    if (!location.hash.startsWith('#/playlists')) return clearInterval(poll);
    let d;
    try { d = await F.api('/api/admin/playlists/preview', { name: name || '' }); } catch { return; }
    if (d.job.running) { const j = $('.pl-job'); if (j) j.innerHTML = `<i></i>${esc(d.job.step || 'Building')}…`; return; }
    clearInterval(poll);
    if (d.job.error) A.toast(esc(d.job.error), { warn: true });
    F.route();
  }, 1500);
}

const curName = () => new URLSearchParams(location.hash.split('?')[1] || '').get('b') || OV?.builders[0]?.name;

const H = {
  async 'save-rules'() {
    const f = $('#pl-form');
    const isNew = !!$('#plf-name', f);
    const name = isNew ? $('#plf-name', f).value.trim() : curName();
    try {
      const b = await A.post('/api/admin/playlists/put', { name, title: $('#plf-title', f).value, rules: readForm(f) });
      A.toast(isNew ? 'Builder created' : 'Rules saved', { ms: 3000 });
      if (isNew) location.hash = `#/playlists?b=${encodeURIComponent(b.name)}`; else F.route();
      return b;
    } catch (e) { A.toast(esc(e.message), { warn: true }); return null; }
  },
  async build() {
    if (!await H['save-rules']()) return;
    try { await A.post('/api/admin/playlists/build', { name: curName() }); F.route(); }
    catch (e) { A.toast(esc(e.message), { warn: true }); }
  },
  async spotify() {
    const done = A.busy('Saving to Spotify…');
    try {
      const r = await A.post('/api/admin/playlists/save', { name: curName() });
      done();
      await F.route();
      A.toast(`${r.created ? 'Playlist created' : 'Playlist updated'}: ${fmt(r.tracks)} tracks · <a href="${esc(r.url)}" target="_blank" rel="noopener">open in Spotify</a>`, { ms: 15000 });
    } catch (e) { done(); A.toast(esc(e.message), { warn: true }); }
  },
  delete() {
    const b = OV.builders.find(x => x.name === curName());
    if (!b) return;
    A.modal(b.template ? 'Reset to template' : 'Delete builder', `<p style="margin:0">${b.template ? `The rules of “${esc(b.title)}” go back to the shipped ones.` : `“${esc(b.title)}” and its preview are removed.`}${b.playlist_url ? ' Its Spotify playlist stays in Spotify.' : ''}</p>`, [
      { label: 'Cancel', onClick: ({ close }) => close() },
      { label: b.template ? 'Reset' : 'Delete', cls: 'danger', onClick: async ({ close }) => {
        close();
        try { await A.post('/api/admin/playlists/delete', { name: b.name }); location.hash = b.template ? `#/playlists?b=${b.name}` : '#/playlists'; F.route(); }
        catch (e) { A.toast(esc(e.message), { warn: true }); }
      } },
    ]);
  },
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-pl]');
  if (b && H[b.dataset.pl]) { e.preventDefault(); H[b.dataset.pl](b); }
});
document.addEventListener('change', e => {
  if (e.target.id === 'plf-mode') $('#pl-form').dataset.mode = e.target.value;
  if (e.target.matches?.('#pl-form [data-k="days"]') && e.target.value) ['from', 'to'].forEach(k => { $(`[data-k="${k}"]`).value = ''; });
  if (e.target.matches?.('#pl-form [data-k="from"], #pl-form [data-k="to"]') && e.target.value) $('[data-k="days"]').value = '';
});

window.FFM_PAGES.playlists = page;
})();
