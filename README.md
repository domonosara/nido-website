# nidonosara.com — Nido Hotel Nosara

**This folder is the single source of truth for nidonosara.com.** Edit here, commit, then deploy.
Retired copies — do not deploy from them: `~/Downloads/nido-cal`, `~/Downloads/nido-calendar-upload.zip`,
`~/Downloads/nidonosara-*.zip`, and any Claude session copy.

## Deploy (Cloudflare Pages, project `nidonosara`, Direct Upload)
1. Bump `?v=YYYYMMDD` on `styles.css` and `main.js` in `index.html` (and `styles.css` in `404.html`)
   whenever either file changes — Cloudflare tells browsers to cache them for 4 hours.
2. Zip the *contents* of this folder (not the folder itself), excluding `.git`, `README.md`:
   `cd ~/Desktop/NIDO/nido-website && zip -r ../nidonosara-deploy.zip . -x '.git/*' 'README.md' '.DS_Store'`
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
