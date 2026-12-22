// Nido direct checkout (book.html).
// Flow: live availability (Worker → Think) → choose room → guest + card → card tokenized in the browser
// straight to Think's nonce service → Worker books it in Think (channel "Online - Direct").
// The card number and CVV never go to our Worker and are never logged.
'use strict';

const CFG = {
  worker: 'https://nido-checkout.bricoh.workers.dev',
  hotelId: '774890727698',
  turnstileSiteKey: '0x4AAAAAAGXruGDK2neASvhd',   // Cloudflare Turnstile widget "Nido checkout" (secret is TURNSTILE_SECRET in the Worker)
  ga4: 'G-1E3CJC6ZQD',
  email: 'reservations@nidonosara.com',
  whatsapp: 'https://wa.me/50684753931',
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
const MAX_ROOMS = 4;
const st = { start: '', end: '', adults: 2, groups: [], cart: [], busy: false, locked: false, tsWidget: null };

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
  $('bk-checkout').hidden = true; $('bk-cartbar').hidden = true;
  status('Checking live availability…');
  track('search', { check_in: s, check_out: e, guests: st.adults, placement: 'book_page' });
  let data;
  try {
    const r = await fetch(CFG.worker + '/api/availabilities?' + new URLSearchParams({ start_date: s, end_date: e, adults: String(st.adults) }));
    data = await r.json();
    if (!r.ok || data.thinkStatus !== 200) throw new Error('availability ' + r.status);
  } catch (err) {
    $('bk-results').hidden = true;
    return status('We couldn’t load live availability just now. Please try again, ' + fallbackLink() + ', or <a href="' + CFG.whatsapp + '" target="_blank" rel="noopener">WhatsApp us</a>.', true);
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
    el.innerHTML = '<div class="bk-empty"><strong>No rooms available for ' + esc(when) + '.</strong><br>Try different dates, or <a href="' + CFG.whatsapp + '" target="_blank" rel="noopener">WhatsApp us</a> or <a href="mailto:' + CFG.email + '">email us</a>: we can sometimes make it work.</div>';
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
      '<button class="btn btn-dark" type="button" data-g="' + gi + '" data-o="' + oi + '">' + (st.cart.length ? 'Add this room' : 'Book this room') + '</button></div>').join('');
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

// ---------- 2. Cart + checkout ----------
const itemFor = (c) => ({ item_id: c.group.key, item_name: c.group.name, item_variant: c.offer.rateName, price: c.offer.total, quantity: 1 });
const cartTotals = () => st.cart.reduce((t, c) => ({ price: t.price + c.offer.price, fees: t.fees + c.offer.fees, taxes: t.taxes + c.offer.taxes,
  total: t.total + c.offer.total, deposit: t.deposit + c.offer.deposit }), { price: 0, fees: 0, taxes: 0, total: 0, deposit: 0 });

function choose(gi, oi) {
  if (st.cart.length >= MAX_ROOMS) return status('You can book up to ' + MAX_ROOMS + ' rooms online. For more, <a href="' + CFG.whatsapp + '" target="_blank" rel="noopener">WhatsApp us</a> or <a href="mailto:' + CFG.email + '">email us</a>.', true);
  const g = st.groups[gi], o = g.offers[oi];
  st.cart.push({ stay: { start: st.start, end: st.end, adults: st.adults }, group: { key: g.key, name: g.name, img: g.img }, offer: o });
  track('select_item', { items: [itemFor(st.cart[st.cart.length - 1])] });
  showCheckout();
}

function showCheckout() {
  if (!st.cart.length) return backToRooms();
  $('bk-results').hidden = true; $('bk-cartbar').hidden = true; status('');
  renderSummary();
  $('bk-checkout').hidden = false;
  $('bk-error').hidden = true;
  $('bk-checkout').scrollIntoView({ behavior: 'smooth', block: 'start' });
  mountTurnstile();
  track('begin_checkout', { currency: 'USD', value: cartTotals().total, items: st.cart.map(itemFor) });
}

function backToRooms() {
  if (st.busy || st.locked) return;
  $('bk-checkout').hidden = true;
  if (st.groups.length) { renderResults(); $('bk-results').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else { renderCartBar(); $('bk-search-sec').scrollIntoView({ behavior: 'smooth' }); }
}

function renderCartBar() {
  const bar = $('bk-cartbar');
  if (!st.cart.length || !$('bk-checkout').hidden) { bar.hidden = true; return; }
  bar.innerHTML = '<span><strong>' + plural(st.cart.length, 'room', 'rooms') + '</strong> in your booking · ' + usd(cartTotals().total) +
    '. Pick another room below, or change the dates above to add a room for different dates.</span>' +
    '<button class="btn btn-dark" type="button" id="bk-tocheckout">Continue to checkout</button>';
  bar.hidden = false;
  $('bk-tocheckout').addEventListener('click', showCheckout);
}

function cancelLine(stay, long) {
  const p = policyFor(stay.start);
  const opt = long ? { month: 'long', day: 'numeric' } : { month: 'short', day: 'numeric' };
  return p.refundable
    ? '<strong>Free cancellation until ' + esc(fmtDate(p.lastFreeDay, opt)) + '</strong> for a full refund. After that, it’s non-refundable.'
    : '<strong>Non-refundable.</strong> Arrival is less than ' + p.days + ' days away, and our policy is no refunds within ' + p.days + ' days of arrival.';
}

function renderSummary() {
  const t = cartTotals();
  const rem = Math.max(0, Math.round((t.total - t.deposit) * 100) / 100);
  const multi = st.cart.length > 1;
  $('bk-paybtn').textContent = payLabel();
  const rooms = st.cart.map((c, i) => {
    const n = nightsBetween(c.stay.start, c.stay.end);
    return '<div class="bk-sum-room">' +
      '<div class="bk-sum-room-head"><h3>' + esc(c.group.name) + '</h3>' +
        (multi ? '<button type="button" class="bk-link bk-remove" data-i="' + i + '">Remove</button>' : '') + '</div>' +
      '<div class="bk-sum-note">' + esc(fmtDate(c.stay.start)) + ' → ' + esc(fmtDate(c.stay.end)) + '<br>' +
        plural(n, 'night', 'nights') + ' · ' + plural(c.stay.adults, 'guest', 'guests') + ' · ' + esc(c.offer.rateName) + '</div>' +
      '<div class="bk-sum-line"><span>Room (' + plural(n, 'night', 'nights') + ')</span><span>' + usd(c.offer.price) + '</span></div>' +
      '<div class="bk-sum-note bk-cancel">' + cancelLine(c.stay, true) + '</div></div>';
  }).join('');
  $('bk-summary').innerHTML = (!multi && st.cart[0].group.img ? '<img src="' + esc(st.cart[0].group.img) + '" alt="">' : '') +
    '<div class="bk-sum-body">' + rooms +
    (t.fees ? '<div class="bk-sum-line"><span>Fees</span><span>' + usd(t.fees) + '</span></div>' : '') +
    '<div class="bk-sum-line"><span>13% VAT</span><span>' + usd(t.taxes) + '</span></div>' +
    '<div class="bk-sum-line total"><span>Total' + (multi ? ' (' + st.cart.length + ' rooms)' : '') + '</span><span>' + usd(t.total) + '</span></div>' +
    '<div class="bk-sum-line today"><span>Due today</span><span>' + usd(t.deposit) + '</span></div>' +
    '<div class="bk-sum-note">' + (rem < 0.01 ? '<strong>Paid in full today.</strong>' : 'Remaining <strong>' + usd(rem) + '</strong> due before arrival.') + '</div>' +
    '<div class="bk-sum-actions">' +
      (st.cart.length < MAX_ROOMS ? '<button class="btn btn-light" type="button" id="bk-addroom">+ Add another room</button>' : '') +
      (!multi ? '<button class="btn btn-light" type="button" id="bk-change">Change room or dates</button>' : '') +
    '</div></div>';
  const add = $('bk-addroom'); if (add) add.addEventListener('click', backToRooms);
  const chg = $('bk-change'); if (chg) chg.addEventListener('click', () => { if (st.busy || st.locked) return; st.cart = []; backToRooms(); });
  $('bk-summary').querySelectorAll('.bk-remove').forEach((b) => b.addEventListener('click', () => {
    if (st.busy || st.locked) return;
    st.cart.splice(Number(b.dataset.i), 1); renderSummary();
  }));
}

// Meta browser IDs (set by the pixel on the homepage), passed to the booking server for the Purchase event.
const metaCookies = () => { const g = (n) => (document.cookie.match('(?:^|; )' + n + '=([^;]*)') || [])[1]; const enc = (v) => { try { return v ? btoa(decodeURIComponent(v)) : undefined; } catch (e) { return undefined; } }; return { fbp: enc(g('_fbp')), fbc: enc(g('_fbc')) }; };  // base64: the raw cookies hold 13-digit timestamps the Worker's card-number guard could mistake for a card

// Where the guest came from (attribution.js), base64 like the Meta cookies: gclids, referrers and
// timestamps can hold long digit runs the Worker's card-number guard would reject.
const sourceB64 = () => { try { const s = window.nidoSource && window.nidoSource(); return s ? btoa(unescape(encodeURIComponent(JSON.stringify(s)))) : undefined; } catch (e) { return undefined; } };

// ---------- Turnstile (bot / card-testing protection) ----------
function mountTurnstile() {
  if (!CFG.turnstileSiteKey || st.tsWidget !== null) return;
  const go = () => { st.tsWidget = window.turnstile.render('#bk-turnstile', { sitekey: CFG.turnstileSiteKey, appearance: 'interaction-only' }); };
  if (window.turnstile) return go();
  window.onTurnstileLoad = go;
  const s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onTurnstileLoad';
  s.async = true; document.head.appendChild(s);
}
const turnstileToken = () => (CFG.turnstileSiteKey && window.turnstile && st.tsWidget !== null) ? window.turnstile.getResponse(st.tsWidget) : '';
const resetTurnstile = () => { try { if (window.turnstile && st.tsWidget !== null) window.turnstile.reset(st.tsWidget); } catch (e) {} };

// ---------- 3. Pay ----------
const cNum = $('c-num'), cExp = $('c-exp'), cCvv = $('c-cvv');
cNum.addEventListener('input', () => { const d = cNum.value.replace(/\D/g, '').slice(0, 19); cNum.value = d.replace(/(\d{4})(?=\d)/g, '$1 '); });
cExp.addEventListener('input', () => { const d = cExp.value.replace(/\D/g, '').slice(0, 4); cExp.value = d.length > 2 ? d.slice(0, 2) + ' / ' + d.slice(2) : d; });
cCvv.addEventListener('input', () => { cCvv.value = cCvv.value.replace(/\D/g, '').slice(0, 4); });
const luhn = (s) => { let sum = 0, alt = false; for (let i = s.length - 1; i >= 0; i--) { let n = +s[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; } return s.length >= 13 && sum % 10 === 0; };

function showError(html) { const e = $('bk-error'); e.innerHTML = html; e.hidden = false; e.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
function clearCard() { cNum.value = ''; cCvv.value = ''; }
function payLabel() { return 'Pay ' + usd(cartTotals().deposit) + ' and book'; }

function validate() {
  const bad = [];
  ['g-first', 'g-last', 'g-email', 'g-phone', 'g-street', 'g-city', 'g-region', 'g-postal', 'g-country', 'c-name'].forEach((id) => {
    const el = $(id); const ok = !!el.value.trim(); el.setAttribute('aria-invalid', ok ? 'false' : 'true'); if (!ok) bad.push(id);
  });
  const email = $('g-email');
  if (email.value.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value.trim())) { email.setAttribute('aria-invalid', 'true'); bad.push('g-email'); }
  const numOk = luhn(cNum.value.replace(/\D/g, '')); cNum.setAttribute('aria-invalid', numOk ? 'false' : 'true'); if (!numOk) bad.push('c-num');
  const ex = cExp.value.replace(/\D/g, ''); let expOk = ex.length === 4;
  if (expOk) { const mm = +ex.slice(0, 2), yy = 2000 + +ex.slice(2), now = new Date(); expOk = mm >= 1 && mm <= 12 && (yy > now.getFullYear() || (yy === now.getFullYear() && mm >= now.getMonth() + 1)); }
  cExp.setAttribute('aria-invalid', expOk ? 'false' : 'true'); if (!expOk) bad.push('c-exp');
  const cvvOk = /^\d{3,4}$/.test(cCvv.value); cCvv.setAttribute('aria-invalid', cvvOk ? 'false' : 'true'); if (!cvvOk) bad.push('c-cvv');
  if (!$('g-terms').checked) bad.push('g-terms');
  return bad;
}

async function tokenizeCard() {
  const ex = cExp.value.replace(/\D/g, '');
  const r = await fetch('https://nonce.thinkreservations.com/businesses/' + CFG.hotelId + '/nonces', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ businessId: CFG.hotelId, data: { type: 'MANUAL_ENTRY', cardholderName: $('c-name').value.trim(),
      number: cNum.value.replace(/\D/g, ''), cvv: cCvv.value, expirationDate: ex.slice(0, 2) + '/20' + ex.slice(2),
      // Billing address with the card (fields of Think's ManualEntry card data) so the processor can run address checks (AVS).
      streetAddress: $('g-street').value.trim(), locality: $('g-city').value.trim(), region: $('g-region').value.trim(),
      postalCode: $('g-postal').value.trim(), country: $('g-country').value.trim() } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error('nonce ' + r.status);
  return j.id;
}

$('bk-pay').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (st.busy || st.locked || !st.cart.length) return;
  $('bk-error').hidden = true;
  const bad = validate();
  if (bad.length) {
    if (bad.length === 1 && bad[0] === 'g-terms') return showError('Please agree to the booking terms to continue.');
    const first = $(bad[0]); if (first && first.focus) first.focus();
    return showError('Please check the highlighted fields.');
  }
  if (CFG.turnstileSiteKey && !turnstileToken()) return showError('One moment: we’re running a quick security check. Try again in a few seconds.');

  const btn = $('bk-paybtn'); st.busy = true; btn.disabled = true;
  track('add_payment_info', { currency: 'USD', value: cartTotals().total });

  // a) Card → Think, straight from the browser.
  let nonceId;
  try { btn.textContent = 'Securing your card…'; nonceId = await tokenizeCard(); }
  catch (err) {
    st.busy = false; btn.disabled = false; btn.textContent = payLabel();
    return showError('We couldn’t verify that card. Please check the number, expiry and security code, or try another card. Nothing has been charged.');
  }
  finally { clearCard(); }

  // b) Book (Worker → Think). From here on, an unclear result must never be retried automatically.
  btn.textContent = 'Confirming your booking…';
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 45000);
  let r = null, j = {};
  try {
    r = await fetch(CFG.worker + '/api/book', {
      method: 'POST', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: st.cart.map((c) => ({ startDate: c.stay.start, endDate: c.stay.end, adults: c.stay.adults, unitKey: c.group.key, rateTypeId: c.offer.rateTypeId })),
        nonceId, acceptedTerms: true, meta: metaCookies(), source: sourceB64(), turnstileToken: turnstileToken(), specialRequests: $('g-notes').value,
        customer: { firstName: $('g-first').value, lastName: $('g-last').value, email: $('g-email').value, phone: $('g-phone').value,
          streetAddress: $('g-street').value, locality: $('g-city').value, region: $('g-region').value, postalCode: $('g-postal').value,
          country: $('g-country').value, agreedToMarketingEmails: $('g-mkt').checked },
      }),
    });
    j = await r.json().catch(() => ({}));
  } catch (err) { r = null; }
  finally { clearTimeout(timer); }

  if (r && r.ok && j.ok) return done(j);

  const retryable = r && [400, 402, 403, 409].includes(r.status);
  if (!retryable) {
    // Unknown outcome (timeout, network, server error): the reservation may exist. Lock the form.
    st.locked = true; btn.textContent = 'Please check your email';
    track('booking_unknown_result', { status: r ? r.status : 0 });
    return showError('<strong>We couldn’t confirm your booking.</strong> It may still have gone through, so please don’t try again yet. ' +
      'Check your email for a confirmation over the next few minutes. If nothing arrives, <a href="' + CFG.whatsapp + '" target="_blank" rel="noopener">WhatsApp us at +506 8475 3931</a> or email <a href="mailto:' + CFG.email + '">' + CFG.email + '</a> and we’ll sort it out right away.');
  }
  st.busy = false; btn.disabled = false; btn.textContent = payLabel();
  resetTurnstile();
  if (r.status === 402) return showError('Your card was declined. Nothing has been charged. Please try another card.');
  if (r.status === 409) {
    showError('Sorry, ' + (st.cart.length > 1 ? 'one of these rooms is' : 'that room is') + ' no longer available for those dates. Nothing has been charged. <button type="button" class="bk-link" id="bk-research">See what’s still available</button>.');
    $('bk-research').addEventListener('click', () => { st.cart = []; search(); });
    return;
  }
  if (r.status === 403) return showError('Our security check didn’t go through. Please try again. Nothing has been charged.');
  return showError('Something in the form wasn’t accepted. Please check your details and try again. Nothing has been charged.');
});

// ---------- 4. Done ----------
function done(res) {
  st.locked = true; st.busy = false;
  $('bk-checkout').hidden = true; $('bk-results').hidden = true; $('bk-cartbar').hidden = true; status('');
  const rem = Number(res.remainingBalance);
  const rooms = st.cart.map((c) => '<li><strong>' + esc(c.group.name) + '</strong> · ' + esc(fmtDate(c.stay.start)) + ' → ' + esc(fmtDate(c.stay.end)) +
    ' · ' + plural(c.stay.adults, 'guest', 'guests') + '<br><span class="bk-small">' + cancelLine(c.stay, true) + '</span></li>').join('');
  $('bk-done').innerHTML = '<h2>You’re booked.</h2><p>Confirmation number</p><div class="bk-conf">' + esc(res.confirmationId || '') + '</div>' +
    '<ul class="bk-done-rooms">' + rooms + '</ul>' +
    '<p>Paid today: <strong>' + usd(res.paid) + '</strong> of ' + usd(res.total) +
      (rem > 0.009 ? '. The remaining ' + usd(rem) + ' is due before arrival.' : '.') + '</p>' +
    '<p>A confirmation email is on its way to <strong>' + esc($('g-email').value) + '</strong>. Check-in is 3–8 pm; arriving later is no problem, just let us know.</p>' +
    '<p>Want us to plan surf lessons, transfers or dinner reservations? <a href="' + CFG.whatsapp + '" target="_blank" rel="noopener">WhatsApp us</a>, reply to the confirmation email or write to <a href="mailto:' + CFG.email + '">' + CFG.email + '</a>.</p>';
  $('bk-done').hidden = false;
  $('bk-done').scrollIntoView({ behavior: 'smooth', block: 'start' });
  track('purchase', { transaction_id: res.confirmationId, currency: 'USD', value: Number(res.total), tax: Number(res.taxes), items: st.cart.map(itemFor) });
}

// Marketing opt-in: pre-checked for everyone (owner's decision, Dec 1 2026), guest can untick.
// Note: EU/UK (GDPR) and Canada (CASL) don't treat a pre-ticked box as consent. Export from Think filtered on agreedToMarketingEmails.
$('g-mkt').checked = true;

// ---------- Wiring ----------
$('bk-form').addEventListener('submit', (e) => { e.preventDefault(); search(); });
const dlg = $('bk-policy');
$('bk-policy-open').addEventListener('click', () => dlg.showModal());
dlg.querySelector('.bk-x').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
window.addEventListener('beforeunload', (e) => { if (st.busy) { e.preventDefault(); e.returnValue = ''; } });
$('year').textContent = new Date().getFullYear();
initDates();
