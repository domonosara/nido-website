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
const st = { start: '', end: '', adults: 2, groups: [], chosen: null, busy: false, locked: false, tsWidget: null };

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
  $('bk-checkout').hidden = true; $('bk-done').hidden = true;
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
        (p.refundable ? 'Free cancellation until ' + esc(fmtDate(p.lastFreeDay, { month: 'short', day: 'numeric' })) : 'Non-refundable') + '</div></div>' +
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
  el.querySelectorAll('button[data-g]').forEach((b) => b.addEventListener('click', () => choose(Number(b.dataset.g), Number(b.dataset.o))));
  track('view_item_list', { item_list_name: 'rooms', items: st.groups.map((g) => ({ item_id: g.key, item_name: g.name, price: g.offers[0].total })) });
}

// ---------- 2. Choose ----------
function choose(gi, oi) {
  const g = st.groups[gi], o = g.offers[oi];
  st.chosen = { group: g, offer: o };
  $('bk-results').hidden = true;
  renderSummary();
  $('bk-checkout').hidden = false;
  $('bk-error').hidden = true;
  $('bk-checkout').scrollIntoView({ behavior: 'smooth', block: 'start' });
  mountTurnstile();
  const item = { item_id: g.key, item_name: g.name, item_variant: o.rateName, price: o.total, quantity: 1 };
  track('select_item', { items: [item] });
  track('begin_checkout', { currency: 'USD', value: o.total, items: [item] });
}

function renderSummary() {
  const { group: g, offer: o } = st.chosen;
  const n = nightsBetween(st.start, st.end);
  const p = policyFor(st.start);
  const rem = Math.max(0, Math.round((o.total - o.deposit) * 100) / 100);
  $('bk-paybtn').textContent = 'Pay ' + usd(o.deposit) + ' and book';
  $('bk-summary').innerHTML = (g.img ? '<img src="' + esc(g.img) + '" alt="">' : '') +
    '<div class="bk-sum-body"><h3>' + esc(g.name) + '</h3>' +
    '<div class="bk-sum-note">' + esc(fmtDate(st.start)) + ' → ' + esc(fmtDate(st.end)) + '<br>' +
      plural(n, 'night', 'nights') + ' · ' + plural(st.adults, 'guest', 'guests') + ' · ' + esc(o.rateName) + '</div>' +
    '<div class="bk-sum-line"><span>Room (' + plural(n, 'night', 'nights') + ')</span><span>' + usd(o.price) + '</span></div>' +
    (o.fees ? '<div class="bk-sum-line"><span>Fees</span><span>' + usd(o.fees) + '</span></div>' : '') +
    '<div class="bk-sum-line"><span>13% VAT</span><span>' + usd(o.taxes) + '</span></div>' +
    '<div class="bk-sum-line total"><span>Total</span><span>' + usd(o.total) + '</span></div>' +
    '<div class="bk-sum-line today"><span>Due today</span><span>' + usd(o.deposit) + '</span></div>' +
    '<div class="bk-sum-note">' + (rem < 0.01 ? '<strong>Paid in full today.</strong>' :
      'Remaining <strong>' + usd(rem) + '</strong> due before arrival.') + '</div>' +
    '<div class="bk-sum-note">' + (p.refundable
      ? '<strong>Free cancellation until ' + esc(fmtDate(p.lastFreeDay, { month: 'long', day: 'numeric' })) + '</strong> for a full refund. After that, the stay is non-refundable.'
      : '<strong>Non-refundable.</strong> This stay is within ' + p.days + ' days of arrival, so it can’t be cancelled or refunded.') + '</div>' +
    '<button class="btn btn-light bk-change" type="button" id="bk-change">Change room or dates</button></div>';
  $('bk-change').addEventListener('click', () => {
    if (st.busy || st.locked) return;
    $('bk-checkout').hidden = true; $('bk-results').hidden = false;
    $('bk-results').scrollIntoView({ behavior: 'smooth' });
  });
}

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
function payLabel() { return 'Pay ' + usd(st.chosen.offer.deposit) + ' and book'; }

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
      number: cNum.value.replace(/\D/g, ''), cvv: cCvv.value, expirationDate: ex.slice(0, 2) + '/20' + ex.slice(2) } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id) throw new Error('nonce ' + r.status);
  return j.id;
}

$('bk-pay').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (st.busy || st.locked || !st.chosen) return;
  $('bk-error').hidden = true;
  const bad = validate();
  if (bad.length) {
    if (bad.length === 1 && bad[0] === 'g-terms') return showError('Please agree to the booking terms to continue.');
    const first = $(bad[0]); if (first && first.focus) first.focus();
    return showError('Please check the highlighted fields.');
  }
  if (CFG.turnstileSiteKey && !turnstileToken()) return showError('One moment: we’re running a quick security check. Try again in a few seconds.');

  const { group: g, offer: o } = st.chosen;
  const btn = $('bk-paybtn'); st.busy = true; btn.disabled = true;
  track('add_payment_info', { currency: 'USD', value: o.total });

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
        startDate: st.start, endDate: st.end, adults: st.adults, unitKey: g.key, rateTypeId: o.rateTypeId, nonceId,
        acceptedTerms: true, turnstileToken: turnstileToken(), arrivalTime: $('g-arrival').value, specialRequests: $('g-notes').value,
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
      'Check your email for a confirmation over the next few minutes. If nothing arrives, email <a href="mailto:' + CFG.email + '">' + CFG.email + '</a> and we’ll sort it out right away.');
  }
  st.busy = false; btn.disabled = false; btn.textContent = payLabel();
  resetTurnstile();
  if (r.status === 402) return showError('Your card was declined. Nothing has been charged. Please try another card.');
  if (r.status === 409) {
    showError('Sorry, that room was just booked for these dates. Nothing has been charged. <button type="button" class="bk-link" id="bk-research">See what’s still available</button>.');
    $('bk-research').addEventListener('click', () => search());
    return;
  }
  if (r.status === 403) return showError('Our security check didn’t go through. Please try again. Nothing has been charged.');
  return showError('Something in the form wasn’t accepted. Please check your details and try again. Nothing has been charged.');
});

// ---------- 4. Done ----------
function done(res) {
  const { group: g, offer: o } = st.chosen;
  st.locked = true; st.busy = false;
  $('bk-checkout').hidden = true; $('bk-results').hidden = true; status('');
  const rem = Number(res.remainingBalance);
  const p = policyFor(st.start);
  $('bk-done').innerHTML = '<h2>You’re booked.</h2><p>Confirmation number</p><div class="bk-conf">' + esc(res.confirmationId || '') + '</div>' +
    '<p><strong>' + esc(g.name) + '</strong> · ' + esc(fmtDate(st.start)) + ' → ' + esc(fmtDate(st.end)) + ' · ' + plural(st.adults, 'guest', 'guests') + '</p>' +
    '<p>Paid today: <strong>' + usd(res.paid) + '</strong> of ' + usd(res.total) +
      (rem > 0.009 ? '. The remaining ' + usd(rem) + ' is due before arrival.' : '.') + '</p>' +
    '<p>' + (p.refundable ? 'Free cancellation until ' + esc(fmtDate(p.lastFreeDay, { month: 'long', day: 'numeric', year: 'numeric' })) + ' for a full refund.' : 'This booking is non-refundable.') + '</p>' +
    '<p>A confirmation email is on its way to <strong>' + esc($('g-email').value) + '</strong>. Check-in is 3–8 pm.</p>' +
    '<p>Want us to plan surf lessons, transfers or dinner reservations? Reply to the confirmation email or write to <a href="mailto:' + CFG.email + '">' + CFG.email + '</a>.</p>';
  $('bk-done').hidden = false;
  $('bk-done').scrollIntoView({ behavior: 'smooth', block: 'start' });
  track('purchase', { transaction_id: res.confirmationId, currency: 'USD', value: Number(res.total), tax: Number(res.taxes),
    items: [{ item_id: g.key, item_name: g.name, item_variant: o.rateName, price: Number(res.total), quantity: 1 }] });
}

// ---------- Wiring ----------
$('bk-form').addEventListener('submit', (e) => { e.preventDefault(); search(); });
const dlg = $('bk-policy');
$('bk-policy-open').addEventListener('click', () => dlg.showModal());
dlg.querySelector('.bk-x').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
window.addEventListener('beforeunload', (e) => { if (st.busy) { e.preventDefault(); e.returnValue = ''; } });
$('year').textContent = new Date().getFullYear();
initDates();
