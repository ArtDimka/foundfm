/* FoundFM edit mode: rename / merge / set album / delete scrobble / change image, plus the clean-up queues
   and the edit history. Talks to /api/admin/*. Every change is an undoable entry in the edit log. */
(() => {
'use strict';
const F = window.FFM;
const { esc, fmt, link, sec } = F;
const $ = (s, el = document) => el.querySelector(s);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const LS = 'ffm.admin';
const isOn = () => { try { return localStorage.getItem(LS) === '1'; } catch { return false; } };
const apply = () => { document.body.classList.toggle('admin', isOn()); $('#admintoggle').setAttribute('aria-pressed', isOn()); };
apply();

/* ---------------------------------------------------------------- plumbing */
let tok = null;
async function token() {
  if (!tok) tok = (await F.api('/api/admin/token')).token;
  return tok;
}
async function post(path, body, raw, ctype) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'X-Admin-Token': await token(), 'Content-Type': ctype || 'application/json' },
    body: raw ?? JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  F.forget();
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
function toast(html, { undo, ms = 9000, warn = false } = {}) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast' + (warn ? ' warn' : '');
  el.innerHTML = `<span>${html}</span>${undo ? '<button data-ad="toast-undo">Undo</button>' : ''}<button data-ad="toast-x" aria-label="Close">×</button>`;
  el.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.ad === 'toast-undo') { el.remove(); await undoOps(undo, true); }
    else el.remove();
  });
  box.appendChild(el);
  setTimeout(() => el.remove(), ms);
}
function busy(text) {
  const el = document.createElement('div');
  el.className = 'busy';
  el.innerHTML = `<div><i></i>${esc(text)}</div>`;
  document.body.appendChild(el);
  return () => el.remove();
}
async function runOps(ops, okText, goto) {
  const done = busy('Saving and rebuilding the library…');
  try {
    const r = await post('/api/admin/ops', { ops });
    const bad = Object.values(r.status).filter(s => s && s.startsWith('skipped'));
    done();
    await F.reload(typeof goto === 'function' ? goto(r) : goto);
    if (bad.length) toast(`Saved, but ${bad.length} step(s) did nothing: ${esc(bad[0])}`, { warn: true, undo: r.ids });
    else toast(`${okText || 'Saved'} · ${r.seconds}s`, { undo: r.ids });
    return r;
  } catch (e) {
    done();
    toast(esc(e.message), { warn: true });
    return null;
  }
}
async function undoOps(ids, undone) {
  const done = busy(undone ? 'Undoing…' : 'Redoing…');
  try {
    for (const id of ids) await post('/api/admin/undo', { id, undone });
    done();
    await F.reload();
    toast(undone ? 'Undone' : 'Redone', { ms: 4000 });
  } catch (e) { done(); toast(esc(e.message), { warn: true }); }
}

/* ---------------------------------------------------------------- modal + picker */
function modal(title, body, buttons) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3><div class="mb">${body}</div>
    <div class="mact">${buttons.map((b, i) => `<button data-i="${i}" class="${b.cls || ''}">${esc(b.label)}</button>`).join('')}</div></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener('mousedown', e => { if (e.target === bg) close(); });
  bg.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  bg.addEventListener('click', e => {
    const b = e.target.closest('.mact button');
    if (b) buttons[+b.dataset.i].onClick?.({ close, el: bg });
  });
  setTimeout(() => $('input:not([type=radio]):not([type=file]), select', bg)?.focus(), 30);
  return { close, el: bg };
}
function picker(host, { kind, artistId, placeholder, onPick, exclude = null }) {
  host.innerHTML = `<input type="search" class="pk-in" placeholder="${esc(placeholder)}" autocomplete="off"><div class="pk-list"></div>`;
  const input = $('.pk-in', host), list = $('.pk-list', host);
  const load = async () => {
    const q = input.value.trim();
    if (kind === 'artist' && q.length < 2) { list.innerHTML = ''; return; }
    const d = await F.api('/api/admin/pick', { kind, artist_id: artistId, q });
    d.items = d.items.filter(it => it.id !== exclude);
    list.innerHTML = d.items.length ? d.items.map(it => `<button type="button" data-id="${it.id}" data-name="${esc(it.name)}"><b>${esc(it.name)}</b><span>${fmt(it.n)}</span></button>`).join('') : '<div class="muted" style="padding:8px">Nothing found</div>';
  };
  input.addEventListener('input', debounce(load, 200));
  list.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    list.querySelectorAll('button').forEach(x => x.classList.toggle('sel', x === b));
    onPick({ id: +b.dataset.id, name: b.dataset.name });
  });
  if (kind !== 'artist') load();
}

/* ---------------------------------------------------------------- dialogs */
function renameDialog(kind, id, name) {
  const m = modal(`Rename ${kind}`, `<input type="text" id="rn" value="${esc(name)}" maxlength="300" style="width:100%">
    <p class="muted" style="font-size:13px;margin:10px 0 0">Changes the displayed name only. To fix a duplicate, use Merge instead.</p>`, [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Rename', cls: 'pri', onClick: async ({ close, el }) => {
      const v = $('#rn', el).value.trim();
      if (!v || v === name) return close();
      close();
      await runOps([{ type: 'rename', kind, id, name: v }], 'Renamed');
    } },
  ]);
  $('#rn', m.el).select();
}
function mergeDialog(kind, id, name, artistId) {
  let target = null;
  const hint = { artist: 'Search for the artist to merge into', album: "Pick the album (of the same artist) to merge into", track: 'Pick the track (of the same artist) to merge into' }[kind];
  const m = modal(`Merge ${kind} “${name}”`, `<p style="margin:0 0 10px">All scrobbles of <b>${esc(name)}</b> will move to the one you choose. The name disappears; undo restores it.</p><div id="pk"></div><div id="mtxt" class="muted" style="margin-top:10px;font-size:13px"></div>`, [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Merge', cls: 'pri', onClick: async ({ close }) => {
      if (!target) return;
      close();
      await runOps([{ type: 'merge', kind, from: id, into: target.id }], 'Merged', `#/${kind}/${target.id}`);
    } },
  ]);
  const go = $('.mact .pri', m.el);
  go.disabled = true;
  picker($('#pk', m.el), { kind, artistId, placeholder: hint, exclude: id, onPick: t => {
    target = t;
    go.disabled = false;
    $('#mtxt', m.el).innerHTML = `“${esc(name)}” → <b>${esc(t.name)}</b>`;
  } });
}
function setAlbumDialog(trackIds, artistId, artistName, text, fromAlbumId = null) {
  let chosen = null;
  // fromAlbumId: move only the scrobbles filed under that album (a track on a compilation), so no scope choice
  const scopes = fromAlbumId ? '' : `<label class="chk"><input type="radio" name="sc" value="missing" checked> Only scrobbles that have no album</label>
    <label class="chk"><input type="radio" name="sc" value="all"> All scrobbles of these tracks (replaces existing albums)</label>`;
  const m = modal('Set album', `<p style="margin:0 0 10px">${esc(text)} <span class="muted">(${esc(artistName)})</span></p>
    <div id="pk"></div>
    <p class="muted" style="margin:12px 0 4px;font-size:13px">…or a new album name</p>
    <input type="text" id="newal" placeholder="New album title" maxlength="300" style="width:100%">
    ${scopes}`, [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Set album', cls: 'pri', onClick: async ({ close, el }) => {
      const name = $('#newal', el).value.trim();
      if (!chosen && !name) { $('#newal', el).focus(); return; }
      const scope = el.querySelector('input[name=sc]:checked')?.value || 'missing';
      close();
      await runOps([{ type: 'set_album', tracks: trackIds, album_id: name ? null : chosen.id, album_name: name || null, scope, from_album_id: fromAlbumId }], 'Album set');
    } },
  ]);
  const go = $('.mact .pri', m.el), newal = $('#newal', m.el);
  const sync = () => { go.disabled = !chosen && !newal.value.trim(); };
  go.disabled = true;
  newal.addEventListener('input', () => { if (newal.value.trim()) { chosen = null; m.el.querySelectorAll('.pk-list button.sel').forEach(b => b.classList.remove('sel')); } sync(); });
  picker($('#pk', m.el), { kind: 'album', artistId, placeholder: "Filter this artist's albums", onPick: a => { chosen = a; newal.value = ''; sync(); } });
}
function relinkDialog(kind, id, name, artist) {
  const page = { track: 'recording', album: 'release', artist: 'artist' }[kind];
  const now = artist ? `${esc(name)} <span class="muted">— ${esc(artist)}</span>` : esc(name);
  let key = null, timer = null;
  const m = modal(`Replace ${kind} from MusicBrainz`, `<p style="margin:0 0 10px">Paste the MusicBrainz link of the right ${kind} (${kind === 'artist' ? 'an' : 'a'} <b>${page}</b>${kind === 'album' ? ' or release-group' : ''} page). FoundFM looks it up and replaces <b>${now}</b> with what MusicBrainz says. Your scrobbles stay; undo restores everything.</p>
    <div class="rl-row"><input type="text" id="rlurl" placeholder="https://musicbrainz.org/${page}/…" autocomplete="off"><button type="button" id="rlgo">Look up</button></div>
    <div id="rlres" class="rl-res"></div>`, [
    { label: 'Cancel', onClick: ({ close }) => { clearTimeout(timer); close(); } },
    { label: 'Replace', cls: 'pri', onClick: async ({ close, el }) => {
      if (!key || !$('#rlres [data-ok]', el)) return;
      clearTimeout(timer);
      const album = el.querySelector('input[name=rlal]:checked')?.value || null;
      const move = !!$('#rlmove', el)?.checked;
      close();
      await runOps([{ type: 'relink', kind, id, key, album_mbid: album, move_artist: move }], 'Replaced from MusicBrainz',
        r => (r.go ? `#/${r.go.kind}/${r.go.id}` : undefined));
    } },
  ]);
  const go = $('#rlgo', m.el), res = $('#rlres', m.el), ok = $('.mact .pri', m.el), input = $('#rlurl', m.el);
  ok.disabled = true;
  const say = (html, cls = 'muted') => { res.innerHTML = `<p class="${cls}" style="margin:0">${html}</p>`; ok.disabled = true; };
  const credit = t => (t.credit && t.credit !== (t.artist?.name ?? t.name) ? `<div class="muted" style="font-size:13px">credited as ${esc(t.credit)}</div>` : '');
  const show = d => {
    const t = d.to;
    let extra = '';
    if (kind === 'track') {
      const al = d.albums.map((o, i) => `<label class="chk"><input type="radio" name="rlal" value="${esc(o.mbid)}" ${i === 0 && o.studio ? 'checked' : ''}> <span><b>${esc(o.name)}</b> <span class="muted">${esc([o.date.slice(0, 4), o.type].filter(Boolean).join(' · '))}</span></span></label>`).join('');
      const none = `<label class="chk"><input type="radio" name="rlal" value="" ${d.albums[0]?.studio ? '' : 'checked'}> No album</label>`;
      extra = `<p class="muted" style="margin:12px 0 2px;font-size:13px">Album (every scrobble of this track gets it)</p><div class="rl-albums">${al}${none}</div>
        <p class="muted" style="margin:10px 0 0;font-size:13px">${d.artist_in_library ? `The scrobbles join “${esc(d.artist_in_library)}”, already in your library.` : `“${esc(t.artist.name)}” is new in your library.`}</p>`;
    } else if (kind === 'album' && d.other_artist) {
      extra = `<label class="chk"><input type="checkbox" id="rlmove" checked> Also move it (and the tracks scrobbled on it) to <b>${esc(t.artist.name)}</b></label>`;
    } else if (kind === 'artist' && d.merges_into) {
      extra = `<p class="muted" style="margin:10px 0 0;font-size:13px">“${esc(d.merges_into)}” is already in your library: the scrobbles merge into it.</p>`;
    }
    res.innerHTML = `<div class="rl-box" data-ok="1"><div class="muted" style="font-size:13px">Now</div><div>${esc(d.from.name)}${d.from.artist ? ` <span class="muted">— ${esc(d.from.artist)}</span>` : ''}</div>
      <div class="muted" style="font-size:13px;margin-top:8px">Becomes</div><div><b>${esc(t.name)}</b>${kind === 'track' ? ` <span class="muted">— ${esc(t.artist.name)}</span>` : kind === 'album' && t.artist ? ` <span class="muted">— ${esc(t.artist.name)}</span>` : t.credit ? ` <span class="muted">(${esc(t.credit)})</span>` : ''}</div>${kind === 'artist' ? '' : credit(t)}</div>${extra}`;
    ok.disabled = false;
  };
  const poll = async (t0) => {
    if (!m.el.isConnected) return;
    let d;
    try { d = await F.api('/api/admin/mb-lookup', { kind, id, key }); } catch (e) { return say(esc(e.message), 'rl-err'); }
    if (d.status === 'ok') return show(d);
    if (d.status === 'none') return say('MusicBrainz has no such page.', 'rl-err');
    if (d.status === 'error') return say(`Lookup failed: ${esc(d.error)}`, 'rl-err');
    if (Date.now() - t0 > 120000) return say('MusicBrainz is busy. Try again in a minute.', 'rl-err');
    timer = setTimeout(() => poll(t0), 1200);
  };
  const lookup = async () => {
    const url = input.value.trim();
    if (!url) return input.focus();
    clearTimeout(timer);
    say('Asking MusicBrainz…');
    try { key = (await post('/api/admin/mb-lookup', { kind, url })).key; } catch (e) { return say(esc(e.message), 'rl-err'); }
    poll(Date.now());
  };
  go.addEventListener('click', lookup);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } });
}
function discogsDialog(kind, id, name, artist) {
  const pages = kind === 'artist' ? '<b>artist</b> page' : '<b>master</b> or <b>release</b> page';
  const now = artist ? `${esc(name)} <span class="muted">— ${esc(artist)}</span>` : esc(name);
  modal('Link a Discogs page', `<p style="margin:0 0 10px">MusicBrainz has no match for <b>${now}</b>. Paste the Discogs link of the right ${kind} (an ${pages}); FoundFM shows what Discogs has for it in About. Nothing in your library is renamed. An empty link goes back to automatic matching.</p>
    <div class="rl-row"><input type="text" id="dgurl" placeholder="https://www.discogs.com/${kind === 'artist' ? 'artist' : 'master'}/…" autocomplete="off"></div>
    <div id="dgres" class="rl-res"></div>`, [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Use this page', cls: 'pri', onClick: async ({ close, el }) => {
      try { await post('/api/admin/discogs-link', { kind, id, url: $('#dgurl', el).value.trim() }); }
      catch (e) { $('#dgres', el).innerHTML = `<p class="rl-err" style="margin:0">${esc(e.message)}</p>`; return; }
      close();
      toast('Asking Discogs…', { ms: 3000 });
      const s = document.querySelector('.srcs');
      if (s) loadSources(s, true);
    } },
  ]);
}
function hideDialog(trackId, ts, label) {
  modal('Delete scrobble', `<p style="margin:0">Remove this scrobble from the library?</p><p class="muted" style="margin:8px 0 0">${esc(label)}</p>
    <p class="muted" style="font-size:13px;margin:8px 0 0">Your CSV is not touched; undo brings it back.</p>`, [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Delete', cls: 'danger', onClick: async ({ close }) => { close(); await runOps([{ type: 'hide', track_id: trackId, ts }], 'Scrobble deleted'); } },
  ]);
}
function imageDialog(kind, id, name) {
  const m = modal(`Image for ${kind} “${name}”`, `
    <div class="drop" id="drop">Drop an image here, or <label class="lnk">choose a file<input type="file" id="file" accept="image/*" hidden></label></div>
    <p class="muted" style="margin:14px 0 6px;font-size:13px">…or paste an image link</p>
    <input type="text" id="imgurl" placeholder="https://…" style="width:100%">`, [
    { label: 'Back to automatic', onClick: async ({ close }) => { close(); await imgDone(kind, id, () => post('/api/admin/image-reset', { kind, id }), 'Image reset'); } },
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Use link', cls: 'pri', onClick: async ({ close, el }) => {
      const url = $('#imgurl', el).value.trim();
      if (!url) return;
      close();
      await imgDone(kind, id, () => post(`/api/admin/image?kind=${kind}&id=${id}`, { url }), 'Image saved');
    } },
  ]);
  const send = async file => { if (!file) return; m.close(); await imgDone(kind, id, () => post(`/api/admin/image?kind=${kind}&id=${id}`, null, file, file.type || 'image/jpeg'), 'Image saved'); };
  $('#file', m.el).addEventListener('change', e => send(e.target.files[0]));
  const drop = $('#drop', m.el);
  ['dragover', 'dragenter'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, () => drop.classList.remove('over')));
  drop.addEventListener('drop', e => { e.preventDefault(); send(e.dataTransfer.files[0]); });
}
async function imgDone(kind, id, fn, text) {
  const done = busy('Saving image…');
  try { await fn(); F.bumpImg(kind, id); done(); toast(text, { ms: 4000 }); F.route(); }
  catch (e) { done(); toast(esc(e.message), { warn: true }); }
}

/* ---------------------------------------------------------------- delete whole tracks (marked in any track list) */
const DEL = new Map();   // track id -> {name, artist}; survives page changes until deleted, cleared or edit mode ends
const pick = it => (isOn() && it.id ? `<input type="checkbox" class="tpick" data-id="${it.id}" data-name="${esc(it.name)}" data-artist="${esc(it.artist ?? '')}" ${DEL.has(it.id) ? 'checked' : ''} aria-label="Select track “${esc(it.name)}”">` : '');
function delBar() {
  let bar = $('#delbar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'delbar';
    bar.className = 'delbar';
    document.body.appendChild(bar);
  }
  bar.hidden = !isOn() || !DEL.size;
  bar.innerHTML = `<span>${fmt(DEL.size)} track${DEL.size === 1 ? '' : 's'} marked</span><button data-ad="del-clear">Clear</button><button class="danger" data-ad="del-go">Delete…</button>`;
}
function deleteTracksDialog(tracks) {
  const ids = [...tracks.keys()];
  const m = modal(ids.length === 1 ? 'Delete track' : `Delete ${fmt(ids.length)} tracks`, '<p class="muted" style="margin:0">Counting scrobbles…</p>', [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Delete', cls: 'danger', onClick: async ({ close }) => {
      close();
      const r = await runOps(ids.map(id => ({ type: 'hide', track_id: id })), ids.length === 1 ? 'Track deleted' : `${fmt(ids.length)} tracks deleted`);
      if (r) { ids.forEach(id => DEL.delete(id)); delBar(); }
    } },
  ]);
  const ok = $('.mact .danger', m.el);
  ok.disabled = true;
  F.api('/api/admin/track-totals', { ids: ids.join(',') }).then(d => {
    if (!m.el.isConnected) return;
    const list = d.items.map(i => `<li><span><b>${esc(i.name)}</b> <span class="muted">— ${esc(i.artist)}</span></span><span>${fmt(i.n)}</span></li>`).join('');
    $('.mb', m.el).innerHTML = `<p style="margin:0">Delete <b>${fmt(d.items.length)}</b> track${d.items.length === 1 ? '' : 's'} with all <b>${fmt(d.scrobbles)}</b> scrobbles (every year, not just the period shown)?</p>
      <ul class="del-list">${list}</ul>
      <p class="muted" style="font-size:13px;margin:10px 0 0">Your CSV is not touched; one undo brings everything back. Plays of the same track from now on are counted again as usual.</p>`;
    ok.disabled = !d.items.length;
  }).catch(e => { $('.mb', m.el).innerHTML = `<p class="rl-err" style="margin:0">${esc(e.message)}</p>`; });
}

/* ---------------------------------------------------------------- pieces used by the normal pages */
function entityBar(kind, e) {
  if (!isOn()) return '';
  const a = (act, label, extra = '') => `<button data-ad="${act}" data-kind="${kind}" data-id="${e.id}" data-name="${esc(e.name)}" data-artist-id="${e.artist_id ?? ''}" data-artist="${esc(e.artist ?? '')}" ${extra}>${label}</button>`;
  return `<div class="adm-bar">${a('rename', 'Rename')}${a('merge', 'Merge into…')}${kind !== 'track' ? a('image', 'Change image') : ''}${kind === 'track' ? a('setalbum', 'Set album…') : ''}${a('relink', 'Replace from MusicBrainz…')}${kind !== 'track' && !e.mb && e.discogs_on ? a('dglink', 'Link Discogs page…') : ''}${kind === 'track' ? a('deltrack', 'Delete track…', 'class="warnb"') : ''}
    ${kind === 'artist' ? `<a class="btn" href="#/cleanup?tab=noalbum&artist_id=${e.id}">Fix missing albums</a>` : ''}
    <span class="srcs" data-kind="${kind}" data-id="${e.id}"></span></div>`;
}

/* ---------------------------------------------------------------- data sources of one artist / album / track */
const SRC_MARK = { ok: '✓', custom: '✓', none: '✗', ambiguous: '?', missing: '…', off: '–' };
const SRC_WORD = { ok: 'found', custom: 'set by you', none: 'nothing found', ambiguous: 'several candidates, none picked (link one by hand)', missing: 'not looked up yet', off: 'switched off' };
let srcTimer = null;
// one pill per source; the About chain (MusicBrainz › Discogs › Deezer) is joined by arrows, the source the page
// shows is highlighted, fallbacks MusicBrainz makes unnecessary are dimmed, and a line under it says what is going on
function srcPill(s) {
  const run = s.queued === 0, wait = s.queued > 0, idle = s.chain && s.needed === false && !run && !wait;
  const q = run ? 'looking up now' : wait ? `waiting in its queue (#${s.queued})` : '';
  const word = idle ? 'not needed, MusicBrainz has it' : SRC_WORD[s.status] || s.status;
  const tip = [s.label + ': ' + word, s.when && `checked ${s.when}`, s.detail, q, s.shown && 'shown on this page'].filter(Boolean).join(' · ');
  const cls = run ? 'run' : wait ? 'q' : idle ? 'idle' : s.status === 'ok' || s.status === 'custom' ? 'ok' : 'no';
  // drawn marks (not font glyphs, whose ink sits at a different height in every font)
  const icon = run ? 'spin' : wait ? 'num' : idle ? 'dash' : { ok: 'ok', custom: 'ok', none: 'no', missing: 'dots', off: 'dash' }[s.status] || 'qm';
  const mark = wait ? `#${s.queued}` : icon === 'qm' ? '?' : '';
  return `<span class="src-p ${cls}${s.shown ? ' shown' : ''}" title="${esc(tip)}">${esc(s.label)}<b class="mk ${icon}" aria-label="${esc(word)}">${mark}</b></span>`;
}
function srcStatus(d) {
  const ch = d.sources.filter(s => s.chain);
  if (!ch.length) return '';
  const act = ch.filter(s => s.queued != null);
  const names = a => a.map(s => s.label).join(' and ');
  let t;
  if (act.length) {
    const now = act.filter(s => s.queued === 0), wait = act.filter(s => s.queued > 0);
    const mbNone = ch[0].status === 'none' && ch[0].queued == null;
    t = (mbNone ? 'MusicBrainz has nothing → ' : '') + [now.length && `asking ${names(now)} now`, wait.length && `${names(wait)} next in line`].filter(Boolean).join(', ') + '…';
  } else {
    const sh = ch.find(s => s.shown);
    t = sh ? `About shows ${sh.label}${sh.key === 'mb' ? '' : ' (MusicBrainz has nothing)'}` : 'No source has this one';
  }
  return `<div class="src-st${act.length ? ' on' : ''}">${esc(t)}</div>`;
}
function srcPills(d, kind, id) {
  const ch = d.sources.filter(s => s.chain), rest = d.sources.filter(s => !s.chain);
  const chain = ch.length ? `<span class="src-ch">${ch.map(srcPill).join('<i class="src-ar" aria-hidden="true"></i>')}</span>` : '';
  return `${chain}${rest.map(srcPill).join('')}<button data-ad="refresh" data-kind="${kind}" data-id="${id}" ${d.busy ? 'disabled' : ''} title="Look this ${kind} up again: MusicBrainz first, Discogs and Deezer where MusicBrainz has nothing (rate limits stay)">${d.busy ? 'Refreshing…' : 'Refresh data'}</button>${srcStatus(d)}`;
}
async function loadSources(el, wasBusy = false) {
  const { kind, id } = el.dataset;
  let d;
  try { d = await F.api('/api/admin/sources', { kind, id }); } catch { return; }
  if (!el.isConnected) return;
  if (wasBusy && !d.busy) {  // the refresh is stored: show the new data
    F.bumpImg(kind, +id);
    F.forget();
    toast('Data refreshed', { ms: 3000 });
    return F.route();
  }
  el.innerHTML = srcPills(d, kind, id);
  clearTimeout(srcTimer);
  if (d.busy) srcTimer = setTimeout(() => loadSources(el, true), 2000);
}
const rowTool = it => isOn() ? `<button class="x" data-ad="hide" data-t="${it.track_id}" data-ts="${it.ts}" data-label="${esc(it.track)} — ${esc(it.artist)}" title="Delete this scrobble" aria-label="Delete this scrobble">×</button>` : '';

/* ---------------------------------------------------------------- clean-up page */
const ST = { groups: {} };
const pageNo = q => Math.max(0, +(q.get('page') || 0));
const PS = 50;

function tabs(cur) {
  const t = [['noalbum', 'Tracks without album'], ['comp', 'On compilations'], ['dups', 'Possible duplicates'], ['mb', 'No MusicBrainz match']];
  return `<div class="seg tabs" style="margin:14px 0 22px">${t.map(([k, l]) => `<a class="segb ${cur === k ? 'on' : ''}" href="#/cleanup?tab=${k}">${l}</a>`).join('')}</div>`;
}
const pager = (base, page, total) => {
  const pages = Math.max(1, Math.ceil(total / PS));
  return `<div class="pager"><a class="btn ${page === 0 ? 'off' : ''}" href="${base}&page=${page - 1}">← Prev</a><span class="num">${fmt(total)} · page ${page + 1} / ${fmt(pages)}</span><a class="btn ${page + 1 >= pages ? 'off' : ''}" href="${base}&page=${page + 1}">Next →</a></div>`;
};

async function cleanup(token, q) {
  const tab = q.get('tab') || 'noalbum';
  const head = `<div class="page-h"><p class="muted" style="margin:0">Fix what the Last.fm export or Spotify got wrong. Every change goes to the <a href="#/history">edit history</a> and can be undone; your CSV is never touched.</p></div>${tabs(tab)}`;
  if (tab === 'dups') return head + await dupsTab(q);
  if (tab === 'mb') return head + await mbTab(q);
  if (tab === 'comp') return head + await compTab(q);
  return head + await noAlbumTab(q);
}

async function noAlbumTab(q) {
  const page = pageNo(q), artistId = q.get('artist_id'), search = q.get('q') || '', only = q.get('only') === '1';
  const d = await F.api('/api/admin/no-album', { limit: PS, offset: page * PS, artist_id: artistId, q: search, only_suggested: only ? 1 : '' });
  const base = `#/cleanup?tab=noalbum${artistId ? `&artist_id=${artistId}` : ''}${search ? `&q=${encodeURIComponent(search)}` : ''}${only ? '&only=1' : ''}`;
  const first = d.items[0];
  const bulk = artistId && d.items.length ? `<button class="pri" data-ad="na-bulk" data-artist-id="${artistId}" data-artist="${esc(first.artist)}" data-ids="${d.items.map(i => i.track_id).join(',')}">Set album for the ${d.items.length} tracks listed…</button>` : '';
  const rows = d.items.map(it => {
    const s = it.suggestion;
    return `<div class="na">
      <span class="tt">${link('track', it.track_id, it.track)}</span>
      <span class="ar">${link('artist', it.artist_id, it.artist)} <a class="flt" href="#/cleanup?tab=noalbum&artist_id=${it.artist_id}" title="Only this artist">⌖</a></span>
      <span class="cn num" title="Scrobbles with no album">${fmt(it.n_without)}${it.n_with ? ` <i>of ${fmt(it.n_without + it.n_with)}</i>` : ''}</span>
      <span class="sg">${s ? `→ <b>${esc(s.album)}</b> <i>${esc(s.source)}${s.n ? ` · ${fmt(s.n)}×` : ''}${s.strong ? '' : ' · one source only'}</i>` : '<i class="muted">no suggestion</i>'}</span>
      <span class="ac">${s ? `<button data-ad="na-apply" data-id="${it.track_id}" data-album="${s.album_id ?? ''}" data-name="${esc(s.album)}">Apply</button>` : ''}<button data-ad="na-choose" data-id="${it.track_id}" data-artist-id="${it.artist_id}" data-artist="${esc(it.artist)}" data-track="${esc(it.track)}">Choose…</button></span></div>`;
  }).join('');
  const ex = d.ext?.enabled && d.ext.total ? `<div class="muted" style="font-size:13px;margin-top:4px">Deezer / iTunes second opinion: ${fmt(d.ext.checked)} of ${fmt(d.ext.total)} tracks checked${d.ext.running ? ' (running)' : ''}. A suggestion two sources agree on counts; a single Deezer or iTunes hit is shown but not applied in bulk.</div>` : '';
  return `<div class="cu-head"><div><b class="num">${fmt(d.total)}</b> tracks have scrobbles without an album (<span class="num">${fmt(d.scrobbles)}</span> scrobbles), <span class="num">${fmt(d.with_suggestion)}</span> with a suggestion.${ex}</div>
    <div class="cu-act">${!artistId && !search && !only && d.with_suggestion ? `<button class="pri" data-ad="na-all" data-n="${d.with_suggestion}">Apply all ${fmt(d.with_suggestion)} suggestions</button>` : ''}${bulk}</div></div>
    <div class="bar-tools"><input type="search" id="naq" value="${esc(search)}" placeholder="Search track or artist" data-base="${esc(base.replace(/&q=[^&]*/, ''))}">
      <label class="chk" style="margin:0"><input type="checkbox" id="naonly" ${only ? 'checked' : ''}> Only with a suggestion</label>
      ${artistId ? '<a class="btn" href="#/cleanup?tab=noalbum">Show all artists</a>' : ''}</div>
    ${d.items.length ? `<div class="na head"><span>Track</span><span>Artist</span><span class="cn">No album</span><span>Suggested album</span><span></span></div>${rows}${pager(base, page, d.total)}` : '<div class="muted" style="padding:30px 0">Nothing here. 🎉</div>'}`;
}

async function compTab(q) {
  const page = pageNo(q), search = q.get('q') || '';
  const d = await F.api('/api/admin/compilations', { limit: PS, offset: page * PS, q: search });
  const base = `#/cleanup?tab=comp${search ? `&q=${encodeURIComponent(search)}` : ''}`;
  const rows = d.items.map(it => {
    const s = it.suggestion;
    return `<div class="na">
      <span class="tt">${link('track', it.track_id, it.track)}</span>
      <span class="ar">${link('artist', it.artist_id, it.artist)}</span>
      <span class="cn num" title="Scrobbles filed under the compilation">${fmt(it.n)}</span>
      <span class="sg">${link('album', it.album_id, it.album)}${s ? ` → <b>${esc(s.album)}</b> <i>${esc(s.source)}${s.n ? ` · ${fmt(s.n)}×` : ''}</i>` : ' <i class="muted">· no suggestion</i>'}</span>
      <span class="ac">${s ? `<button data-ad="comp-apply" data-id="${it.track_id}" data-from="${it.album_id}" data-album="${s.album_id ?? ''}" data-name="${esc(s.album)}">Apply</button>` : ''}<button data-ad="comp-choose" data-id="${it.track_id}" data-from="${it.album_id}" data-artist-id="${it.artist_id}" data-artist="${esc(it.artist)}" data-track="${esc(it.track)}">Choose…</button></span></div>`;
  }).join('');
  return `<div class="cu-head"><div><b class="num">${fmt(d.total)}</b> tracks are filed under <b class="num">${fmt(d.albums)}</b> albums MusicBrainz marks as compilations (<span class="num">${fmt(d.scrobbles)}</span> scrobbles), <span class="num">${fmt(d.with_suggestion)}</span> with a suggestion for the original album.
      <div class="muted" style="font-size:13px;margin-top:4px">Only the scrobbles under the compilation move; nothing changes without your click. The list grows as MusicBrainz lookups run.</div></div></div>
    <div class="bar-tools"><input type="search" id="compq" value="${esc(search)}" placeholder="Search track, artist or album" data-base="#/cleanup?tab=comp"></div>
    ${d.items.length ? `<div class="na head"><span>Track</span><span>Artist</span><span class="cn">Scrobbles</span><span>Compilation → original album</span><span></span></div>${rows}${pager(base, page, d.total)}` : '<div class="muted" style="padding:30px 0">Nothing here. 🎉</div>'}`;
}

async function dupsTab(q) {
  const kind = q.get('kind') || 'artist';
  const d = await F.api('/api/admin/duplicates', { kind });
  ST.groups = {};
  const sub = ['artist', 'album', 'track'].map(k => `<a class="segb ${k === kind ? 'on' : ''}" href="#/cleanup?tab=dups&kind=${k}">${k[0].toUpperCase() + k.slice(1)}s</a>`).join('');
  const cards = d.groups.map(g => {
    ST.groups[g.gkey] = g;
    return `<div class="dup" data-g="${g.gkey}">
      <div class="dup-h"><span class="muted">${esc(g.why)}${g.artist ? ` · ${link('artist', g.artist_id, g.artist)}` : ''}</span><span class="num muted">${fmt(g.scrobbles)} scrobbles</span></div>
      ${g.members.map((m, i) => `<label class="dm"><input type="radio" name="k${g.gkey}" value="${m.id}" ${(g.pick ?? g.members[0].id) === m.id ? 'checked' : ''}><span class="nm">${link(kind, m.id, m.name)}${m.spotify ? ` <i class="src" title="${m.spotify >= m.scrobbles ? 'Only from Spotify' : `${fmt(m.spotify)} from Spotify`}">●</i>` : ''}</span><span class="num muted">${fmt(m.scrobbles)}</span></label>`).join('')}
      <div class="dup-a"><button data-ad="dup-mark" data-g="${g.gkey}">Merge others into the selected</button><button data-ad="dup-no" data-g="${g.gkey}">Not duplicates</button></div></div>`;
  }).join('');
  ST.marked = new Set();
  const bar = `<div class="dup-bar" id="dupbar" hidden><span id="dupbar-t"></span><button data-ad="dup-clear">Clear</button><button class="pri" data-ad="dup-apply">Apply selected</button></div>`;
  return `<div><div class="seg" style="margin-bottom:18px">${sub}</div></div>${d.groups.length ? `<div class="cu-act" style="margin:0 0 14px"><button data-ad="dup-all">Mark all for merge</button></div>` : ''}${bar}${d.groups.length ? `<p class="muted" style="margin:0 0 14px">${d.groups.length}${d.groups.length >= 300 ? '+' : ''} groups${d.groups.some(g => g.spotify) ? `: the ${fmt(d.groups.filter(g => g.spotify).length)} with a name that only came from Spotify (<i class="src">●</i>) first, with Spotify's spelling preselected (unless it only adds a remaster / edition tag), then the rest largest first` : ', largest first'}. Pick the correct spelling in each group and mark it for merging; mark as many as you like, then <b>Apply selected</b> merges them all in one rebuild. Names are never merged without that click.</p>${cards}` : '<div class="muted" style="padding:30px 0">No duplicates found. 🎉</div>'}`;
}

const dupKeep = g => +document.querySelector(`.dup[data-g="${g.gkey}"] input:checked`).value;
function dupMark(gkey, on) {
  const g = ST.groups[gkey], card = document.querySelector(`.dup[data-g="${gkey}"]`);
  if (!g || !card) return false;
  if (on) {  // a name may be in two groups (similar-name pairs): merging both at once would chain, so refuse
    const ids = new Set(g.members.map(m => m.id));
    if ([...ST.marked].some(k => ST.groups[k].members.some(m => ids.has(m.id)))) return false;
    ST.marked.add(gkey);
  } else ST.marked.delete(gkey);
  card.classList.toggle('marked', on);
  const b = card.querySelector('[data-ad=dup-mark]');
  b.classList.toggle('pri', on);
  b.textContent = on ? '✓ Marked for merge' : 'Merge others into the selected';
  const bar = $('#dupbar');
  bar.hidden = !ST.marked.size;
  $('#dupbar-t').textContent = `${ST.marked.size} group${ST.marked.size === 1 ? '' : 's'} marked`;
  return true;
}

async function mbTab(q) {
  const kind = q.get('kind') || 'artist', page = pageNo(q);
  const d = await F.api('/api/admin/mb-missing', { kind, limit: PS, offset: page * PS });
  const sub = ['artist', 'album', 'track'].map(k => `<a class="segb ${k === kind ? 'on' : ''}" href="#/cleanup?tab=mb&kind=${k}">${k[0].toUpperCase() + k.slice(1)}s</a>`).join('');
  const dgOn = d.discogs?.enabled && kind !== 'track';
  const DG = { ok: ['Discogs ✓', 'ok', 'Discogs found it; its data shows in About'], none: ['Discogs ✗', 'no', 'Discogs found nothing either'],
    ambiguous: ['Discogs ?', 'no', 'Discogs has several candidates and none was picked: open it and link the right Discogs page'] };
  const dg = it => {
    if (!dgOn && !it.discogs) return '';
    const [l, c, t] = DG[it.discogs] || ['Discogs …', 'q', 'Discogs is not asked yet'];
    return it.discogs_url ? `<a class="src-p ${c}" href="${esc(it.discogs_url)}" target="_blank" rel="noopener noreferrer" title="${esc(t)}">${l}</a>` : `<span class="src-p ${c}" title="${esc(t)}">${l}</span>`;
  };
  const note = kind === 'track' ? '' : dgOn ? ' Discogs is asked about each of these next; the pill shows what it found.' : ' With a Discogs token (see README) FoundFM also asks Discogs about these.';
  return `<div><div class="seg" style="margin-bottom:14px">${sub}</div></div><p class="muted" style="margin:0 0 14px">MusicBrainz found nothing for these — often a typo, a missing space or a duplicate. Open one and use Rename or Merge. Lookups run in the background, so this list fills up as they finish.${note}</p>
    ${d.items.length ? d.items.map(it => `<div class="row mbm-row"><div class="tx"><b>${link(kind, it.id, it.name)}</b>${it.artist ? `<i>${esc(it.artist)}</i>` : ''}</div><span class="mbm-dg">${dg(it)}</span><span class="cn">${fmt(it.n)}</span></div>`).join('') + pager(`#/cleanup?tab=mb&kind=${kind}`, page, d.total) : '<div class="muted" style="padding:30px 0">Nothing yet.</div>'}`;
}

async function history() {
  const d = await F.api('/api/admin/history');
  const when = ts => new Date(ts * 1000).toLocaleString('en-GB', { timeZone: F.tz(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  return `<div class="page-h"><p class="muted" style="margin:0 0 18px">Newest first. Undo takes a change out of the library; Redo puts it back. Nothing here touches your CSV.</p></div>
    ${d.items.length ? d.items.map(o => `<div class="hist-row ${o.undone ? 'undone' : ''}"><span class="muted num dt">${when(o.ts)}</span><span class="lb">${esc(o.label)}${o.status && o.status !== 'applied' ? ` <i class="warnt">${esc(o.status)}</i>` : ''}</span>
      <button data-ad="${o.undone ? 'redo' : 'undo'}" data-op="${o.id}">${o.undone ? 'Redo' : 'Undo'}</button></div>`).join('') : '<div class="muted">No edits yet.</div>'}`;
}

/* ---------------------------------------------------------------- Spotify */
async function spotifyPage() {
  const s = await F.api('/api/admin/spotify');
  const when = ts => ts ? new Date(ts * 1000).toLocaleString('en-GB', { timeZone: F.tz(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : 'never';
  const head = `<div class="page-h"><p class="muted" style="margin:0 0 18px">Scrobbles what you play on Spotify into the library, next to your Last.fm export. A play that is already in the CSV (same artist and track within 3 minutes) is not added twice. See the README for setting up your Spotify app.</p></div>`;
  let conn;
  if (!s.enabled) conn = '<p>Spotify is switched off on this instance (<code>FOUNDFM_NO_SPOTIFY</code>).</p>';
  else if (!s.configured) conn = `<p>Not set up yet: create a Spotify app with the redirect URI <code>${esc(s.redirect_uri)}</code>, put its Client ID in <code>data/config.json</code> as <code>spotify_client_id</code>, and restart FoundFM.</p>`;
  else if (s.connected) conn = `<p><b>Connected.</b> FoundFM asks Spotify for your recently played tracks every ${fmt(s.poll_minutes)} min while it runs.</p>
    <div class="cu-act"><button class="pri" data-ad="sp-poll">Check now</button><button data-ad="sp-off">Disconnect</button></div>`;
  else conn = `<p>Not connected.</p><div class="cu-act"><button class="pri" data-ad="sp-on">Connect Spotify</button></div>`;
  const tiles = `<div class="tiles" style="margin:18px 0">
    ${tile(fmt(s.in_library), 'Spotify scrobbles in the library')}
    ${tile(fmt(s.plays.live), 'Played live')}
    ${tile(fmt(s.plays.import), 'From history files')}
    ${tile(esc(when(s.last_poll)), 'Last check')}</div>`;
  const err = s.last_error ? `<p class="warnt" id="sp-err">Last error: ${esc(s.last_error)}</p>` : '';
  const imp = `<h2 style="margin:30px 0 8px">Import your streaming history</h2>
    <p class="muted" style="margin:0 0 12px">Spotify only remembers your last 50 plays, so older listening comes from the files Spotify sends you: Account → Privacy → <i>Extended streaming history</i>. Add the <code>Streaming_History_Audio_*.json</code> files; importing the same file again adds nothing.</p>
    <div class="drop" id="sp-drop">Drop the files here, or <label class="lnk">choose files<input type="file" id="sp-file" accept=".json,application/json" multiple hidden></label></div>
    <p class="muted" id="sp-res" style="font-size:13px;margin:10px 0 0">${s.plays.import_not_counted ? `${fmt(s.plays.import_not_counted)} imported plays did not count (shorter than 4 minutes, not played to the end and track length unknown).` : ''}</p>`;
  return head + conn + err + tiles + imp;
}
async function spImport(files) {
  const list = [...files].filter(f => /\.json$/i.test(f.name));
  if (!list.length) return toast('Choose the Streaming_History_Audio_*.json files', { warn: true });
  const done = busy(`Importing ${list.length} file(s) and rebuilding the library…`);
  const sum = { added: 0, already: 0, not_counted: 0 };
  try {
    let last;
    for (const f of list) {
      last = await post('/api/admin/spotify/import', null, await f.text());
      for (const k in sum) sum[k] += last[k];
    }
    done();
    await F.reload('#/spotify');
    toast(`${fmt(sum.added)} plays added, ${fmt(sum.already)} already there, ${fmt(sum.not_counted)} did not count · ${fmt(last.in_library)} Spotify scrobbles in the library`, { ms: 15000 });
  } catch (e) { done(); toast(esc(e.message), { warn: true }); F.route(); }
}
const tile = (v, l) => `<div class="tile"><b class="num">${v}</b><span>${l}</span></div>`;

/* ---------------------------------------------------------------- events */
const H = {
  toggle() { try { localStorage.setItem(LS, isOn() ? '0' : '1'); } catch { /* ignore */ } if (!isOn()) DEL.clear(); apply(); delBar(); F.rerender(); },
  rename: b => renameDialog(b.dataset.kind, +b.dataset.id, b.dataset.name),
  merge: b => mergeDialog(b.dataset.kind, +b.dataset.id, b.dataset.name, b.dataset.artistId ? +b.dataset.artistId : null),
  setalbum: b => setAlbumDialog([+b.dataset.id], +b.dataset.artistId, b.dataset.artist, `Album for “${b.dataset.name}”.`),
  deltrack: b => deleteTracksDialog(new Map([[+b.dataset.id, { name: b.dataset.name, artist: b.dataset.artist }]])),
  'del-clear': () => { DEL.clear(); document.querySelectorAll('.tpick').forEach(x => { x.checked = false; }); delBar(); },
  'del-go': () => deleteTracksDialog(DEL),
  relink: b => relinkDialog(b.dataset.kind, +b.dataset.id, b.dataset.name, b.dataset.artist),
  dglink: b => discogsDialog(b.dataset.kind, +b.dataset.id, b.dataset.name, b.dataset.artist),
  image: b => imageDialog(b.dataset.kind, +b.dataset.id, b.dataset.name),
  hide: b => hideDialog(+b.dataset.t, +b.dataset.ts, b.dataset.label),
  refresh: async b => {
    b.disabled = true;
    try { await post('/api/admin/refresh', { kind: b.dataset.kind, id: +b.dataset.id }); }
    catch (e) { b.disabled = false; return toast(esc(e.message), { warn: true }); }
    loadSources(b.closest('.srcs'), true);
  },
  'na-apply': b => runOps([{ type: 'set_album', tracks: [+b.dataset.id], album_id: b.dataset.album ? +b.dataset.album : null, album_name: b.dataset.album ? null : b.dataset.name, scope: 'missing' }], 'Album set'),
  'comp-apply': b => runOps([{ type: 'set_album', tracks: [+b.dataset.id], album_id: b.dataset.album ? +b.dataset.album : null, album_name: b.dataset.album ? null : b.dataset.name, from_album_id: +b.dataset.from }], 'Moved to the original album'),
  'comp-choose': b => setAlbumDialog([+b.dataset.id], +b.dataset.artistId, b.dataset.artist, `Original album for “${b.dataset.track}”.`, +b.dataset.from),
  'na-choose': b => setAlbumDialog([+b.dataset.id], +b.dataset.artistId, b.dataset.artist, `Album for “${b.dataset.track}”.`),
  'na-bulk': b => setAlbumDialog(b.dataset.ids.split(',').map(Number), +b.dataset.artistId, b.dataset.artist, `Album for ${b.dataset.ids.split(',').length} tracks.`),
  'na-all': b => modal('Apply all suggestions', `<p style="margin:0 0 8px">This sets the album for <b>${fmt(b.dataset.n)}</b> tracks that have no album on some scrobbles, using the album the same track already has on its other scrobbles (or the MusicBrainz tracklist).</p><p class="muted" style="margin:0">One undo step reverts all of it.</p>`, [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Apply all', cls: 'pri', onClick: async ({ close }) => { close(); await runOps([{ type: 'apply_suggestions' }], 'Suggestions applied'); } },
  ]),
  'dup-mark': b => { if (!dupMark(b.dataset.g, !ST.marked.has(b.dataset.g))) toast('One of these names is already in another marked group; apply that one first.', { warn: true }); },
  'dup-all': () => {
    let skipped = 0;
    for (const k of Object.keys(ST.groups)) if (!ST.marked.has(k) && !dupMark(k, true)) skipped++;
    if (skipped) toast(`${skipped} group(s) share a name with another marked group and were left unmarked.`, { warn: true, ms: 6000 });
  },
  'dup-clear': () => { for (const k of [...ST.marked]) dupMark(k, false); },
  'dup-apply': () => {
    const groups = [...ST.marked].map(k => ST.groups[k]);
    const ops = groups.flatMap(g => { const keep = dupKeep(g); return g.members.filter(m => m.id !== keep).map(m => ({ type: 'merge', kind: g.kind, from: m.id, into: keep })); });
    const moved = groups.reduce((s, g) => s + g.members.filter(m => m.id !== dupKeep(g)).reduce((t, m) => t + m.scrobbles, 0), 0);
    const list = groups.slice(0, 12).map(g => `<li>${g.members.filter(m => m.id !== dupKeep(g)).map(m => esc(m.name)).join(', ')} → <b>${esc(g.members.find(m => m.id === dupKeep(g)).name)}</b></li>`).join('');
    modal('Merge selected', `<ul style="margin:0;padding-left:18px">${list}</ul>${groups.length > 12 ? `<p class="muted" style="margin:6px 0 0">…and ${groups.length - 12} more groups.</p>` : ''}<p class="muted" style="margin:8px 0 0">${fmt(groups.length)} groups, ${fmt(ops.length)} names, ${fmt(moved)} scrobbles move over. One rebuild; undo is one click.</p>`, [
      { label: 'Cancel', onClick: ({ close }) => close() },
      { label: 'Merge all', cls: 'pri', onClick: async ({ close }) => { close(); await runOps(ops, `Merged ${groups.length} groups`); } },
    ]);
  },
  async 'dup-no'(b) {
    const g = ST.groups[b.dataset.g];
    try { await post('/api/admin/dismiss', { kind: g.kind, gkey: g.gkey }); dupMark(g.gkey, false); b.closest('.dup').remove(); delete ST.groups[g.gkey]; } catch (e) { toast(esc(e.message), { warn: true }); }
  },
  undo: b => undoOps([+b.dataset.op], true),
  redo: b => undoOps([+b.dataset.op], false),
  async 'sp-on'() {
    try { location.href = (await post('/api/admin/spotify/connect', {})).url; } catch (e) { toast(esc(e.message), { warn: true }); }
  },
  'sp-off': () => modal('Disconnect Spotify', '<p style="margin:0">FoundFM forgets its Spotify login and stops checking. Plays already added stay in the library.</p>', [
    { label: 'Cancel', onClick: ({ close }) => close() },
    { label: 'Disconnect', cls: 'danger', onClick: async ({ close }) => { close(); try { await post('/api/admin/spotify/disconnect', {}); F.route(); } catch (e) { toast(esc(e.message), { warn: true }); } } },
  ]),
  async 'sp-poll'() {
    const done = busy('Asking Spotify…');
    try { const r = await post('/api/admin/spotify/poll', {}); done(); await F.reload('#/spotify'); toast(r.added ? `${fmt(r.added)} new plays` : 'Nothing new', { ms: 4000 }); }
    catch (e) { done(); toast(esc(e.message), { warn: true }); F.route(); }
  },
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-ad]');
  if (b && H[b.dataset.ad]) { e.preventDefault(); H[b.dataset.ad](b); }
});
document.addEventListener('dragover', e => { if (e.target.closest?.('#sp-drop')) { e.preventDefault(); e.target.closest('#sp-drop').classList.add('over'); } });
document.addEventListener('dragleave', e => { e.target.closest?.('#sp-drop')?.classList.remove('over'); });
document.addEventListener('drop', e => { if (e.target.closest?.('#sp-drop')) { e.preventDefault(); spImport(e.dataTransfer.files); } });
document.addEventListener('change', e => {
  if (e.target.classList?.contains('tpick')) {
    const d = e.target.dataset;
    if (e.target.checked) DEL.set(+d.id, { name: d.name, artist: d.artist }); else DEL.delete(+d.id);
    document.querySelectorAll(`.tpick[data-id="${d.id}"]`).forEach(x => { x.checked = e.target.checked; });
    delBar();
  }
  if (e.target.id === 'sp-file') spImport(e.target.files);
  if (e.target.id === 'naonly') {
    const base = $('#naq').dataset.base.replace(/&only=1/, '');
    location.hash = base + (e.target.checked ? '&only=1' : '') + ($('#naq').value.trim() ? `&q=${encodeURIComponent($('#naq').value.trim())}` : '');
  }
});
document.addEventListener('keydown', e => {
  if (e.target.id === 'compq' && e.key === 'Enter') {
    location.hash = e.target.dataset.base + (e.target.value.trim() ? `&q=${encodeURIComponent(e.target.value.trim())}` : '');
  }
  if (e.target.id === 'naq' && e.key === 'Enter') {
    const base = e.target.dataset.base.replace(/&only=1/, '');
    location.hash = base + ($('#naonly').checked ? '&only=1' : '') + (e.target.value.trim() ? `&q=${encodeURIComponent(e.target.value.trim())}` : '');
  }
});

window.FFM_ADMIN = {
  on: isOn, entityBar, rowTool, pick, post, toast, busy, modal,
  afterRender() { apply(); delBar(); const s = $('.srcs'); if (s && isOn()) loadSources(s); },
};
window.FFM_PAGES = {
  cleanup: async (token, q) => cleanup(token, q),
  history: async () => history(),
  spotify: async () => spotifyPage(),
};
})();
