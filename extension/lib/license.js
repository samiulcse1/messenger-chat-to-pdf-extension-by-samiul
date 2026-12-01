// ChatKeep Premium: offline license যাচাই (কোনো server নেই, network নেই)।
// Plan (মেয়াদ): payload.x = শেষ দিন (YYYY-MM-DD); 1m $5, 3m $10, 1y $20 — বানায় license/make-license.js।
// Key = "CK1-" + base64url(JSON payload) + "." + base64url(ECDSA P-256 / SHA-256 signature, raw r||s)।
// শুধু বিক্রেতার কাছে থাকা private key দিয়েই সঠিক key বানানো যায়; এখানে আছে শুধু public key।
// Premium চালু/বন্ধ: false = পুরো extension free (কোনো সীমা নেই, Premium-এর কোনো UI নেই)।
// Trader account verify হলে true করুন (ব্যবহারকারীর সিদ্ধান্ত 2026-12-02: আপাতত free)।
const FBX_PREMIUM_ENABLED = false;
const FBX_FREE_LIMIT = 100; // free-তে viewer/PDF/chat.json-এ সবচেয়ে নতুন এতগুলো message
// Premium নেওয়া: email-এ যোগাযোগ → বিক্রেতা token পাঠান → এখানে paste করলে মেয়াদ অনুযায়ী চালু
const FBX_SUPPORT_EMAIL = 'samiulcse1@gmail.com'; // UI-তে লেখা থাকে (mail app না থাকলেও copy করা যায়)
const FBX_BUY_URL = 'mailto:' + FBX_SUPPORT_EMAIL + '?subject=' + encodeURIComponent('ChatKeep Premium') +
  '&body=' + encodeURIComponent('Hi, I want ChatKeep Premium.\nPlan (1 month $5 / 3 months $10 / 1 year $20): \n');
const FBX_LICENSE_PUB = { kty: 'EC', crv: 'P-256', x: 'fA5tSx9VBxwdTYGXmNKuvkxY0ygHJEhLpIhQLK6mJ34', y: 'nMzQtLnLt5a_ymyGLpduEO0mOK_0Cb17LtRms4L-8HU' };

function FBX_b64u(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
let FBX_pubKey = null;
// key ঠিক হলে payload ({n, d, id}), না হলে null
async function FBX_checkLicense(key) {
  const m = /^CK1-([A-Za-z0-9_-]{8,400})\.([A-Za-z0-9_-]{80,90})$/.exec(String(key || '').replace(/\s+/g, ''));
  if (!m) return null;
  try {
    FBX_pubKey = FBX_pubKey || await crypto.subtle.importKey('jwk', FBX_LICENSE_PUB, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, FBX_pubKey, FBX_b64u(m[2]), new TextEncoder().encode(m[1]));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(FBX_b64u(m[1])));
    return p && typeof p === 'object' ? p : null;
  } catch { return null; }
}
// মেয়াদ পেরিয়েছে কিনা (x = শেষ দিন, সেদিন পর্যন্ত চলে; x না থাকলে আজীবন)
function FBX_licExpired(p) {
  if (!p || !p.x) return false;
  const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return today > String(p.x);
}
// Premium এখন চালু কিনা
const FBX_licActive = (lic) => !!(lic && !lic.expired);
// জমা license (আবার যাচাই করে; কেউ storage-এ হাতে বসালেও ভুল key চলবে না) → { key, n, p, x, expired } বা null
async function FBX_getLicense() {
  const { license } = await chrome.storage.local.get('license');
  if (!license) return null;
  const p = await FBX_checkLicense(license);
  return p ? { key: license, ...p, expired: FBX_licExpired(p) } : null;
}
// নতুন key: ঠিক আর মেয়াদ আছে → জমা; ফল { ok, expired, x } (ভুল key → null)
async function FBX_setLicense(key) {
  const clean = String(key || '').replace(/\s+/g, '');
  const p = await FBX_checkLicense(clean);
  if (!p) return null;
  const expired = FBX_licExpired(p);
  if (!expired) await chrome.storage.local.set({ license: clean });
  return { ...p, ok: !expired, expired };
}
async function FBX_clearLicense() { await chrome.storage.local.remove('license'); }
