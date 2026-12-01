const $ = (id) => document.getElementById(id);
let tab = null;
let thread = null;
let warnKey = null; // শেষ সতর্কবার্তা (ভাষা বদলালে আবার দেখানোর জন্য)
let warnVars = null;
let busy = null; // 'start' | 'stop' — status বদলানো পর্যন্ত বোতামে spinner
let resumeTouched = false; // user নিজে switch বদলালে আর auto নয
const RUN_OPTS = ['fetchPhotos', 'fetchVoice', 'guard']; // run শুরুর সময় engine-এ যায়
let saved = null; // storage-এর settings (run শেষে switch-এ ফেরত)
let off = null, offAt = 0, offKey = ''; // সংগ্রহ বন্ধ থাকায় বাদ পড়া media (DB থেকে, ৩০s cache)

function threadFromUrl(u) {
  try {
    const m = /^(?:\/messages)?\/(?:e2ee\/)?t\/([^/?#]+)/.exec(new URL(u).pathname);
    return m ? m[1] : null;
  } catch { return null; }
}
const fmt = (iso) => (iso ? new Date(iso).toLocaleString(FBX_LANG === 'en' ? 'en-GB' : 'bn-BD', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
function dur(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

// অগ্রগতি অনুমান (খাঁটি function, test করা যায়)।
// তারিখ সীমা থাকলে: শেষ লক্ষ্য জানা → সময়ের হিসাবে % = (newest − oldest) / (newest − until)।
//   ETA = এ পর্যন্ত লাগা সময় × (বাকি সময়-ব্যাপ্তি / পার হওয়া ব্যাপ্তি) — অর্থাৎ ধরে নেওয়া হয় পুরোনো দিকেও
//   একই হারে message আছে (মোটামুটি; ঘন আলাপের সময় একটু বেশি লাগতে পারে)। শুরুর ৩ মিনিট বা ২% এর কম হলে ETA নয় (অনিশ্চিত)।
// সীমা না থাকলে: মোট জানা নেই → শুধু হার (message/মিনিট, engine-এর EWMA)।
function estimate(s, untilMs, now) {
  if (!s || s.status !== 'running' || s.resuming) return null;
  const o = Date.parse(s.oldest), n = Date.parse(s.newest);
  const rate = s.pace && s.pace.rate ? s.pace.rate : null;
  const elapsed = s.startedAt ? now - s.startedAt : 0;
  if (untilMs && o && n && n > untilMs) {
    const pct = Math.max(0, Math.min(1, (n - o) / (n - untilMs)));
    let etaMs = null;
    if (pct >= 0.02 && pct < 1 && elapsed > 180000) etaMs = elapsed * (1 - pct) / pct;
    return { pct, etaMs, rate };
  }
  return rate ? { pct: null, etaMs: null, rate } : null;
}
function humanDur(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return t('eta_lt1');
  return m < 60 ? t('eta_min', { m }) : t('eta_hr', { h: Math.floor(m / 60), m: m % 60 });
}

// যে বার্তায় page reload করলে সমাধান হয়, সেখানে পাশেই "Reload this page"
const NEEDS_RELOAD = new Set(['w_injected', 'w_cantRun', 'w_startFail']);
function warn(key, vars) {
  warnKey = key; warnVars = vars || null;
  $('warn').hidden = !key;
  $('warnText').textContent = key ? t(key, vars) : '';
  $('reload').hidden = !NEEDS_RELOAD.has(key);
}

// content script না থাকলে (tab আগে খোলা, বা Chrome inject করেনি) popup নিজেই বসায়।
async function inject() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/engine.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/bridge.js'] });
}
async function send(cmd, args) {
  const msg = { to: 'engine', cmd, args };
  try {
    await chrome.tabs.sendMessage(tab.id, msg);
    return true;
  } catch {
    try {
      await inject();
      await chrome.tabs.sendMessage(tab.id, msg);
      warn('w_injected');
      return true;
    } catch (e2) {
      warn('w_cantRun', { err: (e2 && e2.message) || e2 });
      return false;
    }
  }
}

let rendering = false, renderAgain = false;
async function render() {
  if (rendering) { renderAgain = true; return; }
  rendering = true;
  try { await renderNow(); } catch (e) { console.error('[FBX] render', e); }
  finally { rendering = false; if (renderAgain) { renderAgain = false; setTimeout(render, 50); } }
}
async function renderNow() {
  const key = 'status:' + tab.id;
  const s = (await chrome.storage.session.get(key))[key];
  const mine = s && s.thread === thread;
  const stored = thread ? await FBX_DB.count(thread) : 0;
  const running = mine && s.status === 'running';
  const st = mine ? s.status : 'idle';
  $('status').textContent = t('st_' + st) || st;
  $('status').className = 'pill ' + st;
  $('stored').textContent = stored.toLocaleString();
  $('batches').textContent = mine ? s.batches : 0;
  $('oldest').textContent = fmt(mine && s.oldest);
  $('newest').textContent = fmt(mine && s.newest);
  const untilD = saved && saved.untilByChat && saved.untilByChat[thread];
  const est = mine ? estimate(s, untilD ? Date.parse(untilD + 'T00:00:00') : null, Date.now()) : null;
  $('eta').hidden = !est;
  if (est) {
    const parts = [];
    if (est.pct != null) parts.push(Math.floor(est.pct * 100) + '%');
    if (est.etaMs != null) parts.push(t('eta_left', { d: humanDur(est.etaMs) }));
    if (est.rate) parts.push(t('eta_rate', { n: est.rate.toLocaleString() }));
    $('eta').textContent = parts.join(' · ');
    $('bar').hidden = est.pct == null;
    if (est.pct != null) $('bar').firstElementChild.style.width = (est.pct * 100).toFixed(1) + '%';
  } else $('bar').hidden = true;
  $('elapsed').textContent = mine && s.startedAt ? dur((running ? Date.now() : s.at) - s.startedAt) : '–';
  $('note').textContent = mine ? FBX_note(s.note) : '';
  $('note').title = $('note').textContent; // এক লাইনে কাটা, পুরোটা tooltip-এ
  $('missing').textContent = mine ? (s.missingMedia || 0) : 0;
  $('heap').textContent = s && s.heapMB ? s.heapMB + ' MB' : '–';
  $('resumed').textContent = mine ? (s.resumed || 0) + (s.resuming ? ' (' + t('returning') + ')' : '') : 0;
  if (thread && $('logBox').open) {
    const logs = (await FBX_DB.getLogs(thread)).slice(-8).reverse();
    $('log').innerHTML = logs.map((l) => `<li>${new Date(l.at).toLocaleTimeString()} · ${t('lg_' + l.kind) === 'lg_' + l.kind ? l.kind : t('lg_' + l.kind)}${l.kind === 'end' && l.detail ? ' (' + FBX_note(String(l.detail)).slice(0, 70).replace(/</g, '&lt;') + ')' : ''}</li>`).join('') || `<li>${t('log_empty')}</li>`;
  }
  // spinner: start → running হলে, stop → running শেষ হলে সরে যায়
  if (busy === 'start' && (running || (mine && ['error', 'done', 'stalled'].includes(st)))) setBusy(null);
  if (busy === 'stop' && !running) setBusy(null);
  $('start').disabled = !thread || running || !!busy;
  $('stop').disabled = !running || !!busy;
  // auto: আগের run থামানো/অসম্পূর্ণ আর data আছে → যেখানে থেমেছিল সেখান থেকে; নতুন → সবচেয়ে নতুন থেকে
  if (!resumeTouched && !running && !busy) $('resume').checked = !!(mine && stored > 0 && ['stopped', 'stalled', 'error'].includes(st));
  // cross-check: resume চালু হলে কোথা থেকে চলবে তা দেখানো (DB-র সবচেয়ে পুরোনো message)
  // চলার সময় switch বদলালে কাজ হয় না (engine শুরুতেই নেয়) → lock, আর এই run আসলে যা দিয়ে চলছে তাই দেখাও
  const runRec = running ? ((await chrome.storage.session.get('runs')).runs || {})[tab.id] || null : null;
  const runArgs = runRec ? runRec.args : null;
  // guard আসলে চালু হয়েছে কিনা (debugger attach-এর ফল)
  const gs = $('guardState');
  if (runRec && runArgs && runArgs.guard) {
    const ok = !!runRec.debugger;
    gs.hidden = false; gs.className = 'gst ' + (ok ? 'ok' : 'bad');
    gs.textContent = ok ? t('g_on') : (runRec.guardErr === 'canceled_by_user' ? t('g_canceled') : t('g_fail'));
    gs.title = runRec.guardErr || '';
  } else gs.hidden = true;
  for (const id of RUN_OPTS) {
    $(id).disabled = running || !!busy;
    if (runArgs && typeof runArgs[id] === 'boolean') $(id).checked = runArgs[id];
    else if (!running && saved) $(id).checked = saved[id];
  }
  $('optLock').hidden = !running;
  document.querySelector('.stats').classList.toggle('run', running);
  document.querySelector('.side').classList.toggle('locked', running); // চলার সময় ব্যাখ্যা হালকা (লুকানো নয়: উচ্চতা স্থির থাকে)
  const sp = (runArgs && runArgs.pace && runArgs.pace.speed) || (saved && saved.speed) || 'balanced';
  for (const b of document.querySelectorAll('[data-speed]')) { b.classList.toggle('on', b.dataset.speed === sp); b.disabled = running || !!busy; }
  // তারিখ সীমা (এই chat-এর জন্য আলাদা মনে থাকে)
  const until = (saved && saved.untilByChat && saved.untilByChat[thread]) || '';
  if (document.activeElement !== $('until')) $('until').value = until;
  $('until').disabled = running || !!busy || !thread;
  $('untilClear').disabled = running || !!busy || !until;
  $('untilSub').textContent = until ? t('o_until_on', { date: new Date(until + 'T00:00:00').toLocaleDateString(FBX_LANG === 'en' ? 'en-GB' : 'bn-BD', { dateStyle: 'medium' }) }) : t('o_until_all');
  // পরামর্শ (run-এর বাইরে; log-সংখ্যা বা status বদলালে আবার হিসাব)
  if (thread && !running) {
    const logs = await FBX_DB.getLogs(thread).catch(() => []);
    const rk = `${logs.length}|${sp}`;
    if (rk !== recKey) { recKey = rk; rec = recommendSpeed(logs, sp); }
  } else rec = null;
  $('recUse').hidden = !rec;
  const pi = running && s.pace;
  $('speedSub').textContent = pi && pi.m > 1.05 ? t('sp_live_slow', { m: pi.m.toFixed(1) }) : pi && pi.latMs ? t('sp_live', { ms: pi.latMs }) : rec ? t(rec.why, { s: t('sp_' + rec.speed), n: rec.n }) : t('sp_' + sp + '_sub');
  $('speedSub').classList.toggle('rec', !!rec);
  const canResume = stored > 0;
  $('resume').disabled = running || !!busy || !canResume;
  if (!canResume && $('resume').checked) $('resume').checked = false;
  if ($('resume').checked && thread) {
    const ots = await FBX_DB.oldestTs(thread).catch(() => null);
    $('resumeSub').textContent = ots ? t('o_resume_from', { date: fmt(ots) }) : t('o_resume_sub');
  } else $('resumeSub').textContent = t(canResume ? 'o_resume_sub' : 'o_resume_none');
  // বাদ পড়া voice/ছবি: গোনা (run-এর বাইরে; stored বা status বদলালে বা ৩০s পরপর আবার)
  const offK = `${stored}|${st}`;
  if (thread && !running && stored > 0 && (offK !== offKey || Date.now() - offAt > 30000)) {
    offKey = offK; offAt = Date.now();
    off = await FBX_DB.offStats(thread).catch(() => null);
  }
  if (!thread || stored === 0) off = null;
  setOffHint('fetchVoice', off && off.voice, 'o_off_voice');
  setOffHint('fetchPhotos', off && off.photo, 'o_off_photo');
  // cross-check: চালু করা হয়েছে, কিন্তু resume চালু → বাদ পড়া অংশ (নতুন দিক) দ্রুত পার হবে, media আসবে না
  const offNow = off && ((off.voice && $('fetchVoice').checked) || (off.photo && $('fetchPhotos').checked));
  // (আলাদা box নয় — resume-এর নিচের লেখাতেই, যাতে popup লম্বা না হয়)
  const offClash = offNow && $('resume').checked && !running;
  if (offClash) $('resumeSub').textContent = t('o_off_resume');
  $('resumeSub').classList.toggle('off-hint', !!offClash);
  // Start-এর আগে এক লাইনে: এই run আসলে কী করবে (সব setting মিলিয়ে)
  $('plan').hidden = running || !thread;
  if (!running && thread) {
    const until2 = (saved && saved.untilByChat && saved.untilByChat[thread]) || '';
    const yes = (b) => (b ? '✓' : '✗');
    $('plan').textContent = [
      $('resume').checked ? t('pl_resume') : t('pl_new'),
      `${t('c_photos')} ${yes($('fetchPhotos').checked)}`, `${t('c_voice')} ${yes($('fetchVoice').checked)}`,
      t('sp_' + ((saved && saved.speed) || 'balanced')),
      until2 ? t('pl_until', { date: until2 }) : t('pl_all'),
      `${t('pl_guard')} ${yes($('guard').checked)}`,
    ].join(' · ');
  }
  // লম্বা লেখা ২ লাইনে কাটা থাকে (CSS) — পুরোটা tooltip-এ
  document.querySelectorAll('.opt em, .plan em').forEach((e) => { e.title = e.textContent; });
  $('openViewer').disabled = !thread || stored === 0;
  $('clear').disabled = !thread || running || stored === 0;
  if (thread) {
    const ms = await FBX_DB.mediaStats(thread);
    const pend = mine && s.mediaPending ? ` · ${t('left')} ${s.mediaPending}` : '';
    $('media').textContent = `${ms.saved} / ${ms.failed} (${(ms.bytes / 1048576).toFixed(1)} MB)${pend}`;
  }
}

// ---- আগের run-এর log থেকে গতির পরামর্শ (খাঁটি function)
// log 'start' দিয়ে run-গুলো ভাগ; শেষ ৩টা run দেখা হয়।
//  R1 কোনো run-এ FB block (end-এর কারণে 'FB বাধা') → নিরাপদ (সবচেয়ে কড়া)
//  R2 শেষ run-এ আটকে reload (stall-reload) বা ≥৩ বার সাড়া নেই (stall) → এক ধাপ ধীর
//  R3 শেষ run নিরাপদ গতিতে done, stall ০ → স্বাভাবিক-এ যাওয়া যায় (এক ধাপ দ্রুত)
// পরামর্শ এখনকার গতির সমান হলে null।
const SPEEDS = ['safe', 'balanced', 'fast'];
function recommendSpeed(logs, current) {
  const runs = [];
  for (const l of logs || []) {
    if (l.kind === 'start') runs.push({ speed: (l.detail && l.detail.args && l.detail.args.pace && l.detail.args.pace.speed) || null, ev: [] });
    else if (runs.length) runs[runs.length - 1].ev.push(l);
  }
  const recent = runs.slice(-3);
  if (!recent.length) return null;
  const isBlock = (e) => e.kind === 'end' && /FB বাধা/.test(String(e.detail || ''));
  let rec = null;
  if (recent.some((r) => r.ev.some(isBlock))) rec = { speed: 'safe', why: 'rc_block' };
  else {
    const last = recent[recent.length - 1];
    const stalls = last.ev.filter((e) => e.kind === 'stall').length;
    const stallReloads = last.ev.filter((e) => e.kind === 'stall-reload').length;
    const done = last.ev.some((e) => e.kind === 'end' && /^done/.test(String(e.detail || '')));
    const sp = last.speed || current;
    if (stallReloads || stalls >= 3) rec = { speed: SPEEDS[Math.max(0, SPEEDS.indexOf(sp) - 1)], why: 'rc_stall', n: stalls + stallReloads };
    else if (done && sp === 'safe' && stalls === 0) rec = { speed: 'balanced', why: 'rc_clean' };
  }
  return rec && rec.speed !== current ? rec : null;
}
let rec = null, recKey = '';

// ---- Start-এর আগে cross-check (preflight)
// block = শুরু করলে কিছুই হবে না বা ক্ষতি → শুরু নয়; warns = ঝুঁকি → একবার দেখিয়ে, আবার Start চাপলে তবু শুরু।
//  P1 তারিখ সীমা + resume: DB-র সবচেয়ে পুরোনো message আগেই সীমার আগে → কাজ শেষ (block)
//  P2 আগের run FB block-এ থেমেছে আর গতি নিরাপদ নয় → নিরাপদ বাছার পরামর্শ
//  P3 voice চালু + দ্রুত: voice ধরতে play-এর সময় লাগে, দ্রুত গতিতে বেশি ফসকায় → স্বাভাবিক
//  P4 disk-এ খালি জায়গা: ছবি/voice চালু থাকলে < 1 GB হলে সতর্ক (IndexedDB ভরে গেলে লেখা ব্যর্থ হয়)
async function preflight(args, ctx) {
  const warns = [];
  if (args.until && args.resume && ctx.oldestMs && ctx.oldestMs < Date.parse(args.until + 'T00:00:00')) return { block: 'pf_untilDone' };
  if (ctx.lastNote && /FB বাধা দিয়েছে/.test(ctx.lastNote) && args.speed !== 'safe') warns.push('pf_blocked');
  if (args.fetchVoice && args.speed === 'fast') warns.push('pf_voiceFast');
  if ((args.fetchPhotos || args.fetchVoice) && ctx.freeBytes != null && ctx.freeBytes < 1024 ** 3) warns.push('pf_disk');
  return { warns };
}
let pfConfirm = 0; // সতর্কবার্তা দেখানোর সময়; ১৫s-এর মধ্যে আবার Start = তবু শুরু

function setOffHint(id, n, key) {
  const em = $(id).parentElement.querySelector('em');
  if (n) { em.textContent = t(key, { n: n.toLocaleString() }); em.classList.add('off-hint'); }
  else if (em.classList.contains('off-hint')) { em.classList.remove('off-hint'); em.textContent = t(em.dataset.i18n); }
}

function setBusy(kind) {
  busy = kind;
  for (const [id, key] of [['start', 'b_starting'], ['stop', 'b_stopping']]) {
    const b = $(id);
    const on = kind === id;
    b.classList.toggle('busy', on);
    if (on) b.dataset.busy = t(key);
  }
  if (kind) setTimeout(() => { if (busy === kind) setBusy(null); }, 15000); // নিরাপত্তা: আটকে থাকবে না
}

// ------------------------------------------------------------ init
(async () => {
  await FBX_loadLang();
  const theme = await FBX_loadTheme();
  FBX_applyI18n();
  // ⚙ panel: settings যাচাইয়ের ফল + run setting default-এ ফেরানো (ভাষা/থিম/তারিখ সীমা থাকে)
  const showCheck = () => {
    const iss = FBX_settingsIssues;
    $('setCheck').textContent = iss.length ? t('set_fixed', { n: iss.length }) : t('set_ok');
    $('setCheck').title = iss.join('\n');
    $('setCheck').classList.toggle('fixed', iss.length > 0);
  };
  await FBX_getSettings(); showCheck();
  $('resetRun').onclick = async () => {
    const d = FBX_defaultSettings(), patch = {};
    for (const k of FBX_RUN_KEYS) patch[k] = d[k];
    saved = await FBX_patchSettings(patch);
    for (const id of RUN_OPTS) $(id).checked = saved[id];
    FBX_settingsIssues = []; showCheck();
    $('setCheck').textContent = t('set_done');
    render();
  };
  // ⚙ settings panel (থিম)
  const markTheme = (th) => document.querySelectorAll('[data-theme-pick]').forEach((b) => b.classList.toggle('on', b.dataset.themePick === th));
  markTheme(theme);
  $('gear').onclick = (e) => { e.stopPropagation(); $('panel').hidden = !$('panel').hidden; $('gear').classList.toggle('on', !$('panel').hidden); };
  document.addEventListener('click', (e) => { if (!$('panel').hidden && !$('panel').contains(e.target)) { $('panel').hidden = true; $('gear').classList.remove('on'); } });
  document.querySelectorAll('[data-theme-pick]').forEach((b) => { b.onclick = async () => { await FBX_setTheme(b.dataset.themePick); markTheme(b.dataset.themePick); }; });
  for (const b of document.querySelectorAll('.lang button')) {
    b.onclick = async () => { await FBX_setLang(b.dataset.lang); FBX_applyI18n(); if (warnKey) warn(warnKey, warnVars); render(); };
  }

  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  thread = tab && tab.url ? threadFromUrl(tab.url) : null;
  if (!tab || !/^https:\/\/www\.(facebook|messenger)\.com\//.test(tab.url || '')) warn('w_notFb');
  else if (!thread) warn('w_noChat');
  else send('status');

  // settings মনে রাখা (lib/settings.js: ধরন যাচাই, migrate, ক্রমে লেখা)
  saved = await FBX_getSettings();
  for (const id of RUN_OPTS) {
    $(id).checked = saved[id];
    $(id).onchange = async () => { saved = await FBX_patchSettings({ [id]: $(id).checked }); };
  }
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  $('until').max = today();
  const setUntil = async (v) => {
    const map = { ...(saved.untilByChat || {}) };
    if (v && v > today()) { v = ''; warn('o_until_bad'); } // cross-check: ভবিষ্যতের তারিখ = কিছুই তোলা যেত না
    else if (warnKey === 'o_until_bad') warn(null);
    if (v) map[thread] = v; else delete map[thread];
    saved = await FBX_patchSettings({ untilByChat: map });
    render();
  };
  $('until').onchange = () => setUntil($('until').value);
  $('untilClear').onclick = () => setUntil('');
  $('recUse').onclick = async () => { if (!rec) return; saved = await FBX_patchSettings({ speed: rec.speed }); recKey = ''; render(); };
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.onclick = async () => { if (b.disabled) return; saved = await FBX_patchSettings({ speed: b.dataset.speed }); render(); };
  }
  // Start/Stop background-এর মাধ্যমে (reload হলে resume, guard, log সব সেখানে)
  $('resume').onchange = () => { resumeTouched = true; };
  $('start').onclick = async () => {
    setBusy('start');
    const args = { resume: $('resume').checked, speed: saved.speed, until: (saved.untilByChat || {})[thread] || '', fetchPhotos: $('fetchPhotos').checked, fetchVoice: $('fetchVoice').checked, guard: $('guard').checked };
    const key = 'status:' + tab.id;
    const last = (await chrome.storage.session.get(key))[key];
    let freeBytes = null;
    try { const e = await navigator.storage.estimate(); if (e && e.quota) freeBytes = e.quota - (e.usage || 0); } catch { /* */ }
    const pf = await preflight(args, { oldestMs: await FBX_DB.oldestTs(thread).catch(() => null), lastNote: last && last.thread === thread ? last.note : null, freeBytes });
    if (pf.block) { warn(pf.block, { date: args.until }); setBusy(null); return; }
    if (pf.warns.length && Date.now() - pfConfirm > 15000) {
      pfConfirm = Date.now();
      warn('pf_list', { list: pf.warns.map((k) => t(k, { gb: freeBytes != null ? (freeBytes / 1024 ** 3).toFixed(1) : '?' })).join(' ') });
      setBusy(null); return;
    }
    pfConfirm = 0;
    if (warnKey === 'pf_list') warn(null);
    if (!(await send('status'))) { setBusy(null); return; } // engine আছে কিনা (না থাকলে inject)
    const r = await chrome.runtime.sendMessage({ from: 'popup', type: 'start', tabId: tab.id, thread, args });
    if (!r || !r.ok) { warn('w_startFail'); setBusy(null); }
    resumeTouched = false;
    setTimeout(render, 300);
  };
  $('stop').onclick = () => { setBusy('stop'); chrome.runtime.sendMessage({ from: 'popup', type: 'stop', tabId: tab.id }); };
  // F5-এর বদলে: এক click-এ chat page reload (তারপর popup বন্ধ, কারণ page নতুন করে load হয়)
  $('reload').onclick = async () => { await chrome.tabs.reload(tab.id); window.close(); };
  $('openViewer').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('viewer/viewer.html') + '?thread=' + encodeURIComponent(thread) });
  $('clear').onclick = async () => {
    if (!confirm(t('confirm_clear'))) return;
    await FBX_DB.clearThread(thread);
    await chrome.storage.session.remove('status:' + tab.id);
    await send('reset');
    chrome.action.setBadgeText({ tabId: tab.id, text: '' });
    render();
  };

  render();
  setInterval(render, 1000);
})();
