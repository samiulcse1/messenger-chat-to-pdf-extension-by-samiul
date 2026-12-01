// সব setting-এর এক জায়গা: default, ধরন, সীমা আর পুরোনো version থেকে migrate।
// popup, viewer আর background (importScripts) — তিন জায়গাতেই একই নিয়ম, তাই কেউ ভুল মান পড়ে না।
// storage.local.settings = { _v, lang, theme, fetchPhotos, fetchVoice, guard, ... }
const FBX_SETTINGS_VERSION = 2;
const FBX_SETTINGS_SCHEMA = {
  lang: { type: 'enum', values: ['bn', 'en'], def: 'bn' },
  theme: { type: 'enum', values: ['midnight', 'emerald', 'graphite', 'royal'], def: 'midnight' },
  fetchPhotos: { type: 'bool', def: true },
  fetchVoice: { type: 'bool', def: false },
  guard: { type: 'bool', def: true },
};

function FBX_defaultSettings() {
  const o = { _v: FBX_SETTINGS_VERSION };
  for (const [k, s] of Object.entries(FBX_SETTINGS_SCHEMA)) o[k] = s.def;
  return o;
}

// একটা মান schema অনুযায়ী ঠিক আছে কিনা; না থাকলে undefined (তখন default)
function FBX_checkValue(spec, v) {
  switch (spec.type) {
    case 'bool': return typeof v === 'boolean' ? v : undefined;
    case 'enum': return spec.values.includes(v) ? v : undefined;
    case 'int': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
      return Math.min(spec.max, Math.max(spec.min, Math.round(v)));
    }
    case 'date': // 'YYYY-MM-DD' বা '' (খালি = নেই)
      return v === '' || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00'))) ? v : undefined;
    case 'map': return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
    default: return undefined;
  }
}

// raw (যা storage-এ আছে, হয়তো পুরোনো/ভাঙা) → { settings, changed, issues }
// issues = কোন key কেন বদলানো হলো (cross-check/debug-এর জন্য)
function FBX_normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? { ...raw } : {};
  const issues = [];
  // migrate v1 (v0.8 পর্যন্ত): fetchMedia → fetchPhotos (voice তখন আলাদা ছিল না → বন্ধ)
  if (typeof src.fetchMedia === 'boolean') {
    if (typeof src.fetchPhotos !== 'boolean') src.fetchPhotos = src.fetchMedia;
    delete src.fetchMedia;
    issues.push('migrated fetchMedia');
  }
  const out = { _v: FBX_SETTINGS_VERSION };
  for (const [k, spec] of Object.entries(FBX_SETTINGS_SCHEMA)) {
    const v = FBX_checkValue(spec, src[k]);
    if (v === undefined) {
      if (k in src) issues.push(`${k}: invalid → default`);
      out[k] = spec.def;
    } else {
      if (v !== src[k]) issues.push(`${k}: clamped`);
      out[k] = v;
    }
  }
  const unknown = Object.keys(src).filter((k) => k !== '_v' && !(k in FBX_SETTINGS_SCHEMA));
  if (unknown.length) issues.push('dropped: ' + unknown.join(','));
  const changed = src._v !== FBX_SETTINGS_VERSION || issues.length > 0;
  return { settings: out, changed, issues };
}

async function FBX_getSettings() {
  const raw = (await chrome.storage.local.get('settings')).settings;
  const { settings, changed } = FBX_normalizeSettings(raw);
  if (changed) await chrome.storage.local.set({ settings });
  return settings;
}

// লেখা ক্রমে (একসঙ্গে দুটো switch বদলালে একটার মান যেন হারিয়ে না যায়: read-modify-write race)
let FBX_settingsQueue = Promise.resolve();
function FBX_patchSettings(patch) {
  const job = FBX_settingsQueue.then(async () => {
    const cur = await FBX_getSettings();
    const { settings } = FBX_normalizeSettings({ ...cur, ...patch });
    await chrome.storage.local.set({ settings });
    return settings;
  });
  FBX_settingsQueue = job.catch(() => {});
  return job;
}
