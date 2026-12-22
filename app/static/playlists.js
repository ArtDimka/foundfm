/* FoundFM playlists: pick a builder, adjust its rules, build a preview, save it to Spotify.
   Talks to /api/admin/playlists*. Needs admin.js (post, toast, busy, modal) and controls.js. */
(() => {
'use strict';
const F = window.FFM, A = window.FFM_ADMIN, C = window.FFM_FORM;
const { esc, fmt } = F;
const $ = (s, el = document) => el.querySelector(s);
const DAY = 86400;
let OV = null, CUR = '', poll = null;
const DRAFT = new Map(F.saved.get('plrules', []));   // builder name ('' = the new one) -> { title, name, rules } changed and not saved yet
const keepDrafts = () => F.saved.set('plrules', [...DRAFT]);
const drop = name => { DRAFT.delete(name); keepDrafts(); };

const when = ts => ts ? new Date(ts * 1000).toLocaleString('en-GB', { timeZone: F.tz(), day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const ymd = ts => ts ? new Date(ts * 1000).toISOString().slice(0, 10) : '';

/* ---------------------------------------------------------------- the rule form */
// groups of the form: [title, modes, columns, fields]; a field: [key, label, kind, modes, hint, options]
// kind: n = number, seg, tok = artists / genres, others = the other builders, chk; modes: h = history, d = discover
const GROUPS = [
  ['Size', 'hd', 3, [
    ['size', 'Tracks', 'n', 'hd', 'Up to 100', { max: 100 }],
    ['per_artist', 'Per artist', 'n', 'hd', 'At most', { empty: 'No limit' }],
    ['per_genre', 'Per genre', 'n', 'hd', 'At most', { empty: 'No limit' }],
    ['sort', 'Order', 'seg', 'h', '', [['plays', 'Most played'], ['recent', 'Latest'], ['oldest', 'Oldest'], ['shuffle', 'Shuffle']]]]],
  ['Plays', 'h', 3, [
    ['min_plays', 'Min plays', 'n', 'h', 'In the period', { empty: 'Any' }],
    ['max_plays', 'Max plays', 'n', 'h', 'In the period', { empty: 'No limit' }],
    ['not_played_days', 'Not played for', 'n', 'h', 'Days since the last play', { empty: 'Any', step: 30 }]]],
  ['New artists', 'd', 3, [
    ['seeds', 'Seed artists', 'n', 'd', 'Your top 10, the rest drawn at random', { max: 100 }],
    ['per_seed', 'Per seed', 'n', 'd', 'New artists through one seed, at most', { empty: 'No limit' }],
    ['hops', 'Similarity steps', 'seg', 'd', '2 reaches smaller artists', [[1, '1'], [2, '2']]],
    ['min_fans', 'Min Deezer fans', 'n', 'd', 'Skips empty profiles', { empty: 'Any', step: 100 }],
    ['max_fans', 'Max Deezer fans', 'n', 'd', 'Only small artists', { empty: 'No limit', step: 5000 }],
    ['no_repeat_weeks', 'No repeat, weeks', 'n', 'd', 'Leaves out artists saved recently', { empty: 'Off' }]]],
  ['Period', 'hd', 'period', [
    ['days', 'Last N days', 'n', 'hd', '', { empty: 'Any', step: 10 }],
    ['from', 'From', 'd', 'hd', '', 'Start'],
    ['to', 'To', 'd', 'hd', '', 'Today']]],
  ['Artists', 'hd', 1, [
    ['artists', 'Only these', 'tok', 'hd', 'd:Used as the seeds instead of your top artists', { kind: 'artist', other: 'exclude_artists' }],
    ['exclude_artists', 'Leave out', 'tok', 'hd', 'd:Not used as seeds and never suggested', { kind: 'artist', other: 'artists', free: true }]]],
  ['Genres', 'hd', 1, [
    ['genres', 'Only these', 'tok', 'hd', 'Any of them is enough', { kind: 'genre', other: 'exclude_genres', free: true }],
    ['exclude_genres', 'Leave out', 'tok', 'hd', '', { kind: 'genre', other: 'genres', free: true }]]],
  ['Not in playlists', 'd', 1, [['avoid_builders', '', 'others', 'd', 'Leaves out the artists of their last preview']]],
  ['', 'hd', 1, [['public', 'Public playlist', 'chk', 'hd', '']]],
];
const FIELDS = GROUPS.flatMap(g => g[3]);
const PERIODS = [['30', '1M'], ['90', '3M'], ['180', '6M'], ['365', '12M'], ['all', 'All'], ['custom', 'Custom']];
const periodOf = r => (r.from || r.to ? 'custom' : !r.days ? 'all' : PERIODS.some(([d]) => d === String(r.days)) ? String(r.days) : 'custom');
const modeCls = m => (m === 'h' ? ' pl-h' : m === 'd' ? ' pl-d' : '');

function field([k, label, kind, modes, hint, opt], r) {
  const v = r[k], cls = `pl-f k-${kind}${modeCls(modes)}`;
  if (kind === 'chk') return `<label class="${cls}"><input type="checkbox" class="fc-sw" data-k="${k}" ${v ? 'checked' : ''}> ${esc(label)}</label>`;
  const control = kind === 'n' ? C.num(k, v, { ...opt, label }) : kind === 'd' ? C.date(k, ymd(v), opt) : kind === 'seg' ? C.seg(k, v, opt, label)
    : kind === 'tok' ? C.tokens(k, v || [], opt)
      : C.toggles(k, v || [], [...new Set([...OV.builders.map(b => b.name), ...(v || [])])].filter(n => n !== CUR).map(n => [n, OV.builders.find(b => b.name === n)?.title || n]));
  const note = hint ? `<i${hint.startsWith('d:') ? ' class="pl-d"' : ''}>${esc(hint.replace(/^d:/, ''))}</i>` : '';
  return `<div class="${cls}">${label ? `<span>${esc(label)}</span>` : ''}${control}${note}</div>`;
}
const group = ([title, modes, cols, fields], r) => {
  const body = fields.map(f => field(f, r)).join('');
  return `<div class="pl-sec${modeCls(modes)}">${title ? `<h3>${title}</h3>` : ''}${cols === 'period'
    ? `${C.seg('period', periodOf(r), PERIODS, 'Period')}<div class="pl-g c3 pl-own"${periodOf(r) === 'custom' ? '' : ' hidden'}>${body}</div>` : `<div class="pl-g c${cols}">${body}</div>`}</div>`;
};

function readForm(form) {
  const r = { mode: $('[data-k="mode"]', form).value };
  for (const [k, , kind] of FIELDS) {
    const el = $(`[data-k="${k}"]`, form);
    if (kind === 'chk') r[k] = el.checked;
    else if (kind === 'd') r[k] = el.value ? Date.parse(el.value + 'T00:00:00Z') / 1000 + (k === 'to' ? DAY - 1 : 0) : null;
    else if (kind === 'tok' || kind === 'others') r[k] = JSON.parse(el.value);
    else if (kind === 'seg') r[k] = k === 'hops' ? +el.value : el.value;
    else r[k] = el.value === '' ? null : +el.value;
  }
  return r;
}

/* ---------------------------------------------------------------- the page */
function spotifyNote(sp) {
  if (sp.save) return '';
  if (sp.scopes_missing?.length && sp.search) return `<div class="pl-note warn"><span><b>Reconnect Spotify</b> to save playlists. Your login is from before the playlist builder and lacks: ${esc(sp.scopes_missing.join(', '))}. Scrobbling keeps working meanwhile.</span><button class="pri" data-ad="sp-on">Reconnect Spotify</button></div>`;
  return `<div class="pl-note"><span>${esc(sp.why || 'Spotify is not connected')}: previews still work, saving needs <a href="#/settings">Spotify</a>.</span></div>`;
}

const listenUrl = t => `https://open.spotify.com/${t.uri ? 'track/' + t.uri.split(':').pop() : `search/${encodeURIComponent(`${t.artist} ${t.track}`)}/tracks`}`;
function trackRow(t, i, hist) {
  const cover = t.track_id ? F.art('track', t.track_id, t.track, 'sq', 48) : t.dz_album ? F.art('deezer', t.dz_album, t.track, 'sq', 48) : `<div class="art sq"><span class="ini">♪</span></div>`;
  const ext = (cls, body, label) => `<a class="${cls}" href="${esc(listenUrl(t))}" target="_blank" rel="noopener noreferrer" title="${label}" aria-label="${label}: ${esc(t.track)}">${body}</a>`;
  const label = t.uri ? 'Play in Spotify' : 'Find in Spotify';
  const cells = hist
    ? `<span class="m">${esc((t.genres || []).slice(0, 3).join(', '))}</span><span class="m">${t.last_ts ? esc(when(t.last_ts).split(',')[0]) : ''}</span><span class="cn">${fmt(t.plays)}</span>`
    : `<span class="m seed">${esc(t.seed || '')}</span><span class="m">${esc((t.genres || []).slice(0, 3).join(', '))}</span><span class="cn">${t.fans != null ? fmt(t.fans) : ''}</span>`;
  return `<div class="lr plr" data-artist="${esc(t.artist)}"><span class="n">${i + 1}</span><div class="cv">${cover}${ext('pb', F.PLAY, label)}</div>
    <div class="tx"><b class="t">${t.track_id ? F.link('track', t.track_id, t.track) : ext('', esc(t.track), label)}</b><i class="s">${t.artist_id ? F.link('artist', t.artist_id, t.artist) : esc(t.artist)}</i></div>${cells}<button type="button" class="pl-out" data-pl="leave"></button></div>`;
}
function previewHtml(p) {
  if (!p) return '<div class="pl-empty">No preview yet. Press <b>Build preview</b>: nothing goes to Spotify until you save it.</div>';
  const hist = p.rules?.mode === 'history', st = p.stats || {};
  const heads = hist ? ['Genres', 'Last played', 'Plays'] : ['Similar to', 'Genres', 'Deezer fans'];
  const list = ts => `<div class="ov-list"><div class="lr plr plr-h"><span class="n">#</span><span></span><span>Track</span><span>${heads[0]}</span><span>${heads[1]}</span><span class="cn">${heads[2]}</span></div>${ts.map((t, i) => trackRow(t, i, hist)).join('')}</div>`;
  // a source failing for one artist is a detail; everything else (search paused, budget used up) changes the result
  const minor = n => /^.+: [\w-]+(\.[\w-]+)+: /.test(n), notes = p.notes || [], main = notes.filter(n => !minor(n));
  const details = [st.pool != null ? `${fmt(st.pool)} tracks matched the rules` : '', st.candidates != null ? `${fmt(st.candidates)} candidates from ${fmt(st.seeds)} seeds` : '',
    st.requests ? `${fmt(st.requests)} requests to Deezer and ListenBrainz` : '', ...notes.filter(minor)].filter(Boolean);
  return `${main.length ? `<ul class="pl-notes">${main.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    ${p.tracks.length ? list(p.tracks) : '<div class="pl-empty">Nothing matched these rules.</div>'}
    ${p.unmatched.length ? `<details class="pl-um"><summary>Not found on Spotify, left out (${p.unmatched.length})</summary>${list(p.unmatched)}</details>` : ''}
    ${details.length ? `<details class="pl-um"><summary>Build details</summary><ul class="pl-notes">${details.map(n => `<li>${esc(n)}</li>`).join('')}</ul></details>` : ''}`;
}
const jobText = j => { const m = Math.floor((Date.now() / 1000 - j.started) / 60); return `<i></i><span><b>${esc(j.step || 'Building')}…</b> ${m > 0 ? `${m} min so far. ` : ''}New artists can take several minutes; you can leave this page meanwhile.</span>`; };

async function page(token, q) {
  OV = await F.api('/api/admin/playlists');
  const bs = OV.builders;
  const cur = q.get('b') === 'new' ? null : bs.find(b => b.name === (q.get('b') || F.saved.get('builder'))) || bs[0];
  if (cur) F.saved.set('builder', cur.name);
  const tabs = bs.map(b => `<a class="segb ${cur && b.name === cur.name ? 'on' : ''}" href="#/playlists?b=${encodeURIComponent(b.name)}">${esc(b.title)}</a>`).join('')
    + `<a class="segb ${cur ? '' : 'on'}" href="#/playlists?b=new">+ New</a>`;
  const b = cur || { name: '', title: '', rules: { ...OV.defaults }, template: false };
  CUR = b.name;
  C.learn(OV.artists);
  C.learn(DRAFT.get(CUR)?.artists || {});
  const draft = DRAFT.get(CUR), r = draft?.rules || b.rules, title = draft ? draft.title : b.title;
  const p = cur ? (await F.api('/api/admin/playlists/preview', { name: cur.name })).preview : null;
  const sp = OV.spotify, job = OV.job.running ? OV.job : null, mine = job && cur && job.name === cur.name;
  const saveOk = sp.save && p && p.tracks.some(t => t.uri), saved = p && b.saved_at >= p.built_at;
  const next = saveOk && !saved ? 'spotify' : 'build';   // the accented button is the next step
  const form = `<form class="pl-form${draft ? ' dirty' : ''}" id="pl-form" data-mode="${esc(r.mode)}" onsubmit="return false">
    <div class="pl-g">
      <label class="pl-f"><span>Title</span><input type="text" id="plf-title" value="${esc(title)}" maxlength="100" autocomplete="off"></label>
      ${cur ? '' : `<label class="pl-f"><span>Short name</span><input type="text" id="plf-name" maxlength="40" placeholder="e.g. late-night" value="${esc(draft?.name || '')}" autocomplete="off"><i>Lowercase letters, digits, dashes</i></label>`}
      ${C.seg('mode', r.mode, [['history', 'From my history'], ['discover', 'Artists I never played']], 'Kind')}
    </div>
    ${GROUPS.map(g => group(g, r)).join('')}
    <div class="cu-act pl-act">
      <button type="button" class="${cur ? '' : 'pri'}" data-pl="save-rules">${cur ? 'Save rules' : 'Create'}</button>
      ${cur ? `<button type="button" data-pl="delete">${b.template ? 'Reset to template' : 'Delete'}</button><button type="button" class="pl-disc" data-pl="discard">Discard changes</button>` : ''}
    </div>
  </form>`;
  const facts = p ? [`${fmt(p.tracks.length)} track${p.tracks.length === 1 ? '' : 's'}`, p.spotify ? '' : 'not checked on Spotify', `built ${when(p.built_at)}`,
    saved ? `in Spotify since ${when(b.saved_at)}` : b.saved_at ? `not saved yet, Spotify has the one from ${when(b.saved_at)}` : 'not saved yet'].filter(Boolean).join(' · ') : '';
  const result = cur ? `<section class="pl-res">
    <div class="pl-rh"><div><h2>${esc(b.title)}</h2><p>${facts || 'Not built yet'}</p></div>
      <div class="cu-act pl-act">
        <button type="button" class="${next === 'build' ? 'pri' : ''}" data-pl="build" ${job ? `disabled title="${mine ? 'Building now' : `Building “${esc(job.name)}” first`}"` : 'title="Saves the rules and builds a new list"'}>Build preview</button>
        <button type="button" class="${next === 'spotify' ? 'pri' : ''}" data-pl="spotify" ${saveOk && !job ? '' : 'disabled'} title="${!sp.save ? esc(sp.why || '') : p ? 'Replaces the tracks of this builder\'s own playlist' : 'Build a preview first'}">Save to Spotify</button>
        ${b.playlist_url ? `<a class="btn" href="${esc(b.playlist_url)}" target="_blank" rel="noopener">Open in Spotify ↗</a>` : ''}
      </div></div>
    ${mine ? `<div class="pl-job">${jobText(job)}</div>` : ''}
    <div id="pl-prev"${mine ? ' class="old"' : ''}>${mine && !p ? '' : previewHtml(p)}</div></section>`
    : '<section class="pl-res"><div class="pl-empty">Give the playlist a title and a short name, set the rules and press <b>Create</b>. Then you can build a preview.</div></section>';
  if (job) watch(job.name);
  return `${spotifyNote(sp)}<div class="pl-bar"><div class="seg tabs">${tabs}</div>
      <p>Set the rules, build a preview, save it to Spotify. FoundFM only changes the playlists it made itself.${OV.discovery ? '' : ' Discovery sources are switched off on this instance (<code>FOUNDFM_NO_DISCOVERY</code>).'}</p></div>
    <div class="pl-cols">${form}${result}</div>`;
}

/* ---------------------------------------------------------------- actions */
function watch(name) {
  clearInterval(poll);
  poll = setInterval(async () => {
    if (!location.hash.startsWith('#/playlists')) return clearInterval(poll);
    let d;
    try { d = await F.api('/api/admin/playlists/preview', { name: name || '' }); } catch { return; }
    if (d.job.running) { const j = $('.pl-job'); if (j) j.innerHTML = jobText(d.job); return; }
    clearInterval(poll);
    if (d.job.error) A.toast(esc(d.job.error), { warn: true });
    F.rerender();
  }, 1500);
}

// rows of artists that are on the "Leave out" list; the list works from the next build on
function markLeft() {
  const host = C.hostOf('exclude_artists');
  if (!host) return;
  const out = new Set(C.values(host).map(n => n.toLowerCase()));
  document.querySelectorAll('.plr[data-artist]').forEach(el => {
    const y = out.has(el.dataset.artist.toLowerCase()), b = $('.pl-out', el);
    el.classList.toggle('left', y);
    b.textContent = y ? 'Left out' : 'Leave out';
    b.title = y ? 'Take this artist off the list' : 'Leave this artist out of the next builds';
  });
}
function touched() {
  const f = $('#pl-form');
  const rules = readForm(f);
  DRAFT.set(CUR, { title: $('#plf-title', f).value, name: $('#plf-name', f)?.value, rules, artists: C.known([...rules.artists, ...rules.exclude_artists]) });
  keepDrafts();
  f.classList.add('dirty');
}
const curName = () => CUR;

const H = {
  async 'save-rules'() {
    const f = $('#pl-form');
    const isNew = !!$('#plf-name', f);
    const name = isNew ? $('#plf-name', f).value.trim() : curName();
    try {
      const b = await A.post('/api/admin/playlists/put', { name, title: $('#plf-title', f).value, rules: readForm(f) });
      drop(isNew ? '' : name);
      A.toast(isNew ? 'Builder created' : 'Rules saved', { ms: 3000 });
      if (isNew) location.hash = `#/playlists?b=${encodeURIComponent(b.name)}`; else await F.rerender();
      return b;
    } catch (e) { A.toast(esc(e.message), { warn: true }); return null; }
  },
  async build() {
    if (!await H['save-rules']()) return;
    try { await A.post('/api/admin/playlists/build', { name: curName() }); F.rerender(); }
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
  leave(btn) { C.toggle(C.hostOf('exclude_artists'), btn.closest('.plr').dataset.artist); },
  discard() { drop(CUR); F.rerender(); },
  delete() {
    const b = OV.builders.find(x => x.name === curName());
    if (!b) return;
    A.modal(b.template ? 'Reset to template' : 'Delete builder', `<p style="margin:0">${b.template ? `The rules of “${esc(b.title)}” go back to the shipped ones.` : `“${esc(b.title)}” and its preview are removed.`}${b.playlist_url ? ' Its Spotify playlist stays in Spotify.' : ''}</p>`, [
      { label: 'Cancel', onClick: ({ close }) => close() },
      { label: b.template ? 'Reset' : 'Delete', cls: 'danger', onClick: async ({ close }) => {
        close();
        try { await A.post('/api/admin/playlists/delete', { name: b.name }); drop(b.name); location.hash = b.template ? `#/playlists?b=${b.name}` : '#/playlists'; F.route(); }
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
  const f = e.target.closest?.('#pl-form'), k = e.target.dataset?.k, v = e.target.value;
  if (!f) return;
  const own = $('.pl-own', f), set = (key, x) => { const el = $(`[data-k="${key}"]`, f); if (el.closest('.fc-date')) { if (el.value !== x) C.setDate(el.closest('.fc-date'), x); } else el.value = x; };
  if (k === 'mode') f.dataset.mode = v;
  if (k === 'period') { own.hidden = v !== 'custom'; if (v !== 'custom') { set('from', ''); set('to', ''); set('days', v === 'all' ? '' : v); } }
  if (k === 'days' && v) { set('from', ''); set('to', ''); }
  if ((k === 'from' || k === 'to') && v) set('days', '');
  if (k === 'exclude_artists') markLeft();
  touched();
});
document.addEventListener('input', e => { if (e.target.closest?.('#pl-form') && !e.target.matches('.fc-q')) touched(); });
document.addEventListener('submit', e => { if (e.target.id === 'pl-form') e.preventDefault(); });
new MutationObserver(() => { if ($('.pl-out:empty')) markLeft(); }).observe($('#app'), { childList: true });

window.FFM_PAGES.playlists = page;
})();
