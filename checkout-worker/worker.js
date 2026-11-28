// Nido checkout-test Worker: holds the ThinkReservations API key server-side.
// NOT an open proxy: only the fixed routes below are forwarded.
// Card data never passes through here; the browser sends the card directly to
// nonce.thinkreservations.com and only the single-use nonce id comes through.
//
// Settings → Variables and Secrets:
//   THINK_API_KEY (secret)  Restricted API key for Nido (rk_live_…)
//   TEST_TOKEN    (secret)  any long random string; required to create/read reservations
//   HOTEL_ID      (text)    774890727698

const API = 'https://api.thinkreservations.com';
const SPEC = 'https://developers.thinkreservations.com/external.openapi.json';
const ALLOWED_ORIGINS = ['https://nidonosara.com', 'https://www.nidonosara.com'];

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const okOrigin = ALLOWED_ORIGINS.includes(origin) || /^https:\/\/[a-z0-9-]+\.nidonosara\.pages\.dev$/.test(origin);
    const cors = {
      'Access-Control-Allow-Origin': okOrigin ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Test-Token',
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
    const testGate = () => env.TEST_TOKEN && req.headers.get('X-Test-Token') === env.TEST_TOKEN;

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

      // Hotel info (policies, currency)
      if (req.method === 'GET' && url.pathname === '/api/hotel') {
        return relay(await think(`/v1/hotels/${hotel}`));
      }

      // Request schema for creating a reservation, pulled from Think's OpenAPI spec
      if (req.method === 'GET' && url.pathname === '/api/schema') {
        const r = await fetch(SPEC);
        if (!r.ok) return json({ error: `spec fetch ${r.status}` }, 502);
        const spec = await r.json();
        const out = {};
        for (const [path, ops] of Object.entries(spec.paths || {})) {
          if (/reservations$/.test(path) && ops.post) out[`POST ${path}`] = resolve(ops.post, spec, 0);
        }
        return json(out);
      }

      // Create reservation (test-gated)
      if (req.method === 'POST' && url.pathname === '/api/reservations') {
        if (!testGate()) return json({ error: 'bad or missing X-Test-Token' }, 403);
        const body = await req.text();
        if (body.length > 20000) return json({ error: 'body too large' }, 413);
        if (hasCardNumber(body)) return json({ error: 'refusing: body looks like it contains a card number; send only the nonce id' }, 400);
        return relay(await think(`/v1/hotels/${hotel}/reservations`, { method: 'POST', body }));
      }

      // Read a reservation back to verify deposit / channel / status (test-gated)
      const m = url.pathname.match(/^\/api\/reservations\/([A-Za-z0-9_-]{1,64})$/);
      if (req.method === 'GET' && m) {
        if (!testGate()) return json({ error: 'bad or missing X-Test-Token' }, 403);
        return relay(await think(`/v1/hotels/${hotel}/reservations/${m[1]}`));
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
function resolve(node, spec, depth) {
  if (depth > 12 || node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((n) => resolve(n, spec, depth + 1));
  if (node.$ref && node.$ref.startsWith('#/')) {
    const target = node.$ref.slice(2).split('/').reduce((o, k) => (o || {})[k], spec);
    return { $refName: node.$ref.split('/').pop(), ...resolve(target, spec, depth + 1) };
  }
  const o = {};
  for (const [k, v] of Object.entries(node)) o[k] = resolve(v, spec, depth + 1);
  return o;
}
