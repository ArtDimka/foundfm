/* FoundFM front-end: hash-routed, no build step, no external requests. */
(() => {
'use strict';

let TZ = 'UTC', TZ_OFF = 0;
const DAY = 86400;
const $ = (s, el = document) => el.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Number(n || 0).toLocaleString('en-US');
let dateFmt, dtFmt;
function initTz(name, offset) {
  TZ = name; TZ_OFF = offset;
  dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
  dtFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}
initTz('UTC', 0);
const fdate = ts => dateFmt.format(ts * 1000);
const fdt = ts => dtFmt.format(ts * 1000).replace(',', '');
const clean = o => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== null && v !== undefined && v !== ''));

async function api(path, params) {
  const qs = new URLSearchParams(clean(params)).toString();
  const r = await fetch(path + (qs ? '?' + qs : ''));
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

let S = null;          // /api/summary
let YEARS = [];        // /api/years items
const SING = { artists: 'artist', albums: 'album', tracks: 'track' };

/* ---------------------------------------------------------------- period */
const PERIODS = [['7d', '7D', 7], ['1m', '1M', 30], ['3m', '3M', 91], ['6m', '6M', 182], ['12m', '12M', 365], ['all', 'All', 0]];
let period = (() => { try { return localStorage.getItem('ffm.period') || '12m'; } catch { return '12m'; } })();

function yearRange(y) {
  const off = TZ_OFF;
  return { from: Date.UTC(y, 0, 1) / 1000 - off, to: Date.UTC(y + 1, 0, 1) / 1000 - off - 1 };
}
function periodRange() {
  if (period === 'all') return { from: null, to: null, label: `${fdate(S.first_ts)} – ${fdate(S.last_ts)}` };
  if (/^y\d{4}$/.test(period)) {
    const r = yearRange(+period.slice(1));
    return { ...r, label: period.slice(1) };
  }
  const p = PERIODS.find(x => x[0] === period) || PERIODS[4];
  const to = S.last_ts, from = to - p[2] * DAY;
  return { from, to, label: `${fdate(from)} – ${fdate(to)}` };
}
let keepScroll = false;
function setPeriod(p) {
  period = p; keepScroll = true;
  try { localStorage.setItem('ffm.period', p); } catch { /* private mode */ }
  route();
}
function periodBar() {
  const yr = /^y(\d{4})$/.test(period) ? period.slice(1) : '';
  const opts = YEARS.slice().reverse().map(y => `<option value="${y.year}" ${String(y.year) === yr ? 'selected' : ''}>${y.year}</option>`).join('');
  const r = periodRange();
  return `<div><div class="seg" id="pbar">${PERIODS.map(p => `<button data-p="${p[0]}" class="${period === p[0] ? 'on' : ''}">${p[1]}</button>`).join('')}
    <select id="ysel" class="${yr ? 'on' : ''}" aria-label="Year"><option value="">Year</option>${opts}</select></div>
    <div class="range">${esc(r.label)}${period !== 'all' && !yr ? ' · counted back from the last scrobble' : ''}</div></div>`;
}

/* ---------------------------------------------------------------- art + image loader */
const hue = id => (id * 47) % 360;
const initials = n => (String(n).match(/[\p{L}\p{N}]+/gu) || ['?']).slice(0, 2).map(w => w[0]).join('').toUpperCase();
function art(kind, id, name, shape = 'sq', size) {
  const cls = kind === 'artist' ? 'round' : shape;
  return `<div class="art ${cls}" style="--h:${hue(id)}${size ? `;--s:${size}px` : ''}" data-img="${kind}/${id}"><span class="ini">${esc(initials(name))}</span></div>`;
}
let imgEpoch = (() => { try { return +localStorage.getItem('ffm.imgv') || 0; } catch { return 0; } })();
const bumpImg = () => { imgEpoch = Date.now(); urlCache.clear(); tmpCache.clear(); try { localStorage.setItem('ffm.imgv', imgEpoch); } catch { /* ignore */ } };
const urlCache = new Map();
const tmpCache = new Map();   // provisional answers (a track's fallback image), good for TMP_MS
const TMP_MS = 20000;
const imgQ = []; let imgActive = 0;
const io = new IntersectionObserver(es => es.forEach(e => {
  if (e.isIntersecting) { io.unobserve(e.target); imgQ.push([e.target, 0]); pump(); }
}), { rootMargin: '300px' });
function hookImages(root = document) {
  root.querySelectorAll('[data-img]:not([data-hooked])').forEach(el => { el.dataset.hooked = '1'; io.observe(el); });
}
function show(el, url) {
  if (!el.isConnected) return;
  const im = new Image(); im.alt = ''; im.src = url;
  im.onload = () => im.classList.add('in');
  el.appendChild(im);
}
function pump() {
  while (imgActive < 4 && imgQ.length) {
    const [el, tries] = imgQ.shift();
    if (!el.isConnected) continue;
    const key = el.dataset.img;
    if (urlCache.has(key)) { const u = urlCache.get(key); if (u) show(el, u); continue; }
    const tmp = tmpCache.get(key);
    if (tmp && Date.now() - tmp.t < TMP_MS) { if (tmp.u) show(el, tmp.u); continue; }
    imgActive++;
    fetch('/img/' + key + (imgEpoch ? `?v=${imgEpoch}` : '')).then(async r => {
      // a track borrowing its artist's image (or having none) is provisional: the album's cover may arrive later
      const final = r.headers.get('X-Img-Final') !== '0';
      const keep = (u) => (final ? urlCache.set(key, u) : tmpCache.set(key, { u, t: Date.now() }));
      if (r.status === 200) { const u = URL.createObjectURL(await r.blob()); keep(u); show(el, u); }
      else if (r.status === 202 && tries < 10) setTimeout(() => { imgQ.push([el, tries + 1]); pump(); }, 1200 + tries * 500);
      else if (r.status === 404) keep(null);
    }).catch(() => { }).finally(() => { imgActive--; pump(); });
  }
}

/* ---------------------------------------------------------------- charts */
function niceStep(m, ticks = 4) {
  const raw = Math.max(m, 1) / ticks, p = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].map(x => x * p).find(s => s >= raw)) || p * 10;
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function keyLabel(k, unit) {
  if (unit === 'year' || unit === 'raw') return k;
  if (unit === 'month') { const [y, m] = k.split('-'); return `${MON[+m - 1]} ${y}`; }
  const [y, m, d] = k.split('-'); return `${+d} ${MON[+m - 1]} ${y}`;
}
function axisLabel(k, unit) {
  if (unit === 'year' || unit === 'raw') return k;
  if (unit === 'month') { const [y, m] = k.split('-'); return `${MON[+m - 1]} '${y.slice(2)}`; }
  const [, m, d] = k.split('-'); return `${+d} ${MON[+m - 1]}`;
}
function barChart(items, { unit = 'month', h = 190, W = 1100, noun = 'scrobbles', link } = {}) {
  if (!items.length) return '<div class="muted" style="padding:30px 0;text-align:center">No scrobbles in this period</div>';
  const L = 44, B = 22, T = 8, pw = W - L - 6, ph = h - B - T;
  const max = Math.max(...items.map(i => i.c), 1), step = niceStep(max), top = Math.ceil(max / step) * step;
  const n = items.length, bw = pw / n, gap = Math.min(bw * 0.2, 3);
  let g = '';
  for (let v = 0; v <= top + 1e-9; v += step) {
    const y = T + ph - (v / top) * ph;
    g += `<line class="gl" x1="${L}" x2="${W - 6}" y1="${y}" y2="${y}"/><text class="ax" x="${L - 8}" y="${y + 4}" text-anchor="end">${fmt(v)}</text>`;
  }
  const every = Math.max(1, Math.ceil(n / 9));
  let bars = '', xs = '';
  items.forEach((it, i) => {
    const x = L + i * bw, bh = (it.c / top) * ph, tip = `<b>${fmt(it.c)}</b> ${noun} · ${keyLabel(it.k, unit)}`;
    // a chart with a handful of slots must not turn into one wall of colour: bars are at most 56 units wide, centred in their slot
    const bwid = Math.max(Math.min(bw - gap, 56), 1);
    if (it.c > 0) bars += `<rect class="b" x="${x + (bw - bwid) / 2}" y="${T + ph - bh}" width="${bwid}" height="${Math.max(bh, 1)}" rx="1.5"/>`;
    bars += `<rect class="hit" ${link ? `data-go="${esc(link(it))}" style="cursor:pointer"` : ''} data-tip="${esc(tip)}" x="${x}" y="${T}" width="${bw}" height="${ph}"/>`;
    if (i % every === 0) xs += `<text class="ax" x="${x + bw / 2}" y="${h - 5}" text-anchor="middle">${esc(axisLabel(it.k, unit))}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="Bar chart">${g}${bars}${xs}</svg>`;
}
function smallBars(values, labels, { h = 170, noun = 'scrobbles' } = {}) {
  return barChart(values.map((c, i) => ({ k: labels[i], c })), { unit: 'raw', h, W: 540, noun });
}
function heatmap(year, days) {
  const cell = 14, gap = 3, L = 30, T = 18;
  const jan1 = new Date(Date.UTC(year, 0, 1)), dec31 = new Date(Date.UTC(year, 11, 31));
  const off = (jan1.getUTCDay() + 6) % 7;   // Monday-first
  const cols = Math.ceil((off + ((dec31 - jan1) / 864e5 | 0) + 1) / 7);
  const vals = Object.values(days).filter(v => v > 0).sort((a, b) => a - b);
  const p95 = vals.length ? vals[Math.floor(vals.length * 0.95)] || vals[vals.length - 1] : 1;
  let cells = '', months = '';
  for (let d = new Date(jan1), i = 0; d <= dec31; d = new Date(d.getTime() + 864e5), i++) {
    const idx = off + i, col = Math.floor(idx / 7), row = idx % 7;
    const iso = d.toISOString().slice(0, 10), c = days[iso] || 0;
    const a = c === 0 ? 0 : Math.min(1, 0.22 + 0.78 * (c / p95));
    const fill = c === 0 ? 'var(--surface-2)' : `rgba(255,91,58,${a.toFixed(2)})`;
    cells += `<rect data-tip="${esc(`<b>${fmt(c)}</b> scrobbles · ${keyLabel(iso, 'day')}`)}" x="${L + col * (cell + gap)}" y="${T + row * (cell + gap)}" width="${cell}" height="${cell}" rx="3" fill="${fill}"/>`;
    if (d.getUTCDate() === 1) months += `<text class="ax" x="${L + col * (cell + gap)}" y="11">${MON[d.getUTCMonth()]}</text>`;
  }
  const wd = ['Mon', '', 'Wed', '', 'Fri', '', ''].map((t, r) => t ? `<text class="ax" x="0" y="${T + r * (cell + gap) + 11}">${t}</text>` : '').join('');
  const w = L + cols * (cell + gap), h = T + 7 * (cell + gap);
  return `<div class="heat"><svg viewBox="0 0 ${w} ${h}" style="min-width:${Math.min(w, 760)}px" role="img" aria-label="Activity calendar ${year}">${months}${wd}${cells}</svg></div>`;
}

/* tooltip + click-through on charts */
const tip = $('#tip');
document.addEventListener('mouseover', e => {
  const t = e.target.closest('[data-tip]');
  if (!t) return;
  tip.innerHTML = t.getAttribute('data-tip'); tip.hidden = false;
});
document.addEventListener('mousemove', e => {
  if (tip.hidden) return;
  const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8);
  tip.style.left = x + 'px'; tip.style.top = (e.clientY - 34) + 'px';
});
document.addEventListener('mouseout', e => { if (e.target.closest('[data-tip]')) tip.hidden = true; });
document.addEventListener('click', e => {
  const go = e.target.closest('[data-go]');
  if (go) { location.hash = go.getAttribute('data-go'); return; }
  const pb = e.target.closest('#pbar button');
  if (pb) setPeriod(pb.dataset.p);
  if (!e.target.closest('.search')) hideResults();
});
document.addEventListener('change', e => {
  if (e.target.id === 'ysel') setPeriod(e.target.value ? 'y' + e.target.value : '12m');
});

/* ---------------------------------------------------------------- components */
const link = (kind, id, text, cls = '') => `<a href="#/${kind}/${id}" class="${cls}">${esc(text)}</a>`;

function rows(items, type, max) {
  const k = SING[type];
  return `<div class="rows">${items.map(it => { const pk = k === 'track' && window.FFM_ADMIN ? FFM_ADMIN.pick(it) : ''; return `
    <div class="row${pk ? ' pk' : ''}">
      ${pk}<span class="rk">${it.rank}</span>
      ${art(k, it.id, it.name, 'sq')}
      <div class="tx"><b>${link(k, it.id, it.name)}</b>${it.artist ? `<i>${link('artist', it.artist_id, it.artist)}</i>` : ''}</div>
      <div class="bar"><u style="width:${Math.max(2, (it.c / (max || 1)) * 100)}%"></u></div>
      <span class="cn">${fmt(it.c)}</span>
    </div>`; }).join('')}</div>`;
}
function cards(items, type, cls = '') {
  const k = SING[type];
  return `<div class="grid ${cls}">${items.map(it => `
    <a class="card" href="#/${k}/${it.id}">
      ${art(k, it.id, it.name, 'sq', 120)}
      <div class="nm">${esc(it.name)}</div>
      ${it.artist ? `<div class="sub">${esc(it.artist)}</div>` : ''}
      <div class="ct">${fmt(it.c)} scrobbles</div>
    </a>`).join('')}</div>`;
}
function histList(items, { head = true } = {}) {
  if (!items.length) return '<div class="muted" style="padding:24px 10px">Nothing found</div>';
  return `<div class="hist">${head ? `<div class="hr head"><span></span><span>Track</span><span>Artist</span><span>Album</span><span style="text-align:right">Scrobbled</span>${window.FFM_ADMIN?.on() ? '<span></span>' : ''}</div>` : ''}${items.map(it => `
    <div class="hr">
      ${art('track', it.track_id, it.track, 'sq', 36)}
      <span class="tt">${link('track', it.track_id, it.track)}</span>
      <span class="ar col">${link('artist', it.artist_id, it.artist)}</span>
      <span class="al">${it.album_id ? link('album', it.album_id, it.album) : ''}</span>
      <span class="when" title="${esc(fdt(it.ts))}${it.source ? ` · from ${it.source === 'spotify:import' ? 'Spotify history import' : 'Spotify'}` : ''}">${it.source ? '<i class="src" aria-label="from Spotify">●</i> ' : ''}${esc(fdt(it.ts))}</span>${window.FFM_ADMIN ? FFM_ADMIN.rowTool(it) : ''}
    </div>`).join('')}</div>`;
}
const sec = (title, body, more) => `<section class="sec"><div class="sec-h"><h2>${title}</h2>${more ? `<a href="${more[0]}">${more[1]}</a>` : ''}</div>${body}</section>`;
const tile = (v, l, title = '') => `<div class="tile"${title ? ` title="${esc(title)}"` : ''}><b class="num">${v}</b><span>${l}</span></div>`;
function dur(L) {   // L = {est_seconds, coverage}
  if (!L || !L.est_seconds) return ['—', 'No track length is known yet (MusicBrainz lookups are still running, or it has none for these tracks)'];
  const h = L.est_seconds / 3600;
  const v = h >= 100 ? fmt(Math.round(h)) + ' h' : h >= 1 ? h.toFixed(1) + ' h' : Math.round(L.est_seconds / 60) + ' min';
  const pct = Math.round(L.coverage * 100);
  return [(pct < 100 ? '≈ ' : '') + v, `Based on ${pct}% of scrobbles with a known track length (MusicBrainz, else Discogs, else Deezer)${pct < 100 ? '; the rest is extrapolated' : ''}`];
}
const timeTile = L => { const [v, t] = dur(L); return tile(v, 'Time listened', t); };

const MBF = (k, v) => v ? `<div class="kv"><span>${k}</span><b>${esc(v)}</b></div>` : '';
const chips = (arr, cls = '') => arr && arr.length ? `<div class="chips ${cls}">${arr.map(x => `<span>${esc(x)}</span>`).join('')}</div>` : '';
function mmss(ms) { if (!ms) return ''; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
// Discogs: the fallback for artists / albums MusicBrainz has no match for (shown only then, labelled as such)
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'Link'; } };
function discogsAbout(kind, d) {
  let kv;
  if (kind === 'artist') {
    kv = MBF('Real name', d.realname) + MBF('Also known as', (d.aliases || []).join(', ')) + MBF('Members', (d.members || []).join(', '))
      + MBF('Member of', (d.groups || []).join(', '));
  } else {
    kv = MBF('Released', d.released || d.year) + MBF('Country', d.country) + MBF('Label', (d.labels || []).map(l => l.name + (l.catno && l.catno !== 'none' ? ` (${l.catno})` : '')).join(', '))
      + MBF('Format', (d.formats || []).join('; ')) + MBF('Tracks', d.tracklist?.length) + MBF('Barcode', d.barcode);
  }
  const links = (d.links || []).map(u => `<a class="host" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(host(u))}</a>`).join('');
  const what = { artist: 'artist', master: 'master release', release: 'release' }[d.type];
  return sec('About', `<div class="about">${chips(d.genres, 'g')}${chips(d.styles, 't')}${d.profile ? `<p class="dg-prof">${esc(d.profile)}</p>` : ''}
    <div class="kvs">${kv}</div>
    <div class="links"><a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">Discogs</a>${links}</div>
    <p class="muted dg-src">From Discogs: MusicBrainz has no match for this ${kind}. ${d.pinned ? 'Linked by you' : `Matched by name to a Discogs ${what}`}. Data provided by <a href="${esc(d.url)}" target="_blank" rel="noopener">Discogs</a>.</p></div>`);
}
// Deezer: the last fallback, where neither MusicBrainz nor Discogs has the artist / album
function deezerAbout(kind, d) {
  let kv, extra = '';
  if (kind === 'artist') {
    kv = MBF('Releases on Deezer', d.nb_album) + MBF('Fans on Deezer', d.nb_fan ? fmt(d.nb_fan) : '');
    if (d.releases?.length) extra = `<div class="kv"><span>Latest releases</span><b>${d.releases.map(r => esc([r.title, r.type, (r.date || '').slice(0, 4)].filter(Boolean).join(' · '))).join('<br>')}</b></div>`;
  } else {
    kv = MBF('Release type', d.type) + MBF('Released', d.released) + MBF('Label', d.label) + MBF('Tracks', d.nb_tracks || d.tracklist?.length)
      + MBF('Length', d.duration ? `${Math.round(d.duration / 60)} min` : '') + MBF('UPC', d.upc);
  }
  return sec('About', `<div class="about">${chips(d.genres, 'g')}<div class="kvs">${kv}${extra}</div>
    <div class="links"><a href="${esc(d.link)}" target="_blank" rel="noopener noreferrer">Deezer</a></div>
    <p class="muted dg-src">From Deezer: neither MusicBrainz nor Discogs has this ${kind}. Matched by name.</p></div>`);
}
function aboutBlock(kind, m, dg, dgOn, dgUpd, dz) {
  if (!m && dg) return discogsAbout(kind, dg);
  if (!m && dz && !dgUpd) return deezerAbout(kind, dz);
  if (!m && dgUpd) return sec('About', '<div class="muted">Updating from Discogs… (its data is shown at most six hours old; this page refreshes when the new answer is in)</div>');
  if (!m) return sec('About', `<div class="muted">No MusicBrainz match yet. The lookup runs in the background, most-played first.${kind !== 'track' ? ` Where MusicBrainz finds nothing, FoundFM also asks ${dgOn ? 'Discogs, then Deezer' : 'Deezer'}; their data shows here when they find a clear match.` : ''}</div>`);
  let kv = '';
  if (kind === 'artist') {
    kv = MBF('Type', [m.type, m.gender].filter(Boolean).join(' · ')) + MBF('Country', m.area || m.country) + MBF('Origin', m.begin_area)
      + MBF(m.type === 'Person' ? 'Born' : 'Formed', m.begin) + MBF(m.ended ? 'Ended' : '', m.end) + MBF('Also known as', (m.aliases || []).join(', ')) + MBF('Note', m.disambiguation);
  } else if (kind === 'album') {
    kv = MBF('Release type', [m.type, ...(m.secondary || [])].filter(Boolean).join(' · ')) + MBF('Released', m.date) + MBF('First released', m.first_release)
      + MBF('Country', m.country) + MBF('Label', (m.labels || []).map(l => l.name + (l.catno ? ` (${l.catno})` : '')).join(', ')) + MBF('Format', (m.formats || []).join(', '))
      + MBF('Tracks', m.track_count) + MBF('Barcode', m.barcode) + MBF('Status', m.status);
  } else {
    kv = MBF('Length', mmss(m.length_ms)) + MBF('First released', m.first_release) + MBF('Appears on', m.release_count ? `${m.release_count} release${m.release_count === 1 ? '' : 's'}` : '')
      + MBF('ISRC', (m.isrcs || []).join(', ')) + MBF('Work', (m.works || []).join(', ')) + MBF('Note', m.disambiguation)
      + MBF('Credits', (m.credits || []).map(c => `${c.name} (${c.role})`).join(', '));
  }
  const links = (m.links || []).map(l => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.type)}</a>`).join('');
  const rel = kind === 'track' && m.releases?.length ? `<div class="kv"><span>Releases</span><b>${m.releases.map(r => esc([r.title, r.date].filter(Boolean).join(' · '))).join('<br>')}</b></div>` : '';
  const tl = '';  // the album tracklist lives in the Tracks section (albumTracks)
  return sec('About', `<div class="about">${chips(m.genres, 'g')}${chips((m.tags || []).filter(t => !(m.genres || []).includes(t)), 't')}
    <div class="kvs">${kv}${rel}</div>${tl}
    <div class="links"><a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer">MusicBrainz</a>${links}</div></div>`);
}

/* ---------------------------------------------------------------- pages */
async function pOverview(token) {
  const r = periodRange(), pr = { from: r.from, to: r.to };
  const days = r.from ? (r.to - r.from) / DAY : (S.last_ts - S.first_ts) / DAY;
  const unit = days <= 100 ? 'day' : 'month';
  const [st, ta, tal, tt, tl, rec] = await Promise.all([
    api('/api/period', pr), api('/api/top', { type: 'artists', limit: 6, ...pr }), api('/api/top', { type: 'albums', limit: 8, ...pr }),
    api('/api/top', { type: 'tracks', limit: 8, ...pr }), api('/api/timeline', { unit, ...pr }), api('/api/scrobbles', { limit: 10 }),
  ]);
  if (token !== tokenNow) return null;
  const avg = st.active_days ? (st.scrobbles / st.active_days).toFixed(1) : '0';
  return `
    <div class="hero"><div><h1>${esc(S.user)}</h1>
      <p><span class="num">${fmt(S.total)}</span> scrobbles · ${fdate(S.first_ts).slice(-4)}–${fdate(S.last_ts).slice(-4)} · ${fmt(S.artists)} artists</p></div>
      ${periodBar()}</div>
    <div class="tiles">${tile(fmt(st.scrobbles), 'Scrobbles')}${tile(fmt(st.artists), 'Artists')}${tile(fmt(st.albums), 'Albums')}
      ${tile(fmt(st.tracks), 'Tracks')}${tile(fmt(st.active_days), 'Active days')}${tile(avg, 'Scrobbles / active day')}${timeTile(st.listened)}</div>
    ${sec(`Scrobbles per ${unit}`, `<div class="chart">${barChart(tl.items, { unit })}</div>`)}
    ${sec('Top artists', cards(ta.items, 'artists'), ['#/artists', 'View all'])}
    <div class="cols">
      ${sec('Top tracks', rows(tt.items, 'tracks', tt.max), ['#/tracks', 'View all'])}
      ${sec('Top albums', rows(tal.items, 'albums', tal.max), ['#/albums', 'View all'])}
    </div>
    ${sec('Latest scrobbles', histList(rec.items), ['#/scrobbles', 'Full history'])}`;
}

const listState = { q: '', page: 0, artist: null };
async function pList(type, token, query) {
  listState.q = ''; listState.page = 0;
  const label = { artists: 'Artists', albums: 'Albums', tracks: 'Tracks' }[type];
  // #/albums?artist_id=N, #/tracks?artist_id=N: everything of one artist, all time, most played first
  const aid = type !== 'artists' && +query?.get('artist_id') || null;
  listState.artist = aid;
  let chip = '';
  if (aid) {
    const a = await api(`/api/artist/${aid}`);
    if (token !== tokenNow) return null;
    chip = `<p class="muted">All ${label.toLowerCase()} of <b style="color:var(--text)">${link('artist', aid, a.name)}</b>, all time · <a href="#/${type}">show all artists</a></p>`;
  }
  const html = `<div class="page-h"><h1>${label}</h1>${chip}</div>
    <div class="bar-tools">${aid ? '' : periodBar()}<input type="search" id="lq" placeholder="Filter ${label.toLowerCase()}" aria-label="Filter"></div>
    <div id="list"><div class="loading">Loading…</div></div><div id="pager" class="pager"></div>`;
  setTimeout(() => {
    const el = $('#lq');
    if (el) el.addEventListener('input', debounce(() => { listState.q = el.value.trim(); listState.page = 0; refreshList(type, token); }, 250));
    refreshList(type, token);
  }, 0);
  return html;
}
const PAGE = 50;
async function refreshList(type, token) {
  if (token !== tokenNow) return;
  const r = listState.artist ? {} : periodRange();
  const d = await api('/api/top', { type, limit: PAGE, offset: listState.page * PAGE, q: listState.q, from: r.from, to: r.to, artist_id: listState.artist });
  if (token !== tokenNow) return;
  if (listState.artist) d.items.forEach(it => { it.artist = null; });
  $('#list').innerHTML = d.items.length ? rows(d.items, type, d.max) : '<div class="muted" style="padding:24px 10px">Nothing found</div>';
  const pages = Math.max(1, Math.ceil(d.total / PAGE));
  $('#pager').innerHTML = `<button id="pp" ${listState.page === 0 ? 'disabled' : ''}>← Prev</button><span class="num">${fmt(d.total)} ${type} · page ${listState.page + 1} / ${fmt(pages)}</span><button id="pn" ${listState.page + 1 >= pages ? 'disabled' : ''}>Next →</button>`;
  $('#pp').onclick = () => { listState.page--; refreshList(type, token); scrollTo({ top: 0 }); };
  $('#pn').onclick = () => { listState.page++; refreshList(type, token); scrollTo({ top: 0 }); };
  hookImages($('#list'));
}

async function pScrobbles(token, query) {
  const ent = ['artist_id', 'album_id', 'track_id'].find(k => query.get(k));
  let chip = '';
  if (ent) {
    const kind = ent.replace('_id', ''), e = await api(`/api/${kind}/${query.get(ent)}`);
    chip = `<p class="muted">Scrobbles of ${kind} <b style="color:var(--text)">${esc(e.name)}</b> · <a href="#/scrobbles">clear filter</a></p>`;
  }
  listState.q = query.get('q') || ''; listState.page = 0;
  const html = `<div class="page-h"><h1>Scrobbles</h1>${chip}</div>
    <div class="bar-tools"><input type="search" id="lq" placeholder="Search track, artist or album" value="${esc(listState.q)}" aria-label="Search"></div>
    <div id="list"><div class="loading">Loading…</div></div><div id="pager" class="pager"></div>`;
  setTimeout(() => {
    const el = $('#lq');
    if (el) el.addEventListener('input', debounce(() => { listState.q = el.value.trim(); listState.page = 0; refreshScrobbles(token, ent && { [ent]: query.get(ent) }); }, 250));
    refreshScrobbles(token, ent && { [ent]: query.get(ent) });
  }, 0);
  return html;
}
async function refreshScrobbles(token, extra) {
  if (token !== tokenNow) return;
  const d = await api('/api/scrobbles', { limit: PAGE, offset: listState.page * PAGE, q: listState.q, ...(extra || {}) });
  if (token !== tokenNow) return;
  $('#list').innerHTML = histList(d.items);
  const pages = Math.max(1, Math.ceil(d.total / PAGE));
  $('#pager').innerHTML = `<button id="pp" ${listState.page === 0 ? 'disabled' : ''}>← Newer</button><span class="num">${fmt(d.total)} scrobbles · page ${listState.page + 1} / ${fmt(pages)}</span><button id="pn" ${listState.page + 1 >= pages ? 'disabled' : ''}>Older →</button>`;
  $('#pp').onclick = () => { listState.page--; refreshScrobbles(token, extra); scrollTo({ top: 0 }); };
  $('#pn').onclick = () => { listState.page++; refreshScrobbles(token, extra); scrollTo({ top: 0 }); };
  hookImages($('#list'));
}

let heatYear = null;
// every year between the first and the last, so a year without scrobbles is an empty slot and not a missing one
function yearAxis(items) {
  const by = new Map(items.map(y => [y.year, y.scrobbles]));
  const out = [];
  for (let y = items[0]?.year; y <= items[items.length - 1]?.year; y++) out.push({ k: String(y), c: by.get(y) || 0 });
  return out;
}
async function pStats(token) {
  const r = periodRange(), pr = { from: r.from, to: r.to };
  heatYear = heatYear || YEARS[YEARS.length - 1].year;
  const [yrs, dist, heat, gen] = await Promise.all([api('/api/years'), api('/api/dist', pr), api('/api/heatmap', { year: heatYear }), api('/api/genres', { ...pr, limit: 15 })]);
  if (token !== tokenNow) return null;
  const maxY = Math.max(...yrs.items.map(y => y.scrobbles));
  const wdl = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const hrs = [...Array(24).keys()].map(h => String(h).padStart(2, '0'));
  return `
    <div class="hero"><div><h1>Stats</h1><p>Listening patterns · times in ${TZ}</p></div></div>
    <div class="tiles">${tile(fmt(S.total), 'Scrobbles all time')}${timeTile(S.listened)}${tile(fmt(S.active_days), 'Days with scrobbles')}
      ${tile(S.longest_streak + ' days', 'Longest daily streak')}${tile(fmt(S.best_day.count), `Best day · ${fdate(Date.parse(S.best_day.date) / 1000 + 12 * 3600)}`)}</div>
    ${sec('Scrobbles per year', `<div class="chart">${barChart(yearAxis(yrs.items), { unit: 'year', link: it => '#/stats?year=' + it.k })}</div>`)}
    ${sec(`Calendar ${heatYear}`, `<div class="seg" style="margin-bottom:14px" id="hy">${YEARS.map(y => `<button data-y="${y.year}" class="${y.year === heatYear ? 'on' : ''}">${y.year}</button>`).join('')}</div><div class="chart">${heatmap(heatYear, heat.days)}</div>`)}
    <div class="sec"><div class="sec-h"><h2>Rhythm</h2>${periodBar()}</div>
      <div class="cols"><div><div class="chart-h"><span>By hour of day</span></div><div class="chart">${smallBars(dist.hours, hrs)}</div></div>
      <div><div class="chart-h"><span>By weekday</span></div><div class="chart">${smallBars(dist.weekdays, wdl)}</div></div></div></div>
    <div class="sec"><div class="sec-h"><h2>Top genres</h2><span class="muted" style="font-size:13px">${gen.items.length ? `from MusicBrainz tags of ${Math.round(gen.coverage * 100)}% of scrobbles` : ''}</span></div>
      ${gen.items.length ? `<div class="rows">${gen.items.map((g, i) => `<div class="row" style="grid-template-columns:34px minmax(0,1fr) minmax(70px,40%) 64px"><span class="rk">${i + 1}</span><div class="tx"><b>${esc(g.name)}</b></div><div class="bar"><u style="width:${Math.max(2, g.c / gen.items[0].c * 100)}%"></u></div><span class="cn">${fmt(g.c)}</span></div>`).join('')}</div>` : '<div class="muted">Genres appear as MusicBrainz lookups complete.</div>'}</div>
    ${sec('Year by year', `<table class="yrs"><thead><tr><th>Year</th><th class="r">Scrobbles</th><th></th><th class="r">Artists</th><th class="r">Tracks</th><th>Top artist</th></tr></thead><tbody>
      ${yrs.items.slice().reverse().map(y => `<tr><td><a href="#/" data-year="${y.year}">${y.year}</a></td><td class="r num">${fmt(y.scrobbles)}</td>
      <td style="width:26%"><div class="row" style="padding:0;display:block"><div class="bar"><u style="width:${(y.scrobbles / maxY * 100).toFixed(1)}%"></u></div></div></td>
      <td class="r num">${fmt(y.artists)}</td><td class="r num">${fmt(y.tracks)}</td>
      <td>${y.top_artist ? link('artist', y.top_artist.id, y.top_artist.name) + ` <span class="muted">· ${fmt(y.top_artist.count)}</span>` : ''}</td></tr>`).join('')}</tbody></table>`)}`;
}

// Discogs data more than six hours old is not shown (API terms): it is asked again and the page reloads once it is in
async function pollDiscogs(kind, id, token) {
  for (let i = 0; i < 40; i++) {
    await sleep(3000);
    if (token !== tokenNow) return;
    const r = await api(`/api/${kind}/${id}`).catch(() => null);
    if (token !== tokenNow) return;
    if (r && !r.discogs_updating) { route(); return; }
  }
}
async function pEntity(kind, id, token) {
  const e = await api(`/api/${kind}/${id}`);
  const f = { [kind + '_id']: id };
  const [tl, rec] = await Promise.all([api('/api/timeline', { unit: 'month', ...f }), api('/api/scrobbles', { limit: 12, ...f })]);
  if (token !== tokenNow) return null;
  document.title = `${e.name} · FoundFM`;
  const by = kind === 'artist' ? '' : `<div class="by">${link('artist', e.artist_id, e.artist)}</div>`;
  const facts = `<div class="facts"><div><b class="num">${fmt(e.total)}</b><span>Scrobbles</span></div>
    <div><b class="num">#${fmt(e.rank)}</b><span>Rank among ${kind}s</span></div>
    ${kind === 'artist' ? `<div><b class="num">${fmt(e.unique_tracks)}</b><span>Different tracks</span></div>` : ''}
    <div title="${esc(dur(e.listened)[1])}"><b class="num">${esc(dur(e.listened)[0])}</b><span>Time listened</span></div>
    <div><b>${fdate(e.first_ts)}</b><span>First scrobble</span></div><div><b>${fdate(e.last_ts)}</b><span>Latest scrobble</span></div></div>`;
  let body = '';
  if (kind === 'artist') {
    const mx = e.top_tracks[0]?.c || 1;
    const allT = e.unique_tracks > 12 ? [`#/tracks?artist_id=${id}`, `All ${fmt(e.unique_tracks)} tracks`] : null;
    const allA = e.unique_albums > 6 ? [`#/albums?artist_id=${id}`, `All ${fmt(e.unique_albums)} albums`] : null;
    body += `<div class="cols">${sec('Top tracks', rows(e.top_tracks.slice(0, 12).map((t, i) => ({ ...t, rank: i + 1, artist: null })), 'tracks', mx), allT)}
      ${sec('Albums', e.albums.length ? cards(e.albums.slice(0, 6).map(a => ({ ...a, artist: null })), 'albums', 'g3') : '<div class="muted">No albums tagged</div>', allA)}</div>`;
  } else if (kind === 'album') {
    ALB = e; albSort = 'album';
    body += `<div id="albtracks">${albumTracks()}</div>`;
  } else if (e.albums.length) {
    body += sec('Appears on', rows(e.albums.map((a, i) => ({ ...a, rank: i + 1, artist: e.artist, artist_id: e.artist_id })), 'albums', e.albums[0].c));
  }
  if (e.discogs_updating) pollDiscogs(kind, id, token);
  return `<div class="ent">${art(kind, e.id, e.name, 'sq', 200)}<div class="meta"><div class="kind">${kind}</div><h1>${esc(e.name)}</h1>${by}${facts}${window.FFM_ADMIN ? FFM_ADMIN.entityBar(kind, e) : ''}</div></div>
    ${sec('Listening history', `<div class="chart">${barChart(tl.items, { unit: 'month' })}</div>`)}
    ${aboutBlock(kind, e.mb, e.discogs, e.discogs_on, e.discogs_updating, e.deezer)}
    ${body}
    ${sec('Recent scrobbles', histList(rec.items, { head: false }), [`#/scrobbles?${kind}_id=${id}`, `All ${fmt(e.total)} scrobbles`])}`;
}

/* album page: the release's tracklist (MusicBrainz, else Discogs, else Deezer) merged with the scrobbles; played tracks lit, never played dimmed */
let ALB = null, albSort = 'album';
// one track under two spellings: letters and digits only, no "feat. …" / "п.у. …", ё = е
const tkey = s => (s || '').replace(/\s*[\(\[]?\s*(feat\.?|ft\.?|featuring|п\.\s?у\.|при уч\.?|при участии)(?![\p{L}]).*$/iu, '')
  .normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
function albumTracks() {
  const e = ALB, tl = e.mb?.tracklist || e.discogs?.tracklist || e.deezer?.tracklist || [];
  const plays = new Map();
  e.tracks.forEach(t => { const k = tkey(t.name), p = plays.get(k); if (p) p.c += t.c; else plays.set(k, { id: t.id, name: t.name, c: t.c }); });
  const used = new Set();
  let list = tl.map(t => { const p = plays.get(tkey(t.title)); if (p) used.add(tkey(t.title)); return { n: t.n, name: t.title, len: t.length, c: p ? p.c : 0, id: p?.id }; });
  const extra = [...plays.entries()].filter(([k]) => !used.has(k)).map(([, p]) => p).sort((a, b) => b.c - a.c);
  if (!tl.length) list = extra.map((p, i) => ({ ...p, n: i + 1 }));
  const played = list.filter(t => t.c).length;
  if (albSort === 'plays') list = [...list.filter(t => t.c).sort((a, b) => b.c - a.c || a.n - b.n), ...list.filter(t => !t.c)];
  const adm = !!window.FFM_ADMIN?.on();
  const row = t => { const pk = !adm ? '' : t.id ? FFM_ADMIN.pick({ id: t.id, name: t.name, artist: e.artist }) : '<span></span>'; return `<div class="atr${t.c ? '' : ' off'}${pk ? ' pk' : ''}">${pk}<span class="n">${t.n}</span><span class="t">${t.id ? link('track', t.id, t.name) : esc(t.name)}</span>
    <span class="len">${mmss(t.len)}</span><span class="pl">${t.c ? fmt(t.c) : ''}</span></div>`; };
  const head = tl.length ? `<span class="muted atr-sum">${played} of ${tl.length} played</span>` : '';
  const sw = tl.length ? `<div class="seg" id="albsort"><button data-as="album" class="${albSort === 'album' ? 'on' : ''}">Album order</button><button data-as="plays" class="${albSort === 'plays' ? 'on' : ''}">Most played</button></div>` : '';
  const more = tl.length && extra.length ? `<div class="atr-x">Also scrobbled from this album</div>${extra.map(p => row({ ...p, n: '' })).join('')}` : '';
  const dgNote = !e.mb?.tracklist && e.discogs?.tracklist?.length ? `<p class="muted dg-src">Tracklist and lengths: data provided by <a href="${esc(e.discogs.url)}" target="_blank" rel="noopener">Discogs</a>.</p>`
    : !e.mb?.tracklist && !e.discogs?.tracklist?.length && e.deezer?.tracklist?.length ? `<p class="muted dg-src">Tracklist and lengths from <a href="${esc(e.deezer.link)}" target="_blank" rel="noopener">Deezer</a>.</p>` : '';
  return `<section class="sec"><div class="sec-h"><h2>Tracks ${head}</h2>${sw}</div><div class="atrs">${list.map(row).join('')}${more}</div>${dgNote}</section>`;
}
document.addEventListener('click', e => {
  const b = e.target.closest('#albsort button');
  if (b && ALB) { albSort = b.dataset.as; $('#albtracks').innerHTML = albumTracks(); }
});

/* ---------------------------------------------------------------- search */
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const gs = $('#gsearch'), gr = $('#gresults');
function hideResults() { gr.hidden = true; }
gs.addEventListener('input', debounce(async () => {
  const q = gs.value.trim();
  if (q.length < 2) return hideResults();
  const d = await api('/api/search', { q });
  const grp = (t, kind, arr) => arr.length ? `<h4>${t}</h4>` + arr.map(x => `<a href="#/${kind}/${x.id}">${art(kind, x.id, x.name, 'sq', 34)}<span class="t"><b>${esc(x.name)}</b>${x.artist ? `<i>${esc(x.artist)}</i>` : ''}</span><span class="c">${fmt(x.c)}</span></a>`).join('') : '';
  const html = grp('Artists', 'artist', d.artists) + grp('Albums', 'album', d.albums) + grp('Tracks', 'track', d.tracks);
  gr.innerHTML = html || '<div class="none">No matches</div>' + '';
  gr.hidden = false; hookImages(gr);
}, 200));
gs.addEventListener('keydown', e => {
  if (e.key === 'Escape') { hideResults(); gs.blur(); }
  if (e.key === 'Enter' && gs.value.trim()) { location.hash = '#/scrobbles?q=' + encodeURIComponent(gs.value.trim()); hideResults(); }
});
gr.addEventListener('click', hideResults);
document.addEventListener('keydown', e => { if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); gs.focus(); } });

/* ---------------------------------------------------------------- router */
const app = $('#app');
let tokenNow = 0;
async function route() {
  const token = ++tokenNow;
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const query = new URLSearchParams(qs || '');
  const seg = path.split('/').filter(Boolean);
  const page = seg[0] || 'overview';
  document.title = 'FoundFM';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.nav === (['artist', 'album', 'track'].includes(page) ? SING_INV[page] : page)));
  const navOn = $('#nav a.on'), nav = $('#nav');
  if (navOn && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = navOn.offsetLeft - (nav.clientWidth - navOn.offsetWidth) / 2;
  tip.hidden = true;
  try {
    let html;
    if (page === 'overview') html = await pOverview(token);
    else if (['artists', 'albums', 'tracks'].includes(page)) html = await pList(page, token, query);
    else if (page === 'scrobbles') html = await pScrobbles(token, query);
    else if (page === 'stats') { if (query.get('year')) { heatYear = +query.get('year'); history.replaceState(null, '', '#/stats'); } html = await pStats(token); }
    else if (['artist', 'album', 'track'].includes(page)) html = await pEntity(page, +seg[1], token);
    else if (window.FFM_PAGES && FFM_PAGES[page]) html = await FFM_PAGES[page](token, query);
    else html = '<div class="err">Page not found</div>';
    if (html === null || token !== tokenNow) return;
    app.innerHTML = html;
    hookImages(app);
    window.FFM_ADMIN?.afterRender?.(page, query);
    if (page === 'stats') bindStats();
    if (!keepScroll) scrollTo({ top: 0 });
    keepScroll = false;
  } catch (err) {
    if (token === tokenNow) app.innerHTML = `<div class="err">Something broke: ${esc(err.message)}</div>`;
  }
}
const SING_INV = { artist: 'artists', album: 'albums', track: 'tracks' };
function bindStats() {
  document.querySelectorAll('#hy button').forEach(b => b.onclick = () => { heatYear = +b.dataset.y; route(); });
  document.querySelectorAll('[data-year]').forEach(a => a.onclick = () => { period = 'y' + a.dataset.year; try { localStorage.setItem('ffm.period', period); } catch { /* ignore */ } });
}
async function reload(goto) {
  [S, { items: YEARS }] = await Promise.all([api('/api/summary'), api('/api/years')]);
  if (goto && location.hash !== goto) location.hash = goto; else await route();
}
window.FFM = { api, esc, fmt, link, sec, route: () => route(), reload, bumpImg, tz: () => TZ };
addEventListener('hashchange', route);

(async function boot() {
  try {
    [S, { items: YEARS }] = await Promise.all([api('/api/summary'), api('/api/years')]);
    initTz(S.tz, S.tz_offset);
    if (!/^(7d|1m|3m|6m|12m|all|y\d{4})$/.test(period)) period = '12m';
    const foot = async () => {
      let m = '';
      try { const d = await api('/api/mb'); if (!d.enabled) m = ' · MusicBrainz lookups are off (set a contact in data/config.json)'; else m = ` · MusicBrainz: ${fmt(d.done)} / ${fmt(d.total)} artists, albums and tracks looked up (max 1 request/s)${d.running && d.eta_hours ? `, ~${d.eta_hours} h left` : ''}`; } catch { /* ignore */ }
      $('#foot').textContent = `Library built from ${S.source} · ${fmt(S.total)} scrobbles · times shown in ${S.tz} · artwork from Deezer, cached on this machine${m}`;
    };
    foot(); setInterval(foot, 30000);
    route();
  } catch (e) {
    app.innerHTML = `<div class="err">Can't reach the FoundFM API: ${esc(e.message)}</div>`;
  }
})();
})();
