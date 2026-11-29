# nidonosara.com — Nido Hotel Nosara

**This folder is the single source of truth for nidonosara.com.** Edit here, commit, then deploy.
Retired copies — do not deploy from them: `~/Downloads/nido-cal`, `~/Downloads/nido-calendar-upload.zip`,
`~/Downloads/nidonosara-*.zip`, and any Claude session copy.

## Deploy (Cloudflare Pages, project `nidonosara`, Direct Upload)
1. Bump `?v=YYYYMMDD` on `styles.css` and `main.js` in `index.html` (and `styles.css` in `404.html`)
   whenever either file changes — Cloudflare tells browsers to cache them for 4 hours.
2. Zip the *contents* of this folder (not the folder itself), excluding `.git`, `README.md`, `checkout-worker/`:
   `cd ~/Desktop/NIDO/nido-website && zip -r ../nidonosara-deploy.zip . -x '.git/*' 'README.md' '.DS_Store' 'checkout-worker/*'`
3. Cloudflare → Workers & Pages → nidonosara → Create deployment → **Production** → upload the zip.
4. Commit: `git add -A && git commit -m "…"`.
Rollback: Deployments → previous deployment → ⋯ → Rollback.

## What's where
- `main.js` — booking search: date-range calendar (ported from Domo's `src/main.js`, `Cal` module),
  ThinkReservations hand-off (`goToBooking()` keeps GA4's `_gl`), events via `track()`.
  Minimum stay: `HOLIDAY.nights = 1` (Nido has no minimum stay in ThinkReservations).
- `styles.css` — site styles; calendar rules at the end (`.date-btn`, `.cal…`, phone bottom sheet ≤680px).
- Tracking: GA4 `G-1E3CJC6ZQD` loaded directly via gtag; GTM `GTM-WWQ6LX2S` must stay empty of GA4 tags.
  Cross-domain to `secure.thinkreservations.com` is set in GA4's Google tag (GTM-P37KVDSK) settings.
- ThinkReservations slug: `nidonosara`. Hand-off uses `?startDate=&endDate=&numberOfAdults=`.

## API checkout test (Nov 2026)
- `test-checkout.html`: internal, unlinked, noindex test of a custom checkout through the ThinkReservations API
  (availability → card nonce from the browser → create reservation). No GA4/GTM on purpose. Creates REAL bookings.
- `checkout-worker/worker.js`: separate Cloudflare Worker that holds the Think API key (secrets `THINK_API_KEY`,
  `TEST_TOKEN`; text var `HOTEL_ID=774890727698`). Deployed by pasting into the Cloudflare dashboard, not part of the Pages zip.
- Remove `test-checkout.html` (and delete the Worker / expire the key) once the test is done.

## Direct checkout (`/book`, built Nov 28 2026; in review, noindex)
- `book.html` + `book.js` + `book.css`: live availability → room → guest + card → card tokenized in the browser straight
  to nonce.thinkreservations.com → Worker `POST /api/book` creates the reservation in Think (channel `Online - Direct`).
- The Worker re-runs the availability search and books its own copy of the chosen offer (browser can't tamper with price/rate).
- Unknown outcomes (timeouts, 5xx) lock the form and tell the guest to check email: never auto-retry (double-charge risk).
- `_headers` sets a strict Content-Security-Policy on `/book*`. No GTM on this page (card data). Keep third-party scripts off it.
- Policy wording on the page (dialog + summary) mirrors the Think terms; change both together. Current policy: full stay
  charged at booking (Think BAR deposit 100%), free cancellation until 14 days before arrival (`POLICY` in book.js).
- Before launch: Turnstile site key in `book.js` CFG + `TURNSTILE_SECRET` in the Worker; remove `noindex` from `book.html`;
  point the homepage "Check Availability" buttons to `/book?start=&end=&adults=`; production API key without read:reservation.
