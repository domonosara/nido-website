// Nido Nosara: booking search. Since Nov 2026 all "Book" buttons go to our own checkout at /book
// (book.html, which books through the ThinkReservations API). TR_BASE stays for reference/fallback only.
const TR_SHORTNAME = 'nidonosara';
const TR_BASE = `https://secure.thinkreservations.com/${TR_SHORTNAME}/reservations`;

const form = document.getElementById('booking');
const startEl = document.getElementById('start_date');
const endEl = document.getElementById('end_date');
const adultsEl = document.getElementById('number_of_adults');

// ISO date (YYYY-MM-DD) in the guest's local time zone.
const iso = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const addDays = (s, n) => {
  const [y, m, d] = s.split('-').map(Number);
  return iso(new Date(y, m - 1, d + n));
};
const today = iso(new Date());

// One helper for every site event (same as Domo). Pushes to the dataLayer for GTM
// and sends to GA4 via gtag (Nido loads gtag directly; its GTM container has no GA4 tags,
// so nothing is counted twice). GTM must NOT get a tag that forwards these to GA4.
// Never name an event parameter source, medium or campaign: GA4 reads them as the session's traffic source
// (that is how bookings ended up credited to "header / (none)"). Use placement for where on the page a click came from.
const track = (event, data = {}) => {
  (window.dataLayer = window.dataLayer || []).push({ event, ...data });
  if (typeof window.gtag === 'function') window.gtag('event', event, data);
  // Meta Pixel (Nido ads): standard events Meta can optimize for.
  const meta = { booking_handoff: 'InitiateCheckout', generate_lead: 'Contact' }[event];
  if (meta && typeof window.fbq === 'function') window.fbq('track', meta);
};

// Minimum stay. Nido has no minimum stay in ThinkReservations, so this is 1 night all year.
// Kept in Domo's shape so a holiday minimum can be switched on later by changing `nights`.
const HOLIDAY = { from: '12-23', to: '01-01', nights: 1 };
const defaultNights = (iso) => { const md = iso.slice(5); return (md >= HOLIDAY.from || md <= HOLIDAY.to) ? HOLIDAY.nights : 1; };

// Our own checkout (/book). It reads start/end/adults and searches straight away.
const BOOK_PAGE = '/book';
function bookingUrl(adultsOverride) {
  const adults = adultsOverride || adultsEl.value || 2;
  if (startEl.value && endEl.value) {
    const q = new URLSearchParams({ start: startEl.value, end: endEl.value, adults });
    return `${BOOK_PAGE}?${q}`;
  }
  return BOOK_PAGE;
}

// ---- Date-range calendar ------------------------------------------------
// One calendar for check-in and check-out, like the big booking sites: pick check-in and it moves
// straight on to check-out, showing the stay as a range. Browsers only let a page open their own
// date picker right after a direct tap, so the native one can't hop to check-out by itself.
// The date fields stay real <input>s (hidden), so the rest of the code and the no-script fallback
// work unchanged.
const Cal = (() => {
  const MAX_NIGHTS = 60;
  const valueProp = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const label = (s) => parse(s).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const long = (s) => parse(s).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const monthKey = (s) => s.slice(0, 7);
  const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return iso(d).slice(0, 7); };
  const nightsBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
  const narrow = () => window.matchMedia('(max-width: 680px)').matches;

  const el = document.createElement('div');
  el.className = 'cal';
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Choose your dates');
  el.innerHTML = `
    <div class="cal-head"><p class="cal-step" aria-live="polite"></p><button type="button" class="cal-x" aria-label="Close">×</button></div>
    <div class="cal-body">
      <button type="button" class="cal-nav cal-prev" aria-label="Previous month">‹</button>
      <button type="button" class="cal-nav cal-next" aria-label="Next month">›</button>
      <div class="cal-months"></div>
    </div>
    <div class="cal-foot"><button type="button" class="cal-clear">Clear dates</button><span class="cal-sum"></span><button type="button" class="btn btn-dark cal-done">Done</button></div>`;
  const shade = document.createElement('div');
  shade.className = 'cal-shade';
  shade.hidden = true;
  document.body.append(shade, el);
  const $ = (q) => el.querySelector(q);

  let ctx = null;          // the form being edited: { s, e, sync, anchor, onDone }
  let phase = 'start';     // which date the next click sets
  let view = '';           // first month shown, YYYY-MM
  let hover = '';

  const minNights = (start) => defaultNights(start);
  function blocked(d) {
    if (d < today) return true;
    if (phase === 'end' && ctx.s.value) {
      const st = ctx.s.value;
      if (d <= st) return false; // clicking on or before check-in restarts the stay
      return d < addDays(st, minNights(st)) || d > addDays(st, MAX_NIGHTS);
    }
    return false;
  }

  function month(ym) {
    const [y, m] = ym.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const days = new Date(y, m, 0).getDate();
    const st = ctx.s.value, en = ctx.e.value || (phase === 'end' && hover > st ? hover : '');
    let cells = '<span class="cal-pad"></span>'.repeat(first.getDay());
    for (let d = 1; d <= days; d++) {
      const v = iso(new Date(y, m - 1, d));
      const cls = ['cal-day'];
      if (v === today) cls.push('is-today');
      if (v === st) cls.push('is-start');
      if (en && v === en) cls.push('is-end');
      if (st && en && v > st && v < en) cls.push('in-range');
      if (st && en && v === st) cls.push('has-range');
      const off = blocked(v);
      cells += `<button type="button" class="${cls.join(' ')}" data-d="${v}" aria-label="${long(v)}"${off ? ' disabled' : ''}${v === st || v === ctx.e.value ? ' aria-pressed="true"' : ''}>${d}</button>`;
    }
    const name = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return `<div class="cal-month"><p class="cal-title">${name}</p><div class="cal-grid">${['S','M','T','W','T','F','S'].map((w) => `<span class="cal-dow">${w}</span>`).join('')}${cells}</div></div>`;
  }

  function render() {
    const count = narrow() ? 1 : 2;
    const months = [];
    for (let i = 0; i < count; i++) months.push(month(addMonths(view, i)));
    $('.cal-months').innerHTML = months.join('');
    $('.cal-prev').disabled = view <= monthKey(today);
    const st = ctx.s.value, en = ctx.e.value;
    const min = st ? minNights(st) : 1;
    $('.cal-step').textContent = phase === 'start'
      ? 'Select your check-in date'
      : `Select your check-out date${min > 1 ? ` · ${min}-night minimum over the holidays` : ''}`;
    $('.cal-sum').textContent = st && en ? `${label(st)} – ${label(en)} · ${nightsBetween(st, en)} night${nightsBetween(st, en) > 1 ? 's' : ''}` : st ? `${label(st)} – …` : '';
    $('.cal-clear').hidden = !st;
    if (ctx.single) ctx.btns.start.classList.add('is-active');
    else { ctx.btns.start.classList.toggle('is-active', phase === 'start'); ctx.btns.end.classList.toggle('is-active', phase === 'end'); }
  }

  function place() {
    if (narrow()) { el.style.cssText = ''; return; }
    const r = ctx.anchor.getBoundingClientRect();
    const w = el.offsetWidth || 660;
    const left = Math.min(Math.max(12, r.left), window.innerWidth - w - 12);
    let top = r.bottom + 10;
    const h = el.offsetHeight || 420;
    if (top + h > window.innerHeight - 12) top = r.top - h - 10 > 12 ? r.top - h - 10 : Math.max(12, window.innerHeight - h - 12);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function open(c, which) {
    ctx = c;
    phase = which === 'end' && c.s.value ? 'end' : 'start';
    const base = (phase === 'end' ? c.e.value || c.s.value : c.s.value) || today;
    view = monthKey(base < today ? today : base);
    hover = '';
    el.hidden = false;
    shade.hidden = !narrow();
    document.documentElement.classList.toggle('cal-open', narrow());
    render();
    place();
    const focus = el.querySelector('.cal-day[aria-pressed="true"]:not(:disabled)') || el.querySelector('.cal-day:not(:disabled)');
    if (!narrow()) focus?.focus({ preventScroll: true });
  }

  function close(done) {
    if (!ctx || el.hidden) return;
    const c = ctx;
    if (done && c.s.value && !c.e.value) c.e.value = addDays(c.s.value, minNights(c.s.value));
    el.hidden = true;
    shade.hidden = true;
    c.btns.start.classList.remove('is-active'); c.btns.end.classList.remove('is-active');
    document.documentElement.classList.remove('cal-open');
    c.sync();
    if (done && c.s.value && c.e.value) c.onDone?.();
    ctx = null;
  }

  function pick(d) {
    const st = ctx.s.value;
    if (phase === 'start' || !st || d <= st) {
      ctx.s.value = d;
      // A new check-in always asks for a new check-out (the next tap), so an old one never lingers.
      ctx.e.value = '';
      phase = 'end';
      ctx.sync();
      track('select_dates', { step: 'check_in' });
      render();
      return;
    }
    ctx.e.value = d;
    ctx.sync();
    track('select_dates', { step: 'check_out', nights: nightsBetween(st, d) });
    render();
    setTimeout(() => close(true), 180);
  }

  el.addEventListener('click', (ev) => {
    const day = ev.target.closest('.cal-day');
    if (day && !day.disabled) return pick(day.dataset.d);
    if (ev.target.closest('.cal-prev')) { view = addMonths(view, -1); return render(); }
    if (ev.target.closest('.cal-next')) { view = addMonths(view, 1); return render(); }
    if (ev.target.closest('.cal-clear')) { ctx.s.value = ''; ctx.e.value = ''; phase = 'start'; ctx.sync(); return render(); }
    if (ev.target.closest('.cal-done')) return close(true);
    if (ev.target.closest('.cal-x')) return close(false);
  });
  // Hover preview for a real mouse only. On iPhone a tap fires mouseover first; redrawing the
  // calendar under the finger makes Safari drop the tap, so check-out never got set.
  el.addEventListener('pointerover', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    const day = ev.target.closest('.cal-day');
    if (phase !== 'end' || !day || day.disabled || ctx.e.value) return;
    if (day.dataset.d !== hover) { hover = day.dataset.d; render(); }
  });
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { close(false); ctx?.anchor.focus(); return; }
    const day = ev.target.closest('.cal-day');
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key];
    if (!day || !step) return;
    ev.preventDefault();
    const target = addDays(day.dataset.d, step);
    if (target < today) return;
    if (!el.querySelector(`[data-d="${target}"]`)) { view = addMonths(view, step > 0 ? 1 : -1); render(); }
    el.querySelector(`[data-d="${target}"]`)?.focus();
  });
  shade.addEventListener('click', () => close(true));
  document.addEventListener('pointerdown', (ev) => {
    if (!ctx || el.hidden || narrow()) return;
    if (el.contains(ev.target) || ctx.form.contains(ev.target)) return;
    close(true);
  });
  window.addEventListener('resize', () => { if (ctx && !el.hidden) { shade.hidden = !narrow(); render(); place(); } });
  window.addEventListener('scroll', () => { if (ctx && !el.hidden) place(); }, { passive: true });

  // Turn a form's two <input type="date"> into the calendar's trigger. Inside a .field-dates field
  // they become one "Dates" button (Feb 8 – 11 · 3 nights); otherwise one button per date.
  function attach(form, s, e, sync, onDone) {
    const single = !!s.closest('.field-dates');
    const ctxFor = { form, s, e, sync, onDone, single, anchor: s.closest('label') || s, btns: {} };
    const mkBtn = () => { const b = document.createElement('button'); b.type = 'button'; b.className = 'date-btn'; b.setAttribute('aria-haspopup', 'dialog'); return b; };
    const get = (inp) => valueProp.get.call(inp);
    const refresh = () => { if (ctx === ctxFor && !el.hidden) render(); };
    const watch = (inp, paint) => {
      Object.defineProperty(inp, 'value', { configurable: true, get() { return get(inp); }, set(v) { valueProp.set.call(inp, v); paint(); } });
      inp.type = 'hidden';
      inp.required = false;
    };
    if (single) {
      const btn = mkBtn();
      const paint = () => {
        const st = get(s), en = get(e);
        if (st && en) {
          const n = nightsBetween(st, en);
          const a = parse(st), b = parse(en);
          const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
          const range = `${a.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${sameMonth ? b.getDate() : b.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
          btn.innerHTML = `${range}<span class="date-nights"> · ${n} night${n > 1 ? 's' : ''}</span>`;
          btn.setAttribute('aria-label', `Dates: ${long(st)} to ${long(en)}, ${n} night${n > 1 ? 's' : ''}. Change dates`);
        } else if (st) {
          btn.textContent = `${parse(st).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – check-out?`;
          btn.setAttribute('aria-label', `Check-in ${long(st)}. Choose check-out`);
        } else {
          btn.textContent = 'Add dates';
          btn.setAttribute('aria-label', 'Add dates');
        }
        btn.classList.toggle('is-empty', !(st && en));
        refresh();
      };
      watch(s, paint); watch(e, paint);
      e.after(btn);
      ctxFor.btns = { start: btn, end: btn };
      paint();
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        if (ctx === ctxFor && !el.hidden) return close(false);
        open(ctxFor, get(s) && !get(e) ? 'end' : 'start');
      });
    } else {
      const make = (inp, which) => {
        const btn = mkBtn();
        const paint = () => {
          const v = get(inp);
          btn.textContent = v ? label(v) : 'Add date';
          btn.classList.toggle('is-empty', !v);
          btn.setAttribute('aria-label', `${which === 'start' ? 'Check-in' : 'Check-out'}: ${v ? long(v) : 'choose a date'}`);
          refresh();
        };
        watch(inp, paint);
        inp.after(btn);
        ctxFor.btns[which] = btn;
        paint();
        btn.addEventListener('click', (ev) => { ev.preventDefault(); if (ctx === ctxFor && !el.hidden && phase === which) return close(false); open(ctxFor, which); });
      };
      make(s, 'start');
      make(e, 'end');
    }
    return (which) => open(ctxFor, which);
  }
  return { attach, close };
})();

// Hand a guest to ThinkReservations by script while keeping Google's cross-domain link (_gl).
// GA4 adds _gl to links when they're pressed, never to a scripted page change, so we let it tag a
// temporary link first. Without this, bookings show up in Analytics as coming from ThinkReservations.
function goToBooking(url) {
  let out = url;
  try {
    const a = document.createElement('a');
    a.href = url;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    out = a.href;
    a.remove();
  } catch {}
  window.location.href = out;
}

// Keep every "Book" link's href in step with the chosen dates (so open-in-new-tab carries them too).
const bookLinks = document.querySelectorAll('[data-book]');
const syncLinks = () => bookLinks.forEach((a) => { a.href = bookingUrl(a.dataset.adults); });

startEl.min = today;
endEl.min = addDays(today, 1);
// Picking the check-out date is the guest's "search": go straight to /book with the dates (guests default to the
// header's value and can be changed on /book). Saves scrolling back up to press Check Availability.
const openCal = Cal.attach(form, startEl, endEl, () => syncLinks(), () => {
  track('search', { check_in: startEl.value, check_out: endEl.value, guests: Number(adultsEl.value), placement: 'calendar' });
  track('booking_handoff', { placement: 'calendar' });
  goToBooking(bookingUrl());
});
form.openCal = openCal;
adultsEl.addEventListener('change', syncLinks);

// Search: no dates → open the calendar instead of submitting.
form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!startEl.value || !endEl.value) {
    openCal(startEl.value ? 'end' : 'start');
    return;
  }
  track('search', { check_in: startEl.value, check_out: endEl.value, guests: Number(adultsEl.value), placement: 'header' });
  track('booking_handoff', { placement: 'search' });
  goToBooking(bookingUrl());
});

// "Book" links: no dates → open the calendar in the header search; with dates → hand off.
bookLinks.forEach((a) => {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    if (!(startEl.value && endEl.value)) {
      openCal('start');
      return;
    }
    const data = { placement: a.dataset.source || 'link' };
    if (a.dataset.item) data.item = a.dataset.item;
    track('booking_handoff', data);
    goToBooking(bookingUrl(a.dataset.adults));
  });
});

// Email link counts as a lead (Nido has no contact form).
document.querySelectorAll('a[href^="mailto:"]').forEach((a) => {
  a.addEventListener('click', () => track('generate_lead', { form: 'email' }));
});

// Room photo sliders: arrows on desktop, swipe on phones.
document.querySelectorAll('.slider').forEach((slider) => {
  const track = slider.querySelector('.slides');
  const prev = slider.querySelector('.prev');
  const next = slider.querySelector('.next');
  const count = slider.querySelector('.slide-count');
  const total = track.children.length;
  const index = () => Math.round(track.scrollLeft / track.clientWidth);
  const update = () => {
    const i = index();
    count.textContent = `${i + 1} / ${total}`;
    prev.disabled = i === 0;
    next.disabled = i === total - 1;
  };
  prev.addEventListener('click', () => track.scrollBy({ left: -track.clientWidth }));
  next.addEventListener('click', () => track.scrollBy({ left: track.clientWidth }));
  track.addEventListener('scroll', () => requestAnimationFrame(update), { passive: true });
  update();
});

// Suite tour video in a pop-up.
const tour = document.getElementById('tour');
const tourVideo = document.getElementById('tour-video');
document.querySelector('.tour-open')?.addEventListener('click', () => {
  tour.showModal();
  track('video_play', { video: 'suite-tour' });
  tourVideo.play().catch(() => {});
});
document.querySelector('.tour-close').addEventListener('click', () => tour.close());
tour.addEventListener('click', (e) => { if (e.target === tour) tour.close(); });
tour.addEventListener('close', () => tourVideo.pause());

// Main video: big play button, then normal controls.
const film = document.querySelector('.film-player');
if (film) {
  const v = film.querySelector('video');
  film.querySelector('.film-play').addEventListener('click', () => {
    film.classList.add('playing');
    track('video_play', { video: 'nido-film' });
    v.controls = true;
    v.play().catch(() => {});
  });
}

document.getElementById('year').textContent = new Date().getFullYear();
