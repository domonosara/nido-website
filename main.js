// Nido Nosara: booking search for ThinkReservations.
// Change the shortname here AND in the hard-coded links in index.html
// (search for "secure.thinkreservations.com/nidonosara").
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

// One helper for every site event (same as Domo). Pushes to the dataLayer for GTM
// and sends to GA4 via gtag. GTM must NOT have a tag that forwards these to GA4.
const track = (event, data = {}) => {
  (window.dataLayer = window.dataLayer || []).push({ event, ...data });
  if (typeof window.gtag === 'function') window.gtag('event', event, data);
};

const today = iso(new Date());
startEl.min = today;
endEl.min = addDays(today, 1);

const nights = () => {
  if (!startEl.value || !endEl.value) return undefined;
  const [a, b] = [startEl.value, endEl.value].map((v) => new Date(`${v}T12:00:00`));
  return Math.round((b - a) / 86400000);
};

// Build the ThinkReservations link from whatever the guest has filled in.
function bookingUrl(adultsOverride) {
  const adults = adultsOverride || adultsEl.value;
  if (startEl.value && endEl.value) {
    const q = new URLSearchParams({ start_date: startEl.value, end_date: endEl.value, number_of_adults: adults });
    return `${TR_BASE}/availability?${q}`;
  }
  return `${TR_BASE}?number_of_adults=${adults}`;
}

// Keep every "Book" link's real href in sync with the chosen dates, so the
// browser follows a normal <a href> and gtag can add the _gl linker parameter.
const bookLinks = document.querySelectorAll('[data-book]');
const syncLinks = () => bookLinks.forEach((a) => { a.href = bookingUrl(a.dataset.adults); });

startEl.addEventListener('change', () => {
  if (!startEl.value) return;
  const minOut = addDays(startEl.value, 1);
  endEl.min = minOut;
  if (!endEl.value || endEl.value < minOut) endEl.value = minOut;
  syncLinks();
  track('select_dates', { step: 'check_in', nights: nights() });
});
endEl.addEventListener('change', () => {
  if (!endEl.value) return;
  syncLinks();
  track('select_dates', { step: 'check_out', nights: nights() });
});
adultsEl.addEventListener('change', syncLinks);

// Search: the form submits natively (GET to ThinkReservations) so gtag can
// decorate it with _gl. We only stop it when dates are missing.
form.addEventListener('submit', (e) => {
  if (!startEl.value || !endEl.value) {
    e.preventDefault();
    const el = startEl.value ? endEl : startEl;
    el.showPicker?.();
    el.focus();
    return;
  }
  track('search', { check_in: startEl.value, check_out: endEl.value, guests: Number(adultsEl.value), source: 'header' });
  track('booking_handoff', { source: 'search' });
});

bookLinks.forEach((a) => {
  a.addEventListener('click', () => {
    const data = { source: a.dataset.source || 'link' };
    if (a.dataset.item) data.item = a.dataset.item;
    track('booking_handoff', data);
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
