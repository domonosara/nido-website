// Nido checkout Worker: holds the ThinkReservations API key server-side.
// NOT an open proxy: only the fixed routes below are forwarded.
// Card data never passes through here; the browser sends the card directly to
// nonce.thinkreservations.com and only the single-use nonce id comes through.
//
// Settings → Variables and Secrets:
//   THINK_API_KEY (secret)  Restricted API key for Nido (rk_live_…)
//   HOTEL_ID      (text)    774890727698
//   TURNSTILE_SECRET (secret, required) Cloudflare Turnstile secret for /api/book
//   META_CAPI_TOKEN (secret, optional) Meta Conversions API token for pixel 1185814813951469. Unset = no Meta events.
//   META_TEST_EVENT_CODE (text, optional) Events Manager test code. While set, real purchases go to Test events
//     only and GET /api/meta-check sends a test event and shows Meta's reply. Delete it after testing.
// Optional binding: RECORDS (KV namespace) for a backup copy of the terms record. Primary copy: Think's Dietary Restrictions field.
//
// Public route: POST /api/book  (the real checkout; channel "Online - Direct").

const API = 'https://api.thinkreservations.com';
const ALLOWED_ORIGINS = ['https://nidonosara.com', 'https://www.nidonosara.com'];

export default {
  async fetch(req, env, ctx) {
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
      // Meta Conversions API check (see metaCheck); off unless META_TEST_EVENT_CODE is set.
      if (req.method === 'GET' && url.pathname === '/api/meta-check') {
        if (!env.META_TEST_EVENT_CODE || !env.META_CAPI_TOKEN) return json({ error: 'not found' }, 404);
        return json(await metaCheck(env));
      }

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
        if (raw.length > 30000) return json({ error: 'too_large' }, 413);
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

        // Cart: 1–4 rooms, each with its own stay. (Older single-room requests are accepted too.)
        const ymd = /^\d{4}-\d{2}-\d{2}$/;
        const rawItems = Array.isArray(b.items) ? b.items
          : [{ startDate: b.startDate, endDate: b.endDate, adults: b.adults, unitKey: b.unitKey, rateTypeId: b.rateTypeId }];
        if (!rawItems.length || rawItems.length > 4) return json({ error: 'bad_cart' }, 400);
        const items = rawItems.map((it) => ({
          s: String(it.startDate || ''), e: String(it.endDate || ''), adults: clampInt(it.adults, 0, 0, 6),
          unitKey: String(it.unitKey || ''), rateTypeId: String(it.rateTypeId || ''),
        }));
        if (items.some((it) => !ymd.test(it.s) || !ymd.test(it.e) || it.s >= it.e || it.adults < 1 || it.adults > 2)) return json({ error: 'bad_stay' }, 400);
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

        // Re-run the search for each stay; book only offers Think returns for exactly that stay.
        const searches = new Map();
        const bookings = [];
        for (const it of items) {
          const sk = it.s + '|' + it.e + '|' + it.adults;
          if (!searches.has(sk)) {
            const q = new URLSearchParams({ start_date: it.s, end_date: it.e, number_of_adults: String(it.adults), number_of_children: '0', number_of_pets: '0' });
            const ar = await think(`/v1/hotels/${hotel}/availabilities?${q}`);
            if (!ar.ok) return json({ error: 'availability_failed', thinkStatus: ar.status }, 502);
            searches.set(sk, await ar.json());
          }
          let offer = null;
          for (const u of Array.isArray(searches.get(sk)) ? searches.get(sk) : []) {
            const unit = u.unit || {};
            const key = String(unit.roomTypeId || unit.id || unit.name || '');
            for (const o of u.rateTypeAvailabilities || []) {
              if (!o.booking) continue;
              const rid = String((o.rateType && o.rateType.id) || o.booking.rateTypeId || '');
              if (key === it.unitKey && rid === it.rateTypeId) { offer = o; break; }
            }
            if (offer) break;
          }
          if (!offer) return json({ error: 'sold_out' }, 409);
          bookings.push(JSON.parse(JSON.stringify(offer.booking)));   // a copy per room; Think assigns the rooms
        }

        const body = {
          channel: env.CHANNEL || 'Online - Direct',
          acceptedTermsAndConditions: true,
          customer,
          bookings,
          lineItems: [],
          creditCardData: { type: 'NONCE', nonceId: String(b.nonceId) },
          arrivalTime: str(b.arrivalTime, 40) || undefined,
          specialAccommodations: str(b.specialRequests, 1000) || undefined,   // guest's own words only
          // Terms-acceptance record (evidence for cancellation disputes). Nido has no restaurant, so this
          // otherwise-unused field holds it: staff can see it in Think. Change for a hotel that uses dietary notes.
          dietaryRestrictions: termsRecord(items, req, env),
        };
        // Where the guest came from (attribution.js on the site): appended to the same staff-only field.
        const srcText = sourceRecord(decodeSource(b.source));
        if (srcText) body.dietaryRestrictions += '\n\n' + srcText;
        let cr = await think(`/v1/hotels/${hotel}/reservations`, { method: 'POST', body: JSON.stringify(body) });
        let text = await cr.text();
        let res = safeParse(text);
        // If Think rejects the request (400) and we added the source lines, try once more without them:
        // the source is nice to have and must never cost a booking. A 400 means nothing was booked or charged.
        if (cr.status === 400 && srcText) {
          body.dietaryRestrictions = termsRecord(items, req, env);
          cr = await think(`/v1/hotels/${hotel}/reservations`, { method: 'POST', body: JSON.stringify(body) });
          text = await cr.text();
          res = safeParse(text);
        }
        if (cr.status === 201 || cr.status === 200) {
          // Optional backup copy in Cloudflare KV (binding RECORDS); skipped when no binding is set.
          if (env.RECORDS && res && res.confirmationId) {
            const record = { confirmationId: res.confirmationId, record: termsRecord(items, req, env), source: srcText || null,
              guest: { name: customer.firstName + ' ' + customer.lastName, email: customer.email },
              total: res.total, paid: res.paid, userAgent: (req.headers.get('User-Agent') || '').slice(0, 300) };
            try { await env.RECORDS.put(res.confirmationId, JSON.stringify(record, null, 2)); } catch (e) { /* never fail a booking over this */ }
          }
          // Meta Conversions API: report the purchase server-side (no Meta script on the card page).
          // Runs after the response; a failure here never affects the booking.
          if (env.META_CAPI_TOKEN && res && res.confirmationId && ctx && ctx.waitUntil) {
            ctx.waitUntil(sendMetaPurchase(env, req, b, customer, res).catch(() => {}));
          }
          return json({ ok: true, confirmationId: res.confirmationId, total: res.total, taxes: res.taxes, subTotal: res.subTotal,
            deposit: res.deposit, paid: res.paid, remainingBalance: res.remainingBalance, rooms: bookings.length });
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
// Written onto every reservation so staff (and a chargeback response) can show what the guest agreed to and when.
// FREE_CANCEL_DAYS must match the Cancellation Policy in Think and POLICY in book.js.
function termsRecord(items, req, env) {
  const days = Number(env.FREE_CANCEL_DAYS || 14);
  const lastFree = (s) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };
  const stays = items.map((it) => it.s + ' to ' + it.e + ': free cancellation until ' + lastFree(it.s) + ', non-refundable after').join('; ');
  return '--- Booking record (website) ---\n' +
    'Booked at nidonosara.com/book. Terms and cancellation policy accepted (checkbox) on ' + new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC' +
    ' from IP ' + (req.headers.get('CF-Connecting-IP') || 'unknown') + (req.cf && req.cf.country ? ' (' + req.cf.country + ')' : '') + '.\n' +
    'Policy shown before payment: full stay incl. 13% VAT charged at booking; cancel at least ' + days + ' days before arrival for a full refund; ' +
    'within ' + days + ' days, no-shows and early departures non-refundable.\nStays: ' + stays + '.';
}
// The browser sends the source as base64 JSON (see book.js sourceB64). Bad input = no source, never an error.
function decodeSource(v) {
  if (typeof v !== 'string' || v.length > 4000) return null;
  try { return JSON.parse(decodeURIComponent(escape(atob(v)))); } catch { return null; }
}
// "Marketing source" lines for the reservation, from the browser's first/latest touch (attribution.js).
// Everything is clipped and stripped to plain text: it comes from the browser, so trust none of it.
function sourceRecord(src) {
  if (!src || typeof src !== 'object') return '';
  const t = (v, n = 80) => String(v == null ? '' : v).replace(/[^\p{L}\p{N} .,:/@#%+=()&?~|'_-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const line = (x) => {
    if (!x || typeof x !== 'object' || !x.source) return '';
    const parts = [t(x.source) + ' / ' + (t(x.medium) || '(none)')];
    if (x.campaign) parts.push('campaign ' + t(x.campaign));
    if (x.term) parts.push('keyword ' + t(x.term));
    if (x.content) parts.push('ad ' + t(x.content));
    if (x.referrer && x.referrer !== x.source) parts.push('from ' + t(x.referrer));
    if (x.landing) parts.push('landed on ' + t(x.landing, 60));
    const click = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid'].find((k) => x[k]);
    if (click) parts.push(click + ' ' + t(x[click], 120));
    if (x.at) parts.push(t(x.at, 10));
    return parts.join(' · ');
  };
  const last = line(src.last), first = line(src.first);
  if (!last && !first) return '';
  let out = '--- Marketing source (website) ---\nLatest visit: ' + (last || first);
  if (last && first && first !== last) out += '\nFirst visit: ' + first;
  return out.slice(0, 700);
}
function safeParse(t) { try { return JSON.parse(t); } catch { return t; } }
function clampInt(v, d, lo, hi) { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; }

// ---------- Meta Conversions API (Purchase) ----------
const META_PIXEL_ID = '1185814813951469';
const META_API = 'https://graph.facebook.com/v26.0';
async function sha256(v) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function sendMetaPurchase(env, req, b, customer, res) {
  const norm = (v) => String(v || '').trim().toLowerCase();
  const m = (b && typeof b.meta === 'object' && b.meta) || {};
  // book.js sends the _fbp/_fbc cookies base64-encoded (their raw digits could trip hasCardNumber).
  const cookie = (v) => { let d; try { d = typeof v === 'string' && v.length < 400 ? atob(v) : ''; } catch { d = ''; } return /^fb\.\d\.\d+\.[\w.-]{1,200}$/.test(d) ? d : undefined; };
  const user_data = {
    em: [await sha256(norm(customer.email))],
    fn: [await sha256(norm(customer.firstName))],
    ln: [await sha256(norm(customer.lastName))],
    client_ip_address: req.headers.get('CF-Connecting-IP') || undefined,
    client_user_agent: (req.headers.get('User-Agent') || '').slice(0, 500) || undefined,
    fbp: cookie(m.fbp), fbc: cookie(m.fbc),
  };
  const phone = String(customer.phone || '').replace(/\D/g, '');
  if (phone.length >= 7) user_data.ph = [await sha256(phone)];
  // Country left out: the form holds full names ("United States of America"), Meta wants ISO codes.
  const event = {
    event_name: 'Purchase',
    event_time: Math.floor(Date.now() / 1000),
    event_id: String(res.confirmationId),          // lets Meta de-duplicate if a browser Purchase is ever added
    action_source: 'website',
    event_source_url: 'https://nidonosara.com/book',
    user_data,
    custom_data: { currency: 'USD', value: Number(res.total) || 0, order_id: String(res.confirmationId) },
  };
  const out = await postMeta(env, [event]);
  // Shows in Workers Logs (Settings > Observability). Meta's reply only: never the token or guest data.
  console.log(JSON.stringify({ meta_capi: 'Purchase', order: String(res.confirmationId), status: out.status, reply: out.reply }));
}
// Sends events to Meta and returns Meta's reply (status + body, cut short). Token is trimmed: a pasted
// newline or space would make Meta reject it.
async function postMeta(env, events) {
  const payload = { data: events };
  if (env.META_TEST_EVENT_CODE) payload.test_event_code = String(env.META_TEST_EVENT_CODE).trim();
  try {
    const r = await fetch(`${META_API}/${META_PIXEL_ID}/events?access_token=${encodeURIComponent(String(env.META_CAPI_TOKEN).trim())}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    return { status: r.status, reply: (await r.text()).slice(0, 600) };
  } catch (e) {
    return { status: 0, reply: String(e && e.message || e).slice(0, 300) };
  }
}
// GET /api/meta-check: sends ONE test Purchase to Meta's Test Events tab and shows Meta's reply.
// Works only while the text variable META_TEST_EVENT_CODE is set (copy it from Events Manager >
// Test events); without it the route answers 404. Test events never count in ads reporting.
async function metaCheck(env) {
  const ev = {
    event_name: 'Purchase', event_time: Math.floor(Date.now() / 1000), event_id: 'meta-check-' + Date.now(),
    action_source: 'website', event_source_url: 'https://nidonosara.com/book',
    user_data: { em: [await sha256('test@nidonosara.com')] },
    custom_data: { currency: 'USD', value: 1, order_id: 'meta-check' },
  };
  return postMeta(env, [ev]);
}
