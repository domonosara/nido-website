// Remember where a guest came from (UTM tags, ad click IDs, referring site), so the booking can carry it
// into the Think reservation (checkout Worker → "Marketing source" lines staff see in Think).
// Keeps the first and the latest touch on this device for 90 days. No cookies, nothing sent anywhere
// until the guest books. Loaded on every page before main.js / book.js.
(() => {
  const KEY = 'nido-src', DAYS = 90, MAX = 150;
  const clip = (v) => String(v || '').trim().slice(0, MAX);
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch {}
  if (saved && Date.now() - Date.parse(saved.firstAt || 0) > DAYS * 864e5) saved = null;
  const p = new URLSearchParams(location.search);
  const t = {};
  [['utm_source', 'source'], ['utm_medium', 'medium'], ['utm_campaign', 'campaign'], ['utm_term', 'term'], ['utm_content', 'content'],
   ['gclid', 'gclid'], ['gbraid', 'gbraid'], ['wbraid', 'wbraid'], ['fbclid', 'fbclid'], ['msclkid', 'msclkid']]
    .forEach(([q, k]) => { if (p.get(q)) t[k] = clip(p.get(q)); });
  let ref = '';
  try { const r = document.referrer && new URL(document.referrer); if (r && r.hostname !== location.hostname) ref = r.hostname.replace(/^www\./, ''); } catch {}
  // No tags: name the referring site, as GA4 would (search engines = organic, anything else = referral).
  if (!t.source && ref) { t.source = ref; t.medium = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|search\.brave)\./.test('.' + ref + '.') ? 'organic' : 'referral'; }
  if (!t.source && (t.gclid || t.gbraid || t.wbraid)) { t.source = 'google'; t.medium = 'cpc'; }
  if (!t.source && t.fbclid) { t.source = 'facebook'; t.medium = 'paid-or-social'; }
  if (ref) t.referrer = ref;
  const now = new Date().toISOString();
  if (t.source) {
    t.landing = clip(location.pathname + location.hash);
    t.at = now;
    saved = { first: (saved && saved.first) || t, firstAt: (saved && saved.firstAt) || now, last: t };
  } else if (!saved) {
    saved = { first: { source: '(direct)', landing: clip(location.pathname), at: now }, firstAt: now, last: null };
  }
  try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch {}
  window.nidoSource = () => saved;
})();
