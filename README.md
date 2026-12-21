# nidonosara.com — Nido Hotel Nosara

**This GitHub repo (domonosara/nido-website) is the single source of truth for nidonosara.com** (since Dec 15, 2026).
The old folders in ~/Desktop/NIDO are retired; don't deploy from them.

## Deploy (Cloudflare Worker `nido-site`, Workers Builds connected to this repo)
- Work on a branch. Every push builds a private preview at `https://<branch>-nido-site.bricoh.workers.dev`
  (noindex, GA4/GTM IDs swapped out). The booking API refuses requests from preview hosts, so /book can't book there.
- Merge to `main` only after Brian OKs the preview: main deploys the real site.
- `cf-build.sh` copies the site into `dist/` (leaves out README, checkout-worker/, build files).
- Bump `?v=YYYYMMDD` on `styles.css` and `main.js` in `index.html` (and `styles.css` in `404.html`) whenever they change.
- The checkout Worker (`checkout-worker/worker.js`) is still deployed by hand to Worker `nido-checkout`.

## What's where
- `main.js` — booking search: date-range calendar (ported from Domo's `src/main.js`, `Cal` module),
  hand-off to `/book` via `goToBooking()`, events via `track()`.
  Minimum stay: `HOLIDAY.nights = 1` (Nido has no minimum stay in ThinkReservations).
- Fonts are self-hosted in `fonts/` (Bricolage Grotesque 700–800, Figtree variable); no Google Fonts request.
- Photos: each `img/*.jpg` used on the page has an `.avif` twin served via `<picture>` (JPG is the fallback and is still used for og:image, schema and sitemap).
  New photo? Add both: `python3 -c "from PIL import Image; Image.open('img/x.jpg').save('img/x.avif','AVIF',quality=50)"`.
- `styles.css` — site styles; calendar rules at the end (`.date-btn`, `.cal…`, phone bottom sheet ≤680px).
- Tracking: GA4 `G-1E3CJC6ZQD` loaded directly via gtag; GTM `GTM-WWQ6LX2S` must stay empty of GA4 tags.
  Meta Pixel `1185814813951469` (Dec 21 2026) on the homepage only, not /book; main.js `track()` also sends
  InitiateCheckout (booking_handoff) and Contact (generate_lead) to it.
  Cross-domain to `secure.thinkreservations.com` is set in GA4's Google tag (GTM-P37KVDSK) settings.
- ThinkReservations slug: `nidonosara` (used only as the /book fallback now).

## Direct checkout (`/book`, live Nov 29 2026)
- `book.html` + `book.js` + `book.css`: live availability → room → guest + card → card tokenized in the browser straight
  to nonce.thinkreservations.com → Worker `POST /api/book` creates the reservation in Think (channel `Online - Direct`).
- The Worker re-runs the availability search and books its own copy of the chosen offer (browser can't tamper with price/rate).
- Unknown outcomes (timeouts, 5xx) lock the form and tell the guest to check email: never auto-retry (double-charge risk).
- `_headers` sets a strict Content-Security-Policy on `/book*`. No GTM on this page (card data). Keep third-party scripts off it.
- Policy wording on the page (dialog + summary) mirrors the Think terms; change both together. Current policy: full stay
  charged at booking (Think BAR deposit 100%), free cancellation until 14 days before arrival (`POLICY` in book.js).
- All homepage "Book"/"Check Availability" buttons and the header search go to `/book?start=&end=&adults=` (main.js `bookingUrl`).
- Worker (`checkout-worker/worker.js`, pasted into Cloudflare Worker `nido-checkout`): routes `/api/availabilities`, `/api/book` only.
  Secrets: `THINK_API_KEY` (Think key "Nido Checkout Production": read:hotel, read:rate, read:availability, read:room,
  write:reservation), `TURNSTILE_SECRET` (widget "Nido checkout"; site key in book.js). `HOTEL_ID=774890727698`.
- Fallback: if availability fails, /book links to Think's own engine (secure.thinkreservations.com/nidonosara).
