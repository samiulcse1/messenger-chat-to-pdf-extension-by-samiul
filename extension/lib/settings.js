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
  speed: { type: 'enum', values: ['safe', 'balanced', 'fast'], def: 'balanced' },
  viewImages: { type: 'bool', def: true },    // viewer: ছবি দেখাও (PDF-এও)
  viewAttach: { type: 'bool', def: true },    // viewer: voice/video/chat.json PDF-এর ভেতরে
  viewCompress: { type: 'bool', def: false }, // viewer: বড় ছবি 1600px JPEG
  untilByChat: { type: 'map', of: 'date', def: {} }, // { thread: 'YYYY-MM-DD' } — এই তারিখের আগের message তোলা হবে না
};

// গতির profile → engine-এর আসল মান। ভিত্তি (probe-এ মাপা): FB প্রতি batch-এ ~১৫টা message দেয়,
// উত্তর আসে 250–900ms-এ। batch-এর মাঝের বিরতি (delay) কম হলে দ্রুত, কিন্তু FB "going too fast" দেখাতে পারে।
//  safe     = মানুষের মতো ধীর (দীর্ঘ run, block-এর ঝুঁকি সবচেয়ে কম)
//  balanced = এখনকার default (v0.9 পর্যন্ত এটাই ছিল)
//  fast     = FB-এর উত্তরের সময়ের কাছাকাছি; ছোট chat বা দ্রুত দরকার হলে
// timeoutMs = একটা batch-এর জন্য প্রথম অপেক্ষা (miss হলে দ্বিগুণ হয়, সর্বোচ্চ 60s); maxMisses = কতবার খালি এলে "stalled"
const FBX_PACE = {
  safe: { minDelay: 600, maxDelay: 1200, timeoutMs: 15000, maxMisses: 5 },
  balanced: { minDelay: 200, maxDelay: 500, timeoutMs: 10000, maxMisses: 4 },
  fast: { minDelay: 60, maxDelay: 180, timeoutMs: 8000, maxMisses: 4 },
};
// 'YYYY-MM-DD' → সেই দিনের স্থানীয় 00:00 (ms); খালি/ভুল → null
function FBX_dateToMs(d) { if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return null; const ms = Date.parse(d + 'T00:00:00'); return Number.isNaN(ms) ? null : ms; }
function FBX_paceOf(speed) { return { ...(FBX_PACE[speed] || FBX_PACE.balanced), speed: FBX_PACE[speed] ? speed : 'balanced' }; }

function FBX_defaultSettings() {
  const o = { _v: FBX_SETTINGS_VERSION };
  for (const [k, s] of Object.entries(FBX_SETTINGS_SCHEMA)) o[k] = s.type === 'map' ? {} : s.def;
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
    case 'map': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
      const o = {};
      for (const [k, x] of Object.entries(v)) { // প্রতিটা মানও যাচাই; খালি/ভুল মান বাদ
        const y = FBX_checkValue({ type: spec.of }, x);
        if (y !== undefined && y !== '' && /^[\w.-]{1,80}$/.test(k)) o[k] = y;
      }
      return o;
    }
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
      out[k] = spec.type === 'map' ? {} : spec.def;
    } else {
      if (spec.type === 'map' ? JSON.stringify(v) !== JSON.stringify(src[k]) : v !== src[k]) issues.push(`${k}: clamped`);
      out[k] = v;
    }
  }
  const unknown = Object.keys(src).filter((k) => k !== '_v' && !(k in FBX_SETTINGS_SCHEMA));
  if (unknown.length) issues.push('dropped: ' + unknown.join(','));
  const changed = src._v !== FBX_SETTINGS_VERSION || issues.length > 0;
  return { settings: out, changed, issues };
}

let FBX_settingsIssues = []; // শেষবার পড়ার সময় কী কী ঠিক করতে হয়েছিল (⚙ panel-এ দেখানো)
// run-এর setting (ভাষা/থিম বাদে) — "default-এ ফেরান" শুধু এগুলো বদলায়
const FBX_RUN_KEYS = ['fetchPhotos', 'fetchVoice', 'guard', 'speed'];
async function FBX_getSettings() {
  const raw = (await chrome.storage.local.get('settings')).settings;
  const { settings, changed, issues } = FBX_normalizeSettings(raw);
  if (issues.length) FBX_settingsIssues = issues;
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
