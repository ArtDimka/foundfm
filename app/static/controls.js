/* FoundFM form controls: number stepper, segments, date picker, artist / genre picker.
   Every control keeps its value in an <input data-k="key">, which sends a bubbling "change". Lists are JSON arrays. */
(() => {
'use strict';
const F = window.FFM;
const { esc, fmt } = F;
const $ = (s, el = document) => el.querySelector(s);
const low = s => s.toLowerCase();
const put = (input, v) => { input.value = v; input.dispatchEvent(new Event('change', { bubbles: true })); };

/* ---------------------------------------------------------------- number */
// empty: what an empty field means ("No limit"); without it the value cannot be cleared
function num(k, v, { min = 1, max = '', step = 1, empty = '', label = '' } = {}) {
  return `<div class="fc-num" data-min="${min}" data-max="${max}" data-step="${step}" ${empty ? 'data-null' : ''}><button type="button" tabindex="-1" data-by="-1" aria-label="Less"></button>
    <input type="text" inputmode="numeric" autocomplete="off" data-k="${k}" value="${v ?? ''}" placeholder="${esc(empty)}" aria-label="${esc(label)}"><button type="button" tabindex="-1" data-by="1" aria-label="More"></button></div>`;
}
function bump(box, by) {
  const input = $('input', box), { min, max, step } = box.dataset, s = +step, cur = input.value === '' ? null : +input.value;
  let n;
  if (by > 0) n = cur === null ? Math.max(+min, s) : (Math.floor(cur / s) + 1) * s;
  else if (cur === null) return;
  else { n = (Math.ceil(cur / s) - 1) * s; if (n < +min) n = 'null' in box.dataset ? '' : +min; }
  if (max && n > +max) n = +max;
  if (String(n) !== input.value) put(input, n);
}
let hold = null;
const release = () => { clearTimeout(hold); hold = null; };
document.addEventListener('pointerdown', e => {
  const b = e.target.closest('.fc-num [data-by]');
  if (!b || e.button) return;
  e.preventDefault();
  const box = b.parentElement, again = ms => { hold = setTimeout(() => { bump(box, +b.dataset.by); again(70); }, ms); };
  release(); bump(box, +b.dataset.by); again(420);
});
['pointerup', 'pointercancel', 'blur'].forEach(t => addEventListener(t, release));
document.addEventListener('input', e => {
  if (e.target.matches('.fc-num input')) e.target.value = e.target.value.replace(/\D/g, '').slice(0, 9);
});
document.addEventListener('change', e => {
  const box = e.target.closest('.fc-num');
  if (!box || e.target.value === '') return;
  const { min, max } = box.dataset;
  e.target.value = Math.max(+min, max ? Math.min(+max, +e.target.value) : +e.target.value);
}, true);

/* ---------------------------------------------------------------- segments and toggles */
const seg = (k, v, opts, label = '') => `<div class="seg fc-seg" role="group" aria-label="${esc(label)}">${opts.map(([o, t]) => `<button type="button" data-o="${esc(o)}" class="${String(v) === String(o) ? 'on' : ''}">${esc(t)}</button>`).join('')}<input type="hidden" data-k="${k}" value="${esc(v)}"></div>`;
const toggles = (k, values, opts) => `<div class="fc-pills" data-toggles>${opts.map(([o, t]) => `<button type="button" class="fc-pill pickable${values.includes(o) ? ' on' : ''}" data-o="${esc(o)}">${esc(t)}</button>`).join('')}<input type="hidden" data-k="${k}" value="${esc(JSON.stringify(values))}"></div>`;

/* ---------------------------------------------------------------- one popover at a time */
let pop = null;
function closePop() { if (pop) { pop.host.classList.remove('open'); pop.el.remove(); pop = null; } }
function openPop(host, cls, side) {
  closePop();
  const el = document.createElement('div');
  el.className = `fc-pop ${cls}`;
  host.classList.add('open'); host.appendChild(el);
  pop = { host, el, side };
  return el;
}
// after it is filled: beside the form (side) where there is room, else under its control; always inside the window
function placePop() {
  const { host, el, side } = pop, h = host.getBoundingClientRect(), form = (host.closest('form') || host).getBoundingClientRect();
  const beside = side && form.right + el.offsetWidth + 24 < innerWidth;
  if (beside) {
    el.style.left = `${form.right - h.left + 12}px`;
    el.style.top = `${Math.max(76 - h.top, Math.min(0, innerHeight - 16 - el.offsetHeight - h.top))}px`;
  } else {
    if (h.left + el.offsetWidth > form.right) { el.style.right = '0'; el.style.left = 'auto'; }
    const under = h.bottom + el.offsetHeight + 16 < innerHeight || h.top < el.offsetHeight + 80;
    el.style[under ? 'top' : 'bottom'] = 'calc(100% + 6px)';
  }
}
document.addEventListener('pointerdown', e => { if (pop && !pop.host.contains(e.target)) closePop(); });
document.addEventListener('keydown', e => { if (pop && e.key === 'Escape') { const b = $('[data-open]', pop.host); closePop(); b?.focus(); } });
addEventListener('hashchange', closePop);

/* ---------------------------------------------------------------- date */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = s => { const [y, m, d] = s.split('-'); return `${+d} ${MON[m - 1]} ${y}`; };
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const date = (k, v, empty) => `<div class="fc-date" data-empty="${esc(empty)}"><button type="button" class="fc-btn${v ? '' : ' none'}" data-open="cal">${v ? dayText(v) : esc(empty)}</button><input type="hidden" data-k="${k}" value="${v || ''}"></div>`;
let cal = null;   // { y, m, months: choosing a month }
function setDate(host, v) {
  const b = $('.fc-btn', host);
  b.textContent = v ? dayText(v) : host.dataset.empty; b.classList.toggle('none', !v);
  put($('input', host), v);
}
function drawCal() {
  const { y, m, months } = cal, value = $('input', pop.host).value, today = new Date().toLocaleDateString('en-CA', { timeZone: F.tz() });
  const nav = (by, t) => `<button type="button" class="fc-nav ${by < 0 ? 'l' : 'r'}" data-cal="${by}" aria-label="${t}"></button>`;
  let body;
  if (months) body = `<div class="fc-months">${MON.map((n, i) => `<button type="button" data-month="${i}" class="${value.startsWith(iso(y, i, 1).slice(0, 7)) ? 'on' : ''}" ${iso(y, i, 1) > today ? 'disabled' : ''}>${n}</button>`).join('')}</div>`;
  else {
    const lead = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7, n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    body = `<div class="fc-days">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(d => `<span>${d}</span>`).join('')}${Array.from({ length: n }, (_, i) => {
      const s = iso(y, m, i + 1);
      return `<button type="button" data-day="${s}" class="${s === value ? 'on' : s === today ? 'today' : ''}" ${s > today ? 'disabled' : ''}${i ? '' : ` style="grid-column:${lead + 1}"`}>${i + 1}</button>`;
    }).join('')}</div>`;
  }
  pop.el.innerHTML = `<div class="fc-calh">${nav(-1, months ? 'Previous year' : 'Previous month')}<button type="button" class="fc-title" data-cal="title">${months ? y : `${MON[m]} ${y}`}</button>${nav(1, months ? 'Next year' : 'Next month')}</div>
    ${body}${value ? '<button type="button" class="fc-clear" data-cal="clear">Clear</button>' : ''}`;
}

/* ---------------------------------------------------------------- artists and genres */
const ids = new Map();   // artist name -> library id
const learn = o => Object.entries(o).forEach(([n, i]) => ids.set(low(n), i));
const known = names => Object.fromEntries(names.filter(n => ids.has(low(n))).map(n => [n, ids.get(low(n))]));
const face = (name, size) => (ids.has(low(name)) ? F.art('artist', ids.get(low(name)), name, 'round', size)
  : `<div class="art round" style="--h:20;--s:${size}px"><span class="ini">${esc(name.trim().slice(0, 1).toUpperCase())}</span></div>`);
const tokens = (k, values, { kind, other = '', free = false }) => `<div class="fc-tok ${kind}" data-kind="${kind}" data-other="${other}" ${free ? 'data-free' : ''}><div class="fc-vals${values.length ? '' : ' empty'}">${vals(values, kind)}</div><input type="hidden" data-k="${k}" value="${esc(JSON.stringify(values))}"></div>`;
function vals(values, kind) {
  const add = kind === 'artist' && values.length ? '<button type="button" class="fc-ar add" data-open="tok"><span class="fc-plus"></span><b>Add</b></button>'
    : '<button type="button" class="fc-pill add" data-open="tok"><span class="fc-plus"></span>Add</button>';
  return values.map(v => (kind === 'artist'
    ? `<button type="button" class="fc-ar" data-rm="${esc(v)}" title="Remove ${esc(v)}">${face(v, 52)}<b>${esc(v)}</b></button>`
    : `<button type="button" class="fc-pill rm" data-rm="${esc(v)}" title="Remove ${esc(v)}">${esc(v)}</button>`)).join('') + add;
}
const values = host => JSON.parse($('input[data-k]', host).value);
const hostOf = k => $(`[data-k="${k}"]`)?.closest('.fc-tok');
function setVals(host, list) {
  const box = $('.fc-vals', host);
  box.innerHTML = vals(list, host.dataset.kind); box.classList.toggle('empty', !list.length);
  F.hookImages(host);
  put($('input[data-k]', host), JSON.stringify(list));
}
function toggle(host, name) {
  const now = values(host), had = now.some(v => low(v) === low(name));
  setVals(host, had ? now.filter(v => low(v) !== low(name)) : [...now, name]);
  const other = !had && host.dataset.other && hostOf(host.dataset.other);   // "only" and "leave out" exclude each other
  if (other && values(other).some(v => low(v) === low(name))) setVals(other, values(other).filter(v => low(v) !== low(name)));
  if (pop?.host === host) markPicked();
}
function markPicked() {
  const on = new Set(values(pop.host).map(low));
  pop.el.querySelectorAll('[data-pick]').forEach(b => { const y = on.has(low(b.dataset.pick)); b.classList.toggle('on', y); b.setAttribute('aria-pressed', y); });
}
let asked = 0;
async function fillPicker() {
  const p = pop, { kind } = p.host.dataset, q = $('.fc-q', p.el).value.trim(), mine = ++asked;
  let items;
  try {
    items = kind === 'artist' ? (await F.api('/api/top', { type: 'artists', q, limit: 60 })).items
      : (await F.api('/api/genres', { limit: 1000 })).items.filter(g => low(g.name).includes(low(q))).slice(0, 90);
  } catch { return; }
  if (pop !== p || mine !== asked) return;
  if (kind === 'artist') items.forEach(a => ids.set(low(a.name), a.id));
  const free = q && 'free' in p.host.dataset && !items.some(i => low(i.name) === low(q))
    ? `<button type="button" class="fc-free" data-pick="${esc(q)}">Add “${esc(q)}”, not in your library</button>` : '';
  const list = $('.fc-list', p.el);
  list.innerHTML = (items.map(i => (kind === 'artist'
    ? `<button type="button" class="fc-ar" data-pick="${esc(i.name)}" title="${esc(i.name)} · ${fmt(i.c)}">${face(i.name, 64)}<b>${esc(i.name)}</b></button>`
    : `<button type="button" class="fc-pill pickable" data-pick="${esc(i.name)}">${esc(i.name)}<i>${fmt(i.c)}</i></button>`)).join('')
    || (free ? '' : '<p>Nothing found</p>')) + free;
  list.scrollTop = 0;
  F.hookImages(list); markPicked();
}
function openPicker(host) {
  const artist = host.dataset.kind === 'artist';
  const el = openPop(host, `fc-picker ${host.dataset.kind}`, true);
  el.innerHTML = `<div class="fc-ph"><input type="text" class="fc-q" placeholder="${artist ? 'Search your artists' : 'Search genres'}" autocomplete="off" spellcheck="false" aria-label="Search"><button type="button" data-done>Done</button></div><div class="fc-list"></div>`;
  placePop(); fillPicker();
  $('.fc-q', el).focus({ preventScroll: true });
}
let typing = null;
document.addEventListener('input', e => { if (e.target.matches('.fc-q')) { clearTimeout(typing); typing = setTimeout(() => pop && fillPicker(), 150); } });

/* ---------------------------------------------------------------- keys and clicks */
document.addEventListener('keydown', e => {
  const box = e.target.closest?.('.fc-num');
  if (box && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); bump(box, e.key === 'ArrowUp' ? 1 : -1); }
  if (e.target.matches?.('.fc-q') && e.key === 'Enter') { e.preventDefault(); $('[data-pick]', pop.el)?.click(); }
});
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.o !== undefined && b.closest('.fc-seg')) {
    const box = b.closest('.fc-seg');
    box.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    return put($('input', box), d.o);
  }
  if (d.o !== undefined && b.closest('[data-toggles]')) {
    const box = b.closest('[data-toggles]');
    b.classList.toggle('on');
    return put($('input', box), JSON.stringify([...box.querySelectorAll('.on')].map(x => x.dataset.o)));
  }
  if (d.open) {
    const host = b.closest('.fc-date, .fc-tok');
    if (pop?.host === host) return closePop();
    if (d.open === 'tok') return openPicker(host);
    const at = $('input', host).value || new Date().toISOString();
    cal = { y: +at.slice(0, 4), m: +at.slice(5, 7) - 1, months: false };
    openPop(host, 'fc-cal'); drawCal(); return placePop();
  }
  if (d.rm !== undefined) return toggle(b.closest('.fc-tok'), d.rm);
  if (!pop || !pop.el.contains(b)) return;
  if (d.pick !== undefined) return toggle(pop.host, d.pick);
  if ('done' in d) return closePop();
  if (d.day) { setDate(pop.host, d.day); return closePop(); }
  if (d.month) { cal.m = +d.month; cal.months = false; }
  else if (d.cal === 'title') cal.months = !cal.months;
  else if (d.cal === 'clear') { setDate(pop.host, ''); return closePop(); }
  else if (cal.months) cal.y += +d.cal;
  else { const t = new Date(Date.UTC(cal.y, cal.m + +d.cal, 1)); cal.y = t.getUTCFullYear(); cal.m = t.getUTCMonth(); }
  drawCal();
});

window.FFM_FORM = { num, seg, toggles, date, tokens, learn, known, values, hostOf, toggle, setDate };
})();
