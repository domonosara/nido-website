// Nido checkout Worker: holds the ThinkReservations API key server-side.
// NOT an open proxy: only the fixed routes below are forwarded.
// Card data never passes through here; the browser sends the card directly to
// nonce.thinkreservations.com and only the single-use nonce id comes through.
//
// Settings → Variables and Secrets:
//   THINK_API_KEY (secret)  Restricted API key for Nido (rk_live_…)
//   HOTEL_ID      (text)    774890727698
//   TURNSTILE_SECRET (secret, required) Cloudflare Turnstile secret for /api/book
//
// Public route: POST /api/book  (the real checkout; channel "Online - Direct").

const API = 'https://api.thinkreservations.com';
const ALLOWED_ORIGINS = ['https://nidonosara.com', 'https://www.nidonosara.com'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const okOrigin = ALLOWED_ORIGINS.includes(origin) || /^https:\/\/[a-z0-9-]+\.nidonosara\.pages\.dev$/.test(origin);
    const cors = {
      'Access-Control-Allow-Origin': okOrigin ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const json = (body, status = 200) =>
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });

    if (!env.THINK_API_KEY || !env.HOTEL_ID) return json({ error: 'Worker not configured: set THINK_API_KEY and HOTEL_ID' }, 500);
    const hotel = encodeURIComponent(env.HOTEL_ID);
    const think = (path, init = {}) => fetch(API + path, {
      ...init,
      headers: { Authorization: `Bearer ${env.THINK_API_KEY}`, Accept: 'application/json',
                 ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    const relay = async (r) => {
      const text = await r.text();
      return json(JSON.stringify({ thinkStatus: r.status, body: safeParse(text) }), r.ok ? 200 : 502);
    };

    try {
      // Live priced availability
      if (req.method === 'GET' && url.pathname === '/api/availabilities') {
        const p = url.searchParams, q = new URLSearchParams();
        const ymd = /^\d{4}-\d{2}-\d{2}$/;
        if (!ymd.test(p.get('start_date') || '') || !ymd.test(p.get('end_date') || '')) return json({ error: 'start_date and end_date (yyyy-mm-dd) required' }, 400);
        q.set('start_date', p.get('start_date'));
        q.set('end_date', p.get('end_date'));
        q.set('number_of_adults', String(clampInt(p.get('adults'), 1, 1, 6)));
        q.set('number_of_children', String(clampInt(p.get('children'), 0, 0, 6)));
        if (p.get('coupon_code')) q.set('coupon_code', p.get('coupon_code').slice(0, 40));
        return relay(await think(`/v1/hotels/${hotel}/availabilities?${q}`));
      }

      // REAL CHECKOUT. Public, so it trusts nothing from the browser except the guest's choices:
      // it re-runs the availability search and books the server's own copy of the chosen offer.
      if (req.method === 'POST' && url.pathname === '/api/book') {
        const raw = await req.text();
        if (raw.length > 20000) return json({ error: 'too_large' }, 413);
        if (hasCardNumber(raw)) return json({ error: 'card_number_in_body' }, 400);
        let b; try { b = JSON.parse(raw); } catch { return json({ error: 'bad_json' }, 400); }

        // Bot / card-testing protection
        if (!env.TURNSTILE_SECRET) return json({ error: 'not_configured' }, 503);   // never take bookings without bot protection
        {
          const form = new FormData();
          form.append('secret', env.TURNSTILE_SECRET);
          form.append('response', String(b.turnstileToken || ''));
          form.append('remoteip', req.headers.get('CF-Connecting-IP') || '');
          const tv = await (await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form })).json();
          if (!tv.success) return json({ error: 'verification_failed' }, 403);
        }

        const ymd = /^\d{4}-\d{2}-\d{2}$/;
        const s = String(b.startDate || ''), e = String(b.endDate || '');
        const adults = clampInt(b.adults, 0, 0, 6);
        if (!ymd.test(s) || !ymd.test(e) || s >= e || adults < 1 || adults > 2) return json({ error: 'bad_stay' }, 400);
        if (b.acceptedTerms !== true) return json({ error: 'terms_not_accepted' }, 400);
        if (!/^[0-9a-f-]{20,64}$/i.test(String(b.nonceId || ''))) return json({ error: 'bad_payment_token' }, 400);

        const c = b.customer || {};
        const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
        const customer = {
          firstName: str(c.firstName, 60), lastName: str(c.lastName, 60), email: str(c.email, 120),
          phone: str(c.phone, 40), streetAddress: str(c.streetAddress, 120), locality: str(c.locality, 80),
          region: str(c.region, 80), country: str(c.country, 80), postalCode: str(c.postalCode, 20),
          agreedToMarketingEmails: c.agreedToMarketingEmails === true,
        };
        const missing = ['firstName', 'lastName', 'email', 'phone', 'streetAddress', 'locality', 'region', 'country', 'postalCode'].filter((k) => !customer[k]);
        if (missing.length || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(customer.email)) return json({ error: 'bad_customer', fields: missing }, 400);

        // Re-run the search; book only an offer Think returns for exactly this stay.
        const q = new URLSearchParams({ start_date: s, end_date: e, number_of_adults: String(adults), number_of_children: '0', number_of_pets: '0' });
        const ar = await think(`/v1/hotels/${hotel}/availabilities?${q}`);
        if (!ar.ok) return json({ error: 'availability_failed', thinkStatus: ar.status }, 502);
        const avail = await ar.json();
        const want = { unitKey: String(b.unitKey || ''), rateTypeId: String(b.rateTypeId || '') };
        let offer = null;
        for (const u of Array.isArray(avail) ? avail : []) {
          const unit = u.unit || {};
          const key = String(unit.roomTypeId || unit.id || unit.name || '');
          for (const o of u.rateTypeAvailabilities || []) {
            if (!o.booking) continue;
            const rid = String((o.rateType && o.rateType.id) || o.booking.rateTypeId || '');
            if (key === want.unitKey && rid === want.rateTypeId) { offer = o; break; }
          }
          if (offer) break;
        }
        if (!offer) return json({ error: 'sold_out' }, 409);

        const body = {
          channel: env.CHANNEL || 'Online - Direct',
          acceptedTermsAndConditions: true,
          customer,
          bookings: [offer.booking],
          lineItems: [],
          creditCardData: { type: 'NONCE', nonceId: String(b.nonceId) },
          arrivalTime: str(b.arrivalTime, 40) || undefined,
          specialAccommodations: str(b.specialRequests, 1000) || undefined,
        };
        const cr = await think(`/v1/hotels/${hotel}/reservations`, { method: 'POST', body: JSON.stringify(body) });
        const text = await cr.text();
        const res = safeParse(text);
        if (cr.status === 201 || cr.status === 200) {
          return json({ ok: true, confirmationId: res.confirmationId, total: res.total, taxes: res.taxes, subTotal: res.subTotal,
            deposit: res.deposit, paid: res.paid, remainingBalance: res.remainingBalance, startDate: s, endDate: e });
        }
        if (cr.status === 424) return json({ error: 'declined' }, 402);
        if (cr.status === 409) return json({ error: 'sold_out' }, 409);
        if (cr.status === 400) return json({ error: 'rejected', details: res && res.errorsMap ? Object.keys(res.errorsMap) : undefined }, 400);
        // Unknown outcome: the booking MAY exist. The browser must not retry automatically.
        return json({ error: 'unknown', thinkStatus: cr.status }, 502);
      }

      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 500);
    }
  },
};

// True if the text holds a Luhn-valid 13–19 digit number (a likely card number).
// Plain long ids that fail the Luhn check are allowed through.
function hasCardNumber(t) {
  for (const m of t.match(/\b\d{13,19}\b/g) || []) {
    let sum = 0, alt = false;
    for (let i = m.length - 1; i >= 0; i--) { let n = +m[i]; if (alt) { n *= 2; if (n > 9) n -= 9; } sum += n; alt = !alt; }
    if (sum % 10 === 0) return true;
  }
  return false;
}
function safeParse(t) { try { return JSON.parse(t); } catch { return t; } }
function clampInt(v, d, lo, hi) { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; }
