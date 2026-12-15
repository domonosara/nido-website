// Nido booking page (book.html) — STAGING branch think-payment-handoff.
// Flow: live availability (Worker → Think) → choose room (all-in price incl. 13% VAT) → hand off to ThinkReservations' own
// booking engine for guest details and payment. No card data is entered on this page.
'use strict';

const CFG = {
  worker: 'https://nido-checkout.bricoh.workers.dev',
  hotelId: '774890727698',
  ga4: 'G-1E3CJC6ZQD',
  email: 'reservations@nidonosara.com',
  thinkEngine: 'https://secure.thinkreservations.com/nidonosara/reservations/availability',
};

// ---------- Analytics (GA4 via gtag; cross-domain to Think kept for the fallback link) ----------
window.dataLayer = window.dataLayer || [];
function gtag() { dataLayer.push(arguments); }
gtag('js', new Date());
gtag('config', CFG.ga4, { linker: { domains: ['nidonosara.com', 'secure.thinkreservations.com'], decorate_forms: true } });
(function () { const s = document.createElement('script'); s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + CFG.ga4; document.head.appendChild(s); })();
const track = (name, params) => { try { gtag('event', name, params || {}); } catch (e) {} };

// ---------- Helpers ----------
const $ = (id) => document.getElementById(id);
const usd = (n) => (n == null || isNaN(n)) ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(n));
const pad = (n) => String(n).padStart(2, '0');
const isoLocal = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return isoLocal(d); };
const nightsBetween = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
const fmtDate = (s, opt) => parseISO(s).toLocaleDateString('en-US', opt || { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const todayISO = () => isoLocal(new Date());
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

const ROOMS = {
  loft: { title: 'Loft Studio', img: 'img/loft-1-1000.jpg', blurb: 'Two levels: kitchenette, dining bar and bathroom downstairs, a queen bed in an air-conditioned loft upstairs. Private patio by the pool.' },
  suite: { title: 'The Suite', img: 'img/suite-1-1000.jpg', blurb: 'One level, no stairs. Separate bedroom with a queen bed, living room, full kitchen and a walk-in shower.' },
};
const kindOf = (name) => /suite|apart/i.test(name || '') ? 'suite' : (/loft|studio/i.test(name || '') ? 'loft' : null);
const firstImage = (unit) => {
  const im = (unit && (unit.images || unit.imageFiles)) || [];
  const x = im[0];
  return typeof x === 'string' ? x : (x && (x.url || x.src || x.large || x.original)) || (unit && unit.image1) || '';
};

// Cancellation policy. MUST match the Cancellation Policy in ThinkReservations (Settings) and the terms dialog in book.html.
// Current (Nov 28 2026): full stay charged at booking (Think BAR deposit = 100%); cancel at least 14 days before arrival
// for a full refund; within 14 days, no-shows and early departures are non-refundable.
const POLICY = { freeCancelDays: 14 };
function policyFor(start) {
  const days = POLICY.freeCancelDays;
  const lastFreeDay = addDays(start, -days);       // "at least 14 days before arrival" → this day is the last free day
  return { days, lastFreeDay, cutoff: addDays(lastFreeDay, 1), refundable: todayISO() <= lastFreeDay };
}

// ---------- State ----------
// cart: rooms the guest is booking together (one reservation, one payment). Each keeps its own stay.
const st = { start: '', end: '', adults: 2, groups: [], cart: [], busy: false, locked: false };

// ---------- 1. Search ----------
const startEl = $('bk-start'), endEl = $('bk-end'), adultsEl = $('bk-adults');
function initDates() {
  const p = new URLSearchParams(location.search);
  const t = todayISO();
  startEl.min = t; endEl.min = addDays(t, 1);
  const s = p.get('start') || p.get('startDate') || p.get('start_date');
  const e = p.get('end') || p.get('endDate') || p.get('end_date');
  const a = p.get('adults') || p.get('numberOfAdults') || p.get('number_of_adults');
  if (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= t) startEl.value = s;
  if (e && /^\d{4}-\d{2}-\d{2}$/.test(e) && e > (startEl.value || t)) endEl.value = e;
  if (a === '1' || a === '2') adultsEl.value = a;
  startEl.addEventListener('change', () => {
    if (!startEl.value) return;
    endEl.min = addDays(startEl.value, 1);
    if (!endEl.value || endEl.value <= startEl.value) endEl.value = addDays(startEl.value, 1);
  });
  // Search as soon as the stay is complete (no extra "See rooms" press); the button still works.
  endEl.addEventListener('change', () => { if (startEl.value && endEl.value > startEl.value) search(); });
  adultsEl.addEventListener('change', () => { if (st.start && startEl.value && endEl.value > startEl.value) search(); });
  if (startEl.value && endEl.value) search();
}

function status(html, bad) { $('bk-status').innerHTML = html ? '<div class="msg' + (bad ? ' bad' : '') + '">' + html + '</div>' : ''; }
function fallbackLink(label) {
  const q = new URLSearchParams();
  if (st.start) q.set('startDate', st.start);
  if (st.end) q.set('endDate', st.end);
  q.set('numberOfAdults', String(st.adults));
  return '<a href="' + CFG.thinkEngine + '?' + q + '">' + (label || 'book on our reservation partner page') + '</a>';
}

async function search() {
  const s = startEl.value, e = endEl.value;
  if (!s || !e) return status('Choose your check-in and check-out dates.', true);
  if (s < todayISO()) return status('Check-in can’t be in the past.', true);
  if (e <= s) return status('Check-out must be after check-in.', true);
  st.start = s; st.end = e; st.adults = Number(adultsEl.value);
  history.replaceState(null, '', '?start=' + s + '&end=' + e + '&adults=' + st.adults);
  if (st.locked) return;
  $('bk-checkout').hidden = true; st.cart = [];
  status('Checking live availability…');
  track('search', { check_in: s, check_out: e, guests: st.adults, source: 'book_page' });
  let data;
  try {
    const r = await fetch(CFG.worker + '/api/availabilities?' + new URLSearchParams({ start_date: s, end_date: e, adults: String(st.adults) }));
    data = await r.json();
    if (!r.ok || data.thinkStatus !== 200) throw new Error('availability ' + r.status);
  } catch (err) {
    $('bk-results').hidden = true;
    return status('We couldn’t load live availability just now. Please try again, or ' + fallbackLink() + '.', true);
  }
  st.groups = groupOffers(data.body);
  renderResults();
}

// Think returns one entry per sellable unit; group units of the same room type and list each rate once.
function groupOffers(body) {
  const groups = new Map();
  const n = nightsBetween(st.start, st.end);
  (Array.isArray(body) ? body : []).forEach((u) => {
    const unit = u.unit || {};
    const key = String(unit.roomTypeId || unit.id || unit.name || '');
    const offers = (u.rateTypeAvailabilities || []).filter((o) => o && o.booking);
    if (!offers.length) return;
    if (!groups.has(key)) {
      const kind = kindOf(unit.name);
      groups.set(key, {
        key, kind, name: (kind && ROOMS[kind].title) || unit.name || 'Room',
        img: (kind && ROOMS[kind].img) || firstImage(unit), blurb: (kind && ROOMS[kind].blurb) || unit.description || '',
        count: 0,
        offers: offers.map((o) => ({
          rateTypeId: String((o.rateType && o.rateType.id) || o.booking.rateTypeId || ''),
          rateName: (o.rateType && o.rateType.name) || o.booking.rateTypeName || 'Best available rate',
          price: Number(o.price), taxes: Number(o.taxes), fees: Number(o.fees || 0), total: Number(o.total),
          deposit: Number(o.deposit), perNight: Number(o.averagePricePerDay) || (Number(o.price) / n),
        })).sort((a, b) => a.total - b.total),
      });
    }
    groups.get(key).count++;
  });
  return [...groups.values()].sort((a, b) => a.offers[0].total - b.offers[0].total);
}

function renderResults() {
  const el = $('bk-results');
  const n = nightsBetween(st.start, st.end);
  const when = fmtDate(st.start, { month: 'short', day: 'numeric' }) + ' – ' + fmtDate(st.end, { month: 'short', day: 'numeric', year: 'numeric' });
  if (!st.groups.length) {
    el.hidden = false;
    el.innerHTML = '<div class="bk-empty"><strong>No rooms available for ' + esc(when) + '.</strong><br>Try different dates, or <a href="mailto:' + CFG.email + '">email us</a>: we can sometimes make it work.</div>';
    status('');
    return;
  }
  status(esc(plural(n, 'night', 'nights') + ' · ' + when + ' · ' + plural(st.adults, 'guest', 'guests')));
  const p = policyFor(st.start);
  el.innerHTML = st.groups.map((g, gi) => {
    const rates = g.offers.map((o, oi) => '<div class="bk-rate">' +
      '<div><div class="bk-rate-name">' + esc(o.rateName) + '</div>' +
      '<div class="bk-price-lines">' + usd(o.perNight) + ' / night + 13% VAT · ' +
        (p.refundable ? 'Free cancellation until ' + esc(fmtDate(p.lastFreeDay, { month: 'short', day: 'numeric' }))
          : 'Non-refundable: arrival is within ' + p.days + ' days') + '</div></div>' +
      '<div class="bk-price">' + usd(o.total) + ' <small>total incl. VAT</small></div>' +
      '<button class="btn btn-dark" type="button" data-g="' + gi + '" data-o="' + oi + '">Book this room</button></div>').join('');
    return '<article class="bk-room">' + (g.img ? '<img src="' + esc(g.img) + '" alt="' + esc(g.name) + '" loading="lazy">' : '<div></div>') +
      '<div class="bk-room-body"><h2>' + esc(g.name) + '</h2>' +
      // No "X left" label: Think sells Nido by room type, so the search returns one entry per type, not a room count.
      // (A real count would need GET /inventory → roomsToSell.) Never show scarcity we can't back up.
      '<p class="bk-room-meta">Sleeps 2</p>' +
      '<p>' + esc(g.blurb) + '</p>' + rates + '</div></article>';
  }).join('');
  el.hidden = false;
  renderCartBar();
  el.querySelectorAll('button[data-g]').forEach((b) => b.addEventListener('click', () => choose(Number(b.dataset.g), Number(b.dataset.o))));
  track('view_item_list', { item_list_name: 'rooms', items: st.groups.map((g) => ({ item_id: g.key, item_name: g.name, price: g.offers[0].total })) });
}

// ---------- 2. Hand-off to ThinkReservations (STAGING) ----------
// No card entry on this page. The guest picks a room here (all-in price incl. 13% VAT), then continues to Think's own
// engine with dates and guests pre-filled, plus unitId so the chosen room is listed first (Think, Dec 4 2026: no link can
// put a room straight into the cart yet). The guest presses Reserve once there. If the room sold out in the meantime,
// Think says "The room you requested was not found" and lists all rooms.
const itemFor = (c) => ({ item_id: c.group.key, item_name: c.group.name, item_variant: c.offer.rateName, price: c.offer.total, quantity: 1 });

function thinkUrl(stay, unitId) {
  const q = new URLSearchParams({ startDate: stay.start, endDate: stay.end, numberOfAdults: String(stay.adults) });
  if (unitId) q.set('unitId', unitId);   // Think unit id (unit.id in the availabilities response)
  return CFG.thinkEngine + '?' + q;
}

function choose(gi, oi) {
  const g = st.groups[gi], o = g.offers[oi];
  // One room per hand-off: Think keeps its own cart, so extra rooms are added there ("Add Another Room").
  st.cart = [{ stay: { start: st.start, end: st.end, adults: st.adults }, group: { key: g.key, name: g.name, img: g.img }, offer: o }];
  track('select_item', { items: [itemFor(st.cart[0])] });
  showCheckout();
}

function showCheckout() {
  if (!st.cart.length) return backToRooms();
  const c = st.cart[0];
  $('bk-results').hidden = true; status('');
  renderSummary();
  $('bk-step-room').innerHTML = '<strong>' + esc(c.group.name) + '</strong> is at the top of the list: press <strong>Reserve</strong>' +
    (c.offer.rateName ? ' (' + esc(c.offer.rateName) + ')' : '') + '.';
  // A real link, so GA4's cross-domain linker adds _gl when it's pressed (and open-in-new-tab keeps the dates).
  $('bk-paybtn').href = thinkUrl(c.stay, c.group.key);
  $('bk-checkout').hidden = false;
  $('bk-checkout').scrollIntoView({ behavior: 'smooth', block: 'start' });
  track('begin_checkout', { currency: 'USD', value: c.offer.total, items: st.cart.map(itemFor) });
}

function backToRooms() {
  $('bk-checkout').hidden = true;
  st.cart = [];
  if (st.groups.length) { renderResults(); $('bk-results').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else $('bk-search-sec').scrollIntoView({ behavior: 'smooth' });
}
function renderCartBar() {}   // no multi-room cart in the hand-off version

function cancelLine(stay, long) {
  const p = policyFor(stay.start);
  const opt = long ? { month: 'long', day: 'numeric' } : { month: 'short', day: 'numeric' };
  return p.refundable
    ? '<strong>Free cancellation until ' + esc(fmtDate(p.lastFreeDay, opt)) + '</strong> for a full refund. After that, it’s non-refundable.'
    : '<strong>Non-refundable.</strong> Arrival is less than ' + p.days + ' days away, and our policy is no refunds within ' + p.days + ' days of arrival.';
}

function renderSummary() {
  const c = st.cart[0];
  const n = nightsBetween(c.stay.start, c.stay.end);
  const o = c.offer;
  const rem = Math.max(0, Math.round((o.total - o.deposit) * 100) / 100);
  $('bk-summary').innerHTML = (c.group.img ? '<img src="' + esc(c.group.img) + '" alt="">' : '') +
    '<div class="bk-sum-body"><div class="bk-sum-room">' +
      '<div class="bk-sum-room-head"><h3>' + esc(c.group.name) + '</h3></div>' +
      '<div class="bk-sum-note">' + esc(fmtDate(c.stay.start)) + ' → ' + esc(fmtDate(c.stay.end)) + '<br>' +
        plural(n, 'night', 'nights') + ' · ' + plural(c.stay.adults, 'guest', 'guests') + ' · ' + esc(o.rateName) + '</div>' +
      '<div class="bk-sum-line"><span>Room (' + plural(n, 'night', 'nights') + ')</span><span>' + usd(o.price) + '</span></div>' +
      '<div class="bk-sum-note bk-cancel">' + cancelLine(c.stay, true) + '</div></div>' +
    (o.fees ? '<div class="bk-sum-line"><span>Fees</span><span>' + usd(o.fees) + '</span></div>' : '') +
    '<div class="bk-sum-line"><span>13% VAT</span><span>' + usd(o.taxes) + '</span></div>' +
    '<div class="bk-sum-line total"><span>Total</span><span>' + usd(o.total) + '</span></div>' +
    '<div class="bk-sum-line today"><span>Due today</span><span>' + usd(o.deposit) + '</span></div>' +
    '<div class="bk-sum-note">' + (rem < 0.01 ? '<strong>Paid in full when you book.</strong>' : 'Remaining <strong>' + usd(rem) + '</strong> due before arrival.') + '</div>' +
    '<div class="bk-sum-actions"><button class="btn btn-light" type="button" id="bk-change">Change room or dates</button></div></div>';
  $('bk-change').addEventListener('click', backToRooms);
}

// The hand-off click. GA4's linker decorates this link with _gl on mousedown/click (cross-domain to Think).
// The event goes by beacon so it survives the page change.
$('bk-paybtn').addEventListener('click', () => {
  const c = st.cart[0]; if (!c) return;
  track('booking_handoff', { source: 'book_page', item: c.group.name, rate: c.offer.rateName, currency: 'USD', value: c.offer.total,
    check_in: c.stay.start, check_out: c.stay.end, guests: c.stay.adults, transport_type: 'beacon' });
});

// ---------- Wiring ----------
$('bk-form').addEventListener('submit', (e) => { e.preventDefault(); search(); });
const dlg = $('bk-policy');
$('bk-policy-open').addEventListener('click', () => dlg.showModal());
dlg.querySelector('.bk-x').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
$('year').textContent = new Date().getFullYear();
initDates();
