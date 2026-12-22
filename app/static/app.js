/* FoundFM front-end: hash-routed, no build step, no external requests. */
(() => {
'use strict';

let TZ = 'UTC', TZ_OFF = 0;
const DAY = 86400;
const $ = (s, el = document) => el.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Number(n || 0).toLocaleString('en-US');
let dateFmt, dtFmt, isoFmt;
function initTz(name, offset) {
  TZ = name; TZ_OFF = offset;
  dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
  isoFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ });   // 2026-01-31
  dtFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}
initTz('UTC', 0);
const fdate = ts => dateFmt.format(ts * 1000);
const fdt = ts => dtFmt.format(ts * 1000).replace(',', '');
const clean = o => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== null && v !== undefined && v !== ''));

// Answers computed from the whole library are kept for a minute: going back to a page, or re-rendering it when edit mode
// changes, asks nothing. Emptied by every edit and by a new scrobble (`forget`). Pages must not change these objects.
const KEEP = /^\/api\/(summary|years|period|top|timeline|scrobbles|genres|heatmap|dist|admin\/(no-album|compilations|duplicates|mb-missing))$/;
const KEEP_MS = 60000;
let answers = new Map();
const forget = () => { answers = new Map(); };
async function fetchJson(url, path) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}
function api(path, params, { fresh = false } = {}) {
  const qs = new URLSearchParams(clean(params)).toString(), url = path + (qs ? '?' + qs : '');
  if (!KEEP.test(path)) return fetchJson(url, path);
  const old = answers.get(url), now = Date.now();
  if (!fresh && old && now - old.t < KEEP_MS) return old.p;
  const mine = answers, p = fetchJson(url, path);
  mine.set(url, { p, t: now });
  p.catch(() => mine.delete(url));
  return p;
}

let S = null;          // /api/summary
let YEARS = [];        // /api/years items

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
const isYear = () => /^y\d{4}$/.test(period);
const countedBack = () => period !== 'all' && !isYear();
function periodSeg() {
  const yr = isYear() ? period.slice(1) : '';
  const opts = YEARS.slice().reverse().map(y => `<option value="${y.year}" ${String(y.year) === yr ? 'selected' : ''}>${y.year}</option>`).join('');
  return `<div class="seg" id="pbar">${PERIODS.map(p => `<button data-p="${p[0]}" class="${period === p[0] ? 'on' : ''}">${p[1]}</button>`).join('')}
    <select id="ysel" class="${yr ? 'on' : ''}" aria-label="Year"><option value="">Year</option>${opts}</select></div>`;
}
// the dates stand beside the buttons, so a longer or shorter text moves nothing
function periodBar(cls = '') {
  return `<div class="per ${cls}">${periodSeg()}<span class="range"${countedBack() ? ' title="Counted back from the last scrobble"' : ''}>${esc(periodRange().label)}</span></div>`;
}

/* ---------------------------------------------------------------- art + image loader */
const hue = id => (id * 47) % 360;
const initials = n => (String(n).match(/[\p{L}\p{N}]+/gu) || ['?']).slice(0, 2).map(w => w[0]).join('').toUpperCase();
function art(kind, id, name, shape = 'sq', size) {
  const cls = kind === 'artist' ? 'round' : shape, key = `${kind}/${id}`, u = knownImg(key);
  return `<div class="art ${cls}" style="--h:${hue(id)}${size ? `;--s:${size}px` : ''}"${u === undefined ? ` data-img="${key}"` : ''}><span class="ini">${esc(initials(name))}</span>${u ? `<img class="in" src="${u}" alt="" decoding="sync">` : ''}</div>`;
}
let imgEpoch = (() => { try { return +localStorage.getItem('ffm.imgv') || 0; } catch { return 0; } })();
const bumpImg = () => { imgEpoch = Date.now(); urlCache.clear(); tmpCache.clear(); try { localStorage.setItem('ffm.imgv', imgEpoch); } catch { /* ignore */ } };
const urlCache = new Map();
const tmpCache = new Map();   // provisional answers (a track's fallback image), good for TMP_MS
const TMP_MS = 20000;
// an image seen before is part of the HTML (no request, no fade-in); undefined = not known yet, null = there is none
function knownImg(key) {
  if (urlCache.has(key)) return urlCache.get(key);
  const t = tmpCache.get(key);
  return t && Date.now() - t.t < TMP_MS ? t.u : undefined;
}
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
    const known = knownImg(key);
    if (known !== undefined) { if (known) show(el, known); continue; }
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
// fit: W and h are the real pixels of the container, so labels are spaced by width and long month axes carry years only
function barChart(items, { unit = 'month', h = 190, W = 1100, noun = 'scrobbles', link, fit = false } = {}) {
  if (!items.length) return '<div class="muted" style="padding:30px 0;text-align:center">No scrobbles in this period</div>';
  const L = fit ? 40 : 44, R = fit ? 0 : 6, B = 22, T = 8, pw = W - L - R, ph = h - B - T;
  const max = Math.max(...items.map(i => i.c), 1), step = Math.max(1, niceStep(max)), top = Math.ceil(max / step) * step;
  const n = items.length, bw = pw / n, gap = fit ? bw * 0.28 : Math.min(bw * 0.2, 3);
  let g = '';
  for (let v = 0; v <= top + 1e-9; v += step) {
    const y = T + ph - (v / top) * ph;
    g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text class="ax" x="${L - 8}" y="${y + 4}" text-anchor="end">${fmt(v)}</text>`;
  }
  const years = fit && unit === 'month' && n > 30;
  const every = fit ? Math.max(1, Math.ceil(64 / bw)) : Math.max(1, Math.ceil(n / 9));
  const yearStep = Math.max(1, Math.ceil(44 / (bw * 12)));
  let bars = '', xs = '';
  items.forEach((it, i) => {
    const x = L + i * bw, bh = (it.c / top) * ph, tip = `<b>${fmt(it.c)}</b> ${noun} · ${keyLabel(it.k, unit)}`;
    // a chart with a handful of slots must not turn into one wall of colour: bars are at most 56 units wide, centred in their slot
    const bwid = Math.max(Math.min(bw - gap, 56), 1);
    if (it.c > 0) bars += `<rect class="b" x="${x + (bw - bwid) / 2}" y="${T + ph - bh}" width="${bwid}" height="${Math.max(bh, 1)}" rx="1.5"/>`;
    bars += `<rect class="hit" ${link ? `data-go="${esc(link(it))}" style="cursor:pointer"` : ''} data-tip="${esc(tip)}" x="${x}" y="${T}" width="${bw}" height="${ph}"/>`;
    const label = years ? (it.k.endsWith('-01') && +it.k.slice(0, 4) % yearStep === 0 ? it.k.slice(0, 4) : '') : i % every === 0 ? axisLabel(it.k, unit) : '';
    if (label) xs += `<text class="ax" x="${x + bw / 2}" y="${h - 5}" text-anchor="middle">${esc(label)}</text>`;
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

const plays = n => `${fmt(n)} scrobble${n === 1 ? '' : 's'}`;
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
  // several links of one type are told apart by their site
  const links = (m.links || []).map((l, i, all) => { const many = all.filter(x => x.type === l.type).length > 1; return `<a ${many ? 'class="host" ' : ''}href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.type)}">${esc(many ? host(l.url) : l.type)}</a>`; }).join('');
  // editions under one title are one line, with the earliest date (the API sends only the first few releases, so no count)
  const eds = new Map();
  (kind === 'track' && m.releases || []).forEach(r => { const x = eds.get(r.title) || { date: '' }; if (r.date && (!x.date || r.date < x.date)) x.date = r.date; eds.set(r.title, x); });
  const rel = eds.size ? `<div class="kv"><span>Releases</span><b>${[...eds].map(([t, x]) => esc([t, x.date].filter(Boolean).join(' · '))).join('<br>')}</b></div>` : '';
  const tl = '';  // the album tracklist lives in the Tracks section (albumTracks)
  return sec('About', `<div class="about">${chips(m.genres, 'g')}${chips((m.tags || []).filter(t => !(m.genres || []).includes(t)), 't')}
    <div class="kvs">${kv}${rel}</div>${tl}
    <div class="links"><a href="${esc(m.url)}" target="_blank" rel="noopener noreferrer">MusicBrainz</a>${links}</div></div>`);
}

/* ---------------------------------------------------------------- pages */
const PLAY = '<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
const playLink = (cls, kind, name, artist) => `<a class="${cls}" href="https://open.spotify.com/search/${encodeURIComponent([artist, name].filter(Boolean).join(' '))}/${kind}s" target="_blank" rel="noopener noreferrer" title="Find in Spotify" aria-label="Find “${esc(name)}” in Spotify">${PLAY}</a>`;

/* the overview's sized parts (chart, calendar, artist / album rails) are drawn after the page is in the DOM and
   again whenever its width changes */
const WEEKS = 52, ROWS = 8;
let OV = null, ovView = 'chart';
// the days the calendar shows (UTC midnights of the local dates): the chosen year, else the last 52 weeks; start = the
// Monday its first column begins with
function calSpan() {
  const monday = t => t - (new Date(t * 1000).getUTCDay() + 6) % 7 * DAY;
  let first, last;
  if (isYear()) {
    const y = +period.slice(1);
    first = Date.UTC(y, 0, 1) / 1000; last = Date.UTC(y, 11, 31) / 1000;
  } else {
    last = Math.floor((S.last_ts + TZ_OFF) / DAY) * DAY; first = monday(last) - (WEEKS - 1) * 7 * DAY;
  }
  const start = monday(first);
  return { start, first, last, weeks: Math.floor((last - start) / DAY / 7) + 1 };
}
// longest run of days with scrobbles and the best day of a calendar's days
function calFacts(days) {
  let streak = 0, run = 0, prev = 0, best = null;
  for (const k of Object.keys(days).sort()) {
    const t = Date.parse(k) / 1000;
    run = t - prev === DAY ? run + 1 : 1; prev = t;
    streak = Math.max(streak, run);
    if (!best || days[k] > best.count) best = { date: k, count: days[k] };
  }
  return { streak, best: best || { date: null, count: 0 } };
}
async function pOverview(token) {
  const r = periodRange(), pr = { from: r.from, to: r.to };
  const days = r.from ? (r.to - r.from) / DAY : (S.last_ts - S.first_ts) / DAY;
  const unit = days <= 100 ? 'day' : 'month';
  const span = calSpan();
  const [st, ta, tal, tt, tl, rec, gen, heat] = await Promise.all([
    api('/api/period', pr), api('/api/top', { type: 'artists', limit: 16, ...pr }), api('/api/top', { type: 'albums', limit: 20, ...pr }),
    api('/api/top', { type: 'tracks', limit: ROWS, ...pr }), api('/api/timeline', { unit, ...pr }), api('/api/scrobbles', { limit: ROWS }),
    api('/api/genres', { limit: ROWS, ...pr }), api('/api/heatmap', isYear() ? { year: period.slice(1) } : { from: span.first - TZ_OFF }),
  ]);
  if (token !== tokenNow) return null;
  OV = { tl: tl.items, unit, heat: heat.days, span };
  const [time, timeTip] = dur(st.listened);
  const kv = (l, v, title) => `<div class="ov-kv"${title ? ` title="${esc(title)}"` : ''}><span>${l}</span><b>${v}</b></div>`;
  const none = `<div class="muted">${st.scrobbles ? 'No albums tagged in this period' : 'No scrobbles in this period'}</div>`;
  const head = (title, more) => `<div class="ov-h"><h2>${title}</h2>${more ? `<a href="${more[0]}">${more[1]}</a>` : ''}</div>`;
  const yr = isYear() ? period.slice(1) : '';
  const cal = yr ? calFacts(heat.days) : { streak: S.longest_streak, best: S.best_day };
  const best = cal.best.date ? ` · ${keyLabel(cal.best.date, 'day')}` : '', when = yr ? `in ${yr}` : 'ever';
  return `
    <section class="ov-stat">
      <div class="ov-sum">
        <div class="ov-lb">Scrobbles</div>
        <div class="ov-big">${fmt(st.scrobbles)}</div>
        <div class="ov-rng"${countedBack() ? ' title="Counted back from the last scrobble"' : ''}>${esc(r.label)}</div>
        <div class="ov-kvs">${kv('Artists', fmt(st.artists))}${kv('Albums', fmt(st.albums))}${kv('Tracks', fmt(st.tracks))}${kv('Active days', fmt(st.active_days))}
          ${kv('Per active day', st.active_days ? (st.scrobbles / st.active_days).toFixed(1) : '0')}${kv('Time listened', time, timeTip)}</div>
      </div>
      <div class="ov-vw">
        <div class="ov-vh">
          <div class="seg" id="ovtabs"><button data-v="chart">Per ${unit}</button><button data-v="cal">Calendar</button></div>
          ${periodSeg()}
        </div>
        <div class="ov-pane" id="ovchart"></div>
        <div class="ov-pane" id="ovcal"><div class="ov-cal"></div>
          <div class="ov-calf"><span>${yr || `Last ${WEEKS} weeks`}</span><span><b>${fmt(cal.streak)} day${cal.streak === 1 ? '' : 's'}</b> longest streak ${when}</span><span><b>${fmt(cal.best.count)}</b> best day ${when}${best}</span></div></div>
      </div>
    </section>
    <section class="ov-sec">${head('Top artists', ['#/artists', 'View all'])}
      ${ta.items.length ? `<div class="ov-rail" data-min="250" data-least="2">${ta.items.map(a => artistCard(a, 220)).join('')}</div>` : none}</section>
    <section class="ov-sec">${head('Top albums', ['#/albums', 'View all'])}
      ${tal.items.length ? `<div class="ov-rail" data-min="190" data-least="2">${tal.items.map(a => albumCard(a, 190)).join('')}</div>` : none}</section>
    <section class="ov-sec ov-trip">
      <div>${head('Latest scrobbles', ['#/scrobbles', 'Full history'])}<div class="ov-list">${rec.items.map(it => latestRow(it)).join('') || '<div class="muted">No scrobbles yet</div>'}</div></div>
      <div>${head('Top tracks', ['#/tracks', 'View all'])}<div class="ov-list">${tt.items.map(t => trackRow(t, tt.max)).join('') || none}</div></div>
      <div>${head('Top genres', ['#/stats', 'View all'])}<div class="ov-list">${gen.items.map((g, i) => `<div class="lr gr"><span class="t">${esc(g.name)}</span>${ovBar(g.c, gen.items[0].c)}<span class="cn">${fmt(g.c)}</span></div>`).join('')
        || `<div class="muted">${st.scrobbles ? 'Genres appear as MusicBrainz lookups complete.' : 'No scrobbles in this period'}</div>`}</div></div>
    </section>`;
}
const artistCard = (a, size) => `<div class="ov-at"><div class="cv">${art('artist', a.id, a.name, 'sq', size)}${playLink('pbtn', 'artist', a.name)}</div>
        <b>${link('artist', a.id, a.name)}</b><i>${plays(a.c)}</i></div>`;
const albumCard = (a, size) => `<div class="ov-al"><div class="cv">${art('album', a.id, a.name, 'sq', size)}${playLink('pbtn', 'album', a.name, a.artist || a.by)}</div>
        <b>${link('album', a.id, a.name)}</b>${a.artist ? `<i class="by">${link('artist', a.artist_id, a.artist)}</i>` : ''}<i>${plays(a.c)}</i></div>`;
const ovBar = (c, max) => `<span class="bar"><u style="width:${Math.max(2, c / (max || 1) * 100)}%"></u></span>`;
const ovCover = (id, name, artist) => `<div class="cv">${art('track', id, name, 'sq', 56)}${playLink('pb', 'track', name, artist)}</div>`;
const ovTitle = (id, name, artistId, artist) => `<div class="tx"><b class="t">${link('track', id, name)}</b>${artist ? `<i class="s">${link('artist', artistId, artist)}</i>` : ''}</div>`;
function latestRow(it, date = true) {
  const [d, m, , time] = fdt(it.ts).split(' ');
  const old = date && fdate(it.ts) !== fdate(Date.now() / 1000);
  const from = it.source ? ` · from ${it.source === 'spotify:import' ? 'Spotify history import' : 'Spotify'}` : '';
  const tool = window.FFM_ADMIN ? FFM_ADMIN.rowTool(it) : '';
  return `<div class="lr sc${tool ? ' ed' : ''}">${ovCover(it.track_id, it.track, it.artist)}${ovTitle(it.track_id, it.track, it.artist_id, it.artist)}
    <span class="m">${it.album_id ? link('album', it.album_id, it.album) : ''}</span>
    <time title="${esc(fdt(it.ts) + from)}"><span>${it.source ? '<i class="src" aria-label="from Spotify">●</i> ' : ''}${time}</span>${old ? `<small>${d} ${m}</small>` : ''}</time>${tool}</div>`;
}
// edit mode (pick = FFM_ADMIN's checkbox): a click anywhere marks the track, the cover opens it, the artist stays a link
function trackRow(t, max, pick = '') {
  const cover = pick ? `<a class="cv" href="#/track/${t.id}" title="Open the track">${art('track', t.id, t.name, 'sq', 56)}</a>` : ovCover(t.id, t.name, t.artist || t.by);
  return `<div class="lr tr${pick ? ' pick' : ''}">${pick ? `<label class="mark">${pick}</label>` : ''}${cover}${ovTitle(t.id, t.name, t.artist_id, t.artist)}${ovBar(t.c, max)}<span class="cn">${fmt(t.c)}</span></div>`;
}
// the history, one block per day; totals = scrobbles of the whole day (a page may show only a part of it)
function dayList(items, totals) {
  const days = new Map();
  items.forEach(it => { const k = isoFmt.format(it.ts * 1000); if (!days.has(k)) days.set(k, []); days.get(k).push(it); });
  return `<div class="days">${[...days].map(([k, its]) => {
    const n = totals?.[k], wd = new Date(k).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
    return `<section class="day"><div class="day-h"><b>${keyLabel(k, 'day')}</b><span>${wd}${n ? ` · ${fmt(n)} scrobble${n === 1 ? '' : 's'}` : ''}</span></div>
      <div>${its.map(it => latestRow(it, false)).join('')}</div></section>`;
  }).join('')}</div>`;
}
function calendar(W, H) {
  const GAP = 4, LBL = 38, TOP = 22, { start, first, last, weeks } = OV.span, days = OV.heat;
  const vals = Object.values(days).sort((a, b) => a - b), q = p => vals[Math.floor(vals.length * p)] || 1, lim = [q(.25), q(.5), q(.8)];
  // where the height is the limit, days may be up to a quarter wider than tall, so the year still fills the width
  const cw = (W - LBL - weeks * GAP) / weeks, cell = Math.max(9, Math.floor(Math.min(cw, (H - TOP - 7 * GAP) / 7))), wide = Math.max(cell, Math.floor(Math.min(cw, cell * 1.25)));
  let out = ['Mon', '', 'Wed', '', 'Fri'].map((d, i) => (d ? `<span class="wd" style="grid-area:${i + 2}/1">${d}</span>` : '')).join('');
  for (let w = 0; w < weeks; w++) {
    // a month is named above the column with its first day (or above the first column, if the calendar starts early in it)
    const week = [0, 1, 2, 3, 4, 5, 6].map(d => new Date((start + (w * 7 + d) * DAY) * 1000));
    const one = week.find(d => d.getUTCDate() === 1 && d >= first * 1000 && d <= last * 1000) || (w === 0 && week[0].getUTCDate() < 8 ? week[0] : null);
    if (one) out += `<span class="mo" style="grid-area:1/${w + 2}">${MON[one.getUTCMonth()]}</span>`;
    for (let d = 0; d < 7; d++) {
      const t = start + (w * 7 + d) * DAY;
      if (t < first || t > last) continue;
      const k = new Date(t * 1000).toISOString().slice(0, 10), n = days[k] || 0;
      const lv = !n ? 0 : n <= lim[0] ? 1 : n <= lim[1] ? 2 : n <= lim[2] ? 3 : 4;
      out += `<i class="l${lv}" style="grid-area:${d + 2}/${w + 2}" data-tip="${esc(`<b>${fmt(n)}</b> scrobbles · ${keyLabel(k, 'day')}`)}"></i>`;
    }
  }
  return `<div class="ov-calg" style="grid-template:${TOP}px repeat(7,${cell}px)/${LBL}px repeat(${weeks},${wide}px);gap:${GAP}px">${out}</div>`;
}
// a rail shows as many cards as fit one row
function fitRails() {
  document.querySelectorAll('.ov-rail[data-min]').forEach(el => {
    const gap = parseFloat(getComputedStyle(el).columnGap);
    const n = Math.max(+el.dataset.least, Math.floor((el.clientWidth + gap) / (+el.dataset.min + gap)));
    el.style.setProperty('--n', n);
    [...el.children].forEach((c, i) => { c.hidden = i >= n; });
  });
}
function drawOverview() {
  const chart = $('#ovchart'), cal = $('#ovcal');
  if (!chart || !OV) return;
  document.querySelectorAll('#ovtabs button').forEach(b => b.classList.toggle('on', b.dataset.v === ovView));
  chart.hidden = ovView !== 'chart'; cal.hidden = ovView !== 'cal';
  if (!chart.hidden) chart.innerHTML = barChart(OV.tl, { unit: OV.unit, W: chart.clientWidth, h: chart.clientHeight, fit: true });
  else { const box = $('.ov-cal'); box.innerHTML = calendar(box.clientWidth, box.clientHeight); }
}
document.addEventListener('click', e => {
  const b = e.target.closest('#ovtabs button');
  if (b) { ovView = b.dataset.v; drawOverview(); }
});
const drawPage = () => { fitRails(); drawOverview(); drawHistory(); };
let ovWidth = 0;
new ResizeObserver(([e]) => {
  const w = Math.round(e.contentRect.width);
  if (w !== ovWidth) { ovWidth = w; drawPage(); }
}).observe($('#app'));

const PAGE = 48;   // whole rows of cards at 12, 8, 6, 4 and 3 columns
const listState = { q: '', page: 0, artist: null };
// the first page of a list is part of the page's HTML, so opening or re-rendering a list never shows an empty one
function listBox(view) {
  return `<div id="list">${view.list}</div><div id="pager" class="pager">${view.pager}</div>`;
}
function pagerHtml(total, noun, prev, next) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  return `<button data-pg="-1" ${listState.page === 0 ? 'disabled' : ''}>${prev}</button><span class="num">${fmt(total)} ${noun} · page ${listState.page + 1} / ${fmt(pages)}</span><button data-pg="1" ${listState.page + 1 >= pages ? 'disabled' : ''}>${next}</button>`;
}
// load: () => {list, pager} for the current listState
function bindList(token, load) {
  let n = 0;
  const refresh = async () => {
    const mine = ++n, view = await load();
    if (token !== tokenNow || mine !== n) return;
    $('#list').innerHTML = view.list; $('#pager').innerHTML = view.pager;
    hookImages($('#list'));
  };
  setTimeout(() => {
    if (token !== tokenNow) return;
    $('#lq')?.addEventListener('input', debounce(() => { listState.q = $('#lq').value.trim(); listState.page = 0; refresh(); }, 250));
    $('#pager').addEventListener('click', async e => {
      const b = e.target.closest('[data-pg]');
      if (!b) return;
      listState.page += +b.dataset.pg;
      await refresh();
      scrollTo({ top: 0 });
    });
  }, 0);
}
async function pList(type, token, query, keep) {
  if (!keep) { listState.q = ''; listState.page = 0; }
  const label = { artists: 'Artists', albums: 'Albums', tracks: 'Tracks' }[type];
  // #/albums?artist_id=N, #/tracks?artist_id=N: everything of one artist, all time, most played first
  const aid = type !== 'artists' && +query?.get('artist_id') || null;
  listState.artist = aid;
  const load = async () => {
    const r = aid ? {} : periodRange();
    const d = await api('/api/top', { type, limit: PAGE, offset: listState.page * PAGE, from: r.from, to: r.to, artist_id: aid });
    // one artist's list does not repeat the name in every row; `by` keeps it for the play button
    const items = aid ? d.items.map(it => ({ ...it, artist: null, by: it.artist })) : d.items;
    const html = type === 'tracks' ? `<div class="tr-list">${items.map(t => trackRow(t, d.max, window.FFM_ADMIN?.pick(t))).join('')}</div>`
      : `<div class="ov-rail at-grid">${items.map(a => (type === 'artists' ? artistCard : albumCard)(a, 160)).join('')}</div>`;
    return { list: items.length ? html : '<div class="muted" style="padding:24px 0">No scrobbles in this period</div>', pager: pagerHtml(d.total, type, '← Prev', 'Next →') };
  };
  const [view, a] = await Promise.all([load(), aid ? api(`/api/artist/${aid}`) : null]);
  if (token !== tokenNow) return null;
  const chip = a ? `<p class="muted">All ${label.toLowerCase()} of <b style="color:var(--text)">${link('artist', aid, a.name)}</b>, all time · <a href="#/${type}">show all artists</a></p>` : '';
  bindList(token, load);
  return `<div class="page-h">${chip}</div>
    ${aid ? '' : `<div class="bar-tools">${periodBar()}</div>`}
    ${listBox(view)}`;
}

async function pScrobbles(token, query, keep) {
  if (!keep) { listState.q = query.get('q') || ''; listState.page = 0; }
  const ent = ['artist_id', 'album_id', 'track_id'].find(k => query.get(k));
  const kind = ent?.replace('_id', '');
  const load = async () => {
    const own = ent && { [ent]: query.get(ent) };
    const d = await api('/api/scrobbles', { limit: PAGE, offset: listState.page * PAGE, q: listState.q, ...own });
    let totals = null;
    if (d.items.length && !listState.q) {   // the day totals know nothing of a text search
      const day = ts => Math.floor((ts + TZ_OFF) / DAY) * DAY - TZ_OFF;
      totals = (await api('/api/heatmap', { from: day(d.items.at(-1).ts), to: day(d.items[0].ts) + DAY - 1, ...own })).days;
    }
    return { list: d.items.length ? dayList(d.items, totals) : '<div class="muted" style="padding:24px 0">Nothing found</div>', pager: pagerHtml(d.total, 'scrobbles', '← Newer', 'Older →') };
  };
  const [view, e] = await Promise.all([load(), ent ? api(`/api/${kind}/${query.get(ent)}`) : null]);
  if (token !== tokenNow) return null;
  const chip = e ? `<p class="muted">Scrobbles of ${kind} <b style="color:var(--text)">${esc(e.name)}</b> · <a href="#/scrobbles">clear filter</a></p>` : '';
  bindList(token, load);
  return `<div class="page-h">${chip}</div>
    <div class="bar-tools"><input type="search" id="lq" placeholder="Search in scrobbles" value="${esc(listState.q)}" aria-label="Search in scrobbles"></div>
    ${listBox(view)}`;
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
    <p class="lead">Listening patterns · times in ${TZ}</p>
    <div class="tiles">${tile(fmt(S.total), 'Scrobbles all time')}${timeTile(S.listened)}${tile(fmt(S.active_days), 'Days with scrobbles')}
      ${tile(S.longest_streak + ' days', 'Longest daily streak')}${tile(fmt(S.best_day.count), `Best day · ${fdate(Date.parse(S.best_day.date) / 1000 + 12 * 3600)}`)}</div>
    ${sec('Scrobbles per year', `<div class="chart">${barChart(yearAxis(yrs.items), { unit: 'year', link: it => '#/stats?year=' + it.k })}</div>`)}
    ${sec(`Calendar ${heatYear}`, `<div class="seg" style="margin-bottom:14px" id="hy">${YEARS.map(y => `<button data-y="${y.year}" class="${y.year === heatYear ? 'on' : ''}">${y.year}</button>`).join('')}</div><div class="chart">${heatmap(heatYear, heat.days)}</div>`)}
    <div class="sec"><div class="sec-h"><h2>Rhythm</h2>${periodBar('rev')}</div>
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
  if (e.discogs_updating) pollDiscogs(kind, id, token);
  const edit = window.FFM_ADMIN ? FFM_ADMIN.entityBar(kind, e) : '';
  HIST = tl.items;
  const top = entityTop(kind, e, by, facts, edit);
  if (kind === 'album') return albumPage(e, rec.items, top);
  if (kind === 'track') return trackPage(e, rec.items, top, token);
  return artistPage(e, rec.items, top);
}

/* album page: the release's tracklist (MusicBrainz, else Discogs, else Deezer) merged with the scrobbles; played tracks lit, never played dimmed */
let ALB = null, albSort = 'album', HIST = [];
// the block on top of an artist's, album's or track's page: cover, facts, listening history (drawn by drawHistory)
function entityTop(kind, e, by, facts, edit) {
  return `<section class="al-top">
      <div class="al-cover">${art(kind, e.id, e.name, 'sq', 280)}${playLink('pbtn', kind, e.name, e.artist)}</div>
      <div class="al-meta"><div class="kind">${kind}</div><h1>${esc(e.name)}</h1>${by}${facts}${edit}</div>
      <div class="al-hist"><div class="ov-lb">Listening history</div><div class="ov-pane" id="alhist"></div></div>
    </section>`;
}
const recentRow = (it, cls, cells, time) => {
  const tool = window.FFM_ADMIN ? FFM_ADMIN.rowTool(it) : '';
  return `<div class="lr sc ${cls}${tool ? ' ed' : ''}">${cells}<time><span>${it.source ? '<i class="src" title="From Spotify">●</i> ' : ''}${esc(time)}</span></time>${tool}</div>`;
};
/* artist page: one row of albums, then top tracks, scrobbles, About */
function artistPage(e, recent, top) {
  const albums = e.albums.length ? `<div class="al-albums">${sec('Albums', `<div class="ov-rail al-rail" data-min="160" data-least="3">${e.albums.map(a => albumCard({ ...a, by: e.name }, 160)).join('')}</div>`,
    [`#/albums?artist_id=${e.id}`, `All ${fmt(e.unique_albums)}`])}</div>` : '';
  const tracks = e.top_tracks.slice(0, 12).map((t, i) => tlRow({ ...t, n: i + 1 }, e.top_tracks[0].c, { pk: window.FFM_ADMIN?.pick({ id: t.id, name: t.name, artist: e.name }) })).join('');
  const rec = recent.map(it => recentRow(it, 'ra', `<b class="t">${link('track', it.track_id, it.track)}</b><span class="m">${it.album_id ? link('album', it.album_id, it.album) : ''}</span>`, fdt(it.ts))).join('');
  return `${top}${albums}<div class="al-cols">${sec('Top tracks', `<div class="ov-list">${tracks}</div>`, [`#/tracks?artist_id=${e.id}`, `All ${fmt(e.unique_tracks)}`])}
      ${sec('Recent scrobbles', `<div class="ov-list">${rec}</div>`, [`#/scrobbles?artist_id=${e.id}`, `All ${fmt(e.total)}`])}
      ${aboutBlock('artist', e.mb, e.discogs, e.discogs_on, e.discogs_updating, e.deezer)}</div>`;
}
/* track page: the albums it was scrobbled from (and the scrobbles without one), the artist's top tracks with this one
   marked, its scrobbles, About */
async function trackPage(e, recent, top, token) {
  const all = (await api('/api/top', { type: 'tracks', limit: 200, artist_id: e.artist_id })).items;
  if (token !== tokenNow) return null;
  const bare = e.total - e.albums.reduce((n, a) => n + a.c, 0), split = e.albums.length + (bare > 0) > 1;
  const max = Math.max(bare, ...e.albums.map(a => a.c));
  const albums = e.albums.map(a => `<div class="lr ap"><div class="cv">${art('album', a.id, a.name, 'sq', 48)}${playLink('pb', 'album', a.name, e.artist)}</div>
      <b class="t">${link('album', a.id, a.name)}</b>${ovBar(a.c, max)}<span class="cn">${fmt(a.c)}</span></div>`).join('')
    + (bare > 0 ? `<div class="lr ap"><div class="cv none"></div><span class="muted">No album</span>${ovBar(bare, max)}<span class="cn">${fmt(bare)}</span></div>` : '');
  // the first twelve, and this track when it stands lower
  const more = all.filter((t, i) => i < 12 || t.id === e.id).map(t => tlRow({ ...t, n: t.rank }, all[0].c, { here: t.id === e.id })).join('');
  const day = ts => new Date(isoFmt.format(ts * 1000)).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  const rec = recent.map(it => recentRow(it, 'rt', `<b class="t">${fdate(it.ts)}</b><span class="m">${!split ? day(it.ts) : it.album_id ? link('album', it.album_id, it.album) : 'No album'}</span>`, fdt(it.ts).split(' ').at(-1))).join('');
  return `${top}<div class="al-cols"><div class="al-main">${sec('Albums', `<div class="ov-list">${albums}</div>`)}
      ${sec(`More by ${link('artist', e.artist_id, e.artist)}`, `<div class="ov-list">${more}</div>`, [`#/tracks?artist_id=${e.artist_id}`, 'All tracks'])}</div>
      ${sec('Recent scrobbles', `<div class="ov-list">${rec}</div>`, [`#/scrobbles?track_id=${e.id}`, `All ${fmt(e.total)}`])}
      ${aboutBlock('track', e.mb)}</div>`;
}
function albumPage(e, recent, top) {
  if (ALB?.id !== e.id) albSort = 'album';
  ALB = e;
  // everything here has this cover, artist and album, so a scrobble is its track and time
  const rec = recent.map(it => recentRow(it, 'rc', `<b class="t">${link('track', it.track_id, it.track)}</b>`, fdt(it.ts))).join('');
  return `${top}    <div class="al-cols"><div id="albtracks">${albumTracks()}</div>
      ${sec('Recent scrobbles', `<div class="ov-list">${rec}</div>`, [`#/scrobbles?album_id=${e.id}`, `All ${fmt(e.total)}`])}
      ${aboutBlock('album', e.mb, e.discogs, e.discogs_on, e.discogs_updating, e.deezer)}</div>`;
}
function drawHistory() {
  const el = $('#alhist');
  if (el) el.innerHTML = barChart(HIST, { unit: 'month', W: el.clientWidth, h: el.clientHeight, fit: true });
}
// one track under two spellings: letters and digits only, no "feat. …" / "п.у. …", ё = е
const tkey = s => (s || '').replace(/\s*[\(\[]?\s*(feat\.?|ft\.?|featuring|п\.\s?у\.|при уч\.?|при участии)(?![\p{L}]).*$/iu, '')
  .normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
// list: the release's tracks with their plays (without a tracklist: the scrobbled ones), extra: scrobbled, not on the release
function albumParts(e) {
  const tl = e.mb?.tracklist || e.discogs?.tracklist || e.deezer?.tracklist || [];
  const plays = new Map();
  e.tracks.forEach(t => { const k = tkey(t.name), p = plays.get(k); if (p) p.c += t.c; else plays.set(k, { id: t.id, name: t.name, c: t.c }); });
  const used = new Set();
  let list = tl.map(t => { const p = plays.get(tkey(t.title)); if (p) used.add(tkey(t.title)); return { n: t.n, name: t.title, len: t.length, c: p ? p.c : 0, id: p?.id }; });
  let extra = [...plays.entries()].filter(([k]) => !used.has(k)).map(([, p]) => p).sort((a, b) => b.c - a.c);
  if (!tl.length) { list = extra.map((p, i) => ({ ...p, n: i + 1 })); extra = []; }
  const note = !e.mb?.tracklist && e.discogs?.tracklist?.length ? `<p class="muted dg-src">Tracklist and lengths: data provided by <a href="${esc(e.discogs.url)}" target="_blank" rel="noopener">Discogs</a>.</p>` : '';
  return { tl, list, extra, note };
}
// pk: edit mode, a click on the row marks the track and its name stays a link; here: the track whose page this is; len: the list knows track lengths
const tlRow = (t, max, { pk = '', here = false, len = false } = {}) => `<div class="lr al-tr${len ? ' ln' : ''}${t.c ? '' : ' off'}${pk ? ' pick' : ''}${here ? ' here' : ''}">${pk ? `<label class="mark">${pk}</label>` : ''}<span class="n">${t.n}</span><b class="t">${t.id ? link('track', t.id, t.name) : esc(t.name)}</b>
    ${t.c ? ovBar(t.c, max) : '<span></span>'}${len ? `<span class="len">${mmss(t.len)}</span>` : ''}<span class="cn">${t.c ? fmt(t.c) : ''}</span></div>`;
function albumTracks() {
  const e = ALB, { tl, extra, note, ...parts } = albumParts(e);
  let list = parts.list;
  const played = list.filter(t => t.c).length;
  if (albSort === 'plays') list = [...list.filter(t => t.c).sort((a, b) => b.c - a.c || a.n - b.n), ...list.filter(t => !t.c)];
  const max = Math.max(...list.map(t => t.c), ...extra.map(t => t.c), 1);
  const row = t => tlRow(t, max, { len: true, pk: t.id && window.FFM_ADMIN?.pick({ id: t.id, name: t.name, artist: e.artist }) });
  const head = tl.length ? `<span class="muted atr-sum">${played} of ${tl.length} played</span>` : '';
  const sw = tl.length ? `<div class="seg" id="albsort"><button data-as="album" class="${albSort === 'album' ? 'on' : ''}">Album order</button><button data-as="plays" class="${albSort === 'plays' ? 'on' : ''}">Most played</button></div>` : '';
  const more = extra.length ? `<div class="atr-x">Also scrobbled from this album</div>${extra.map(p => row({ ...p, n: '' })).join('')}` : '';
  return `<section class="sec"><div class="sec-h"><h2>Tracks ${head}</h2>${sw}</div><div class="ov-list">${list.map(row).join('')}${more}</div>${note}</section>`;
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

/* ---------------------------------------------------------------- settings (kept in this browser) */
const playOn = () => { try { return localStorage.getItem('ffm.play') !== '0'; } catch { return true; } };
const applyPlay = () => document.body.classList.toggle('noplay', !playOn());
applyPlay();
const pSettings = () => `<label class="set"><input type="checkbox" id="setplay" ${playOn() ? 'checked' : ''}><span><b>Display Play Buttons</b>
  <i>On artists, albums, tracks and the last scrobble. A play button finds the music in Spotify, in a new tab.</i></span></label>`;
document.addEventListener('change', e => {
  if (e.target.id !== 'setplay') return;
  try { localStorage.setItem('ffm.play', e.target.checked ? '1' : '0'); } catch { /* private mode */ }
  applyPlay();
});

/* ---------------------------------------------------------------- router */
const app = $('#app');
let tokenNow = 0, keepState = false;
// render the current page again where it is: same scroll position, list page and filter
function rerender() { keepScroll = keepState = true; return route(); }
async function route() {
  const token = ++tokenNow, keep = keepState;
  keepState = false;
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const query = new URLSearchParams(qs || '');
  const seg = path.split('/').filter(Boolean);
  const page = seg[0] || 'overview';
  document.title = 'FoundFM';
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.nav === (['artist', 'album', 'track'].includes(page) ? SING_INV[page] : page)));
  const navOn = $('#nav a.on'), nav = $('#nav');
  $('#ptitle').textContent = navOn?.dataset.nav === 'history' ? 'Edit history' : navOn?.textContent || 'FoundFM';
  if (navOn && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = navOn.offsetLeft - (nav.clientWidth - navOn.offsetWidth) / 2;
  tip.hidden = true;
  try {
    let html;
    if (page === 'overview') html = await pOverview(token);
    else if (['artists', 'albums', 'tracks'].includes(page)) html = await pList(page, token, query, keep);
    else if (page === 'scrobbles') html = await pScrobbles(token, query, keep);
    else if (page === 'stats') { if (query.get('year')) { heatYear = +query.get('year'); history.replaceState(null, '', '#/stats'); } html = await pStats(token); }
    else if (['artist', 'album', 'track'].includes(page)) html = await pEntity(page, +seg[1], token);
    else if (page === 'settings') html = pSettings();
    else if (window.FFM_PAGES && FFM_PAGES[page]) html = await FFM_PAGES[page](token, query);
    else html = '<div class="err">Page not found</div>';
    if (html === null || token !== tokenNow) return;
    app.innerHTML = html;
    app.classList.toggle('wide', ['overview', 'scrobbles', 'artists', 'albums', 'tracks', 'artist', 'album', 'track'].includes(page));
    drawPage();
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
  forget();
  [S, { items: YEARS }] = await Promise.all([api('/api/summary'), api('/api/years')]);
  lastCard();
  if (goto && location.hash !== goto) location.hash = goto; else await rerender();
}
window.FFM = { api, esc, fmt, link, sec, route: () => route(), rerender, forget, reload, bumpImg, tz: () => TZ };
addEventListener('hashchange', route);

/* the sidebar's last scrobble; a newer one also moves the periods, which are counted back from it */
async function lastCard() {
  const el = $('#last');
  let it;
  try { it = (await api('/api/scrobbles', { limit: 1 }, { fresh: true })).items[0]; } catch { return; }
  el.hidden = !it;
  if (!it) return;
  if (it.ts > S.last_ts) forget();
  if (it.ts > S.last_ts) try { S = await api('/api/summary'); } catch { /* the next tick asks again */ }
  const key = `${it.track_id}/${it.ts}/${it.track}/${it.artist}/${imgEpoch}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = `<a class="cv" href="#/track/${it.track_id}" title="${esc(`${it.track} · ${it.artist}`)}">${art('track', it.track_id, it.track, 'sq', 52)}</a>
    <div class="tx"><small>Last scrobble</small><b>${link('track', it.track_id, it.track)}</b><i>${link('artist', it.artist_id, it.artist)}</i></div>
    ${playLink('go', 'track', it.track, it.artist)}`;
  hookImages(el);
}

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
    foot(); lastCard(); setInterval(() => { foot(); lastCard(); }, 30000);
    route();
  } catch (e) {
    app.innerHTML = `<div class="err">Can't reach the FoundFM API: ${esc(e.message)}</div>`;
  }
})();
})();
