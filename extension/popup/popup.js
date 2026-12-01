const $ = (id) => document.getElementById(id);
let tab = null;
let thread = null;
let warnKey = null; // শেষ সতর্কবার্তা (ভাষা বদলালে আবার দেখানোর জন্য)
let warnVars = null;
let busy = null; // 'start' | 'stop' — status বদলানো পর্যন্ত বোতামে spinner
let resumeTouched = false; // user নিজে switch বদলালে আর auto নয
const RUN_OPTS = ['fetchPhotos', 'fetchVoice', 'guard']; // run শুরুর সময় engine-এ যায়
let saved = null; // storage-এর settings (run শেষে switch-এ ফেরত)
let hasDbg = false; // debugger অনুমতি (Reload সুরক্ষার জন্য; ঐচ্ছিক)
const effective = (id) => (id === 'guard' ? !!(saved && saved.guard && hasDbg) : !!(saved && saved[id]));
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

// চলার গতি: chat-এর মোট message জানা যায় না, তাই % নয় — engine-এর মাপা হার (message/মিনিট, EWMA)।
// reload-এর পর দ্রুত পার হওয়ার সময় হার মানে নেই → দেখানো হয় না।
function liveRate(s) {
  if (!s || s.status !== 'running' || s.resuming) return null;
  return s.pace && s.pace.rate ? s.pace.rate : null;
}

// যে বার্তায় page reload করলে সমাধান হয়, সেখানে পাশেই "Reload this page"
const NEEDS_RELOAD = new Set(['w_injected', 'w_cantRun', 'w_startFail']);
const WARN_BAD = new Set(['w_cantRun', 'w_startFail']); // লাল; বাকিগুলো হলুদ (কিছু করতে হবে)
function warn(key, vars) {
  warnKey = key; warnVars = vars || null;
  $('warn').hidden = !key;
  $('warn').classList.toggle('bad', WARN_BAD.has(key));
  $('warnTitle').textContent = key ? t(key.replace(/^w_/, 'wt_')) : ''; // ছোট শিরোনাম (না থাকলে খালি)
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
  // Free: PDF-এ শুধু নতুন FBX_FREE_LIMIT-টা — জমা তার বেশি হলে বোতামের নিচে জানানো
  const showFree = FBX_PREMIUM_ENABLED && !FBX_licActive(premium) && stored > FBX_FREE_LIMIT;
  $('freeNote').hidden = !showFree;
  if (showFree) $('freeNote').textContent = t('pr_note', { n: FBX_FREE_LIMIT, total: stored.toLocaleString() });
  const running = mine && s.status === 'running';
  const st = mine ? s.status : thread ? 'idle' : 'nochat'; // chat না খুললে 'Ready' নয়
  $('status').textContent = t('st_' + st) || st;
  $('status').className = 'pill ' + st;
  $('stored').textContent = stored.toLocaleString();
  $('batches').textContent = mine ? s.batches : 0;
  $('oldest').textContent = fmt(mine && s.oldest);
  $('newest').textContent = fmt(mine && s.newest);
  const rate = mine ? liveRate(s) : null;
  $('eta').hidden = !rate;
  if (rate) $('eta').textContent = t('eta_rate', { n: rate.toLocaleString() });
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
    gs.textContent = ok ? t('g_on') : (runRec.guardErr === 'canceled_by_user' ? t('g_canceled') : runRec.guardErr === 'no-permission' ? t('g_noperm') : t('g_fail'));
    gs.title = runRec.guardErr === 'canceled_by_user' ? t('g_canceled_t') : (runRec.guardErr || '');
  } else gs.hidden = true;
  for (const id of RUN_OPTS) {
    $(id).disabled = running || !!busy;
    $(id).title = running ? t('o_locked') : ''; // কেন বদলানো যাচ্ছে না
    if (runArgs && typeof runArgs[id] === 'boolean') $(id).checked = runArgs[id];
    else if (!running && saved) $(id).checked = effective(id);
  }
  $('optLock').hidden = !running;
  document.querySelector('.side').classList.toggle('locked', running); // চলার সময় ব্যাখ্যা হালকা (লুকানো নয়: উচ্চতা স্থির থাকে)
  const sp = (runArgs && runArgs.pace && runArgs.pace.speed) || (saved && saved.speed) || 'balanced';
  for (const b of document.querySelectorAll('[data-speed]')) { b.classList.toggle('on', b.dataset.speed === sp); b.disabled = running || !!busy; }
  // পরামর্শ (run-এর বাইরে; log-সংখ্যা বা status বদলালে আবার হিসাব)
  if (thread && !running) {
    const logs = await FBX_DB.getLogs(thread).catch(() => []);
    const rk = `${logs.length}|${sp}`;
    if (rk !== recKey) { recKey = rk; rec = recommendSpeed(logs, sp); }
  } else rec = null;
  $('recUse').hidden = !rec;
  // ⚙-এ কিছু দেখার থাকলে (স্বাভাবিক নয় এমন গতি, পরামর্শ) gear-এ ছোট বিন্দু
  $('gear').classList.toggle('dot', !!(rec || sp !== 'balanced'));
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
  // Reload সুরক্ষা: অনুমতি না থাকলে কী হবে তা জানানো
  const gEm = $('guard').parentElement.querySelector('em');
  gEm.textContent = !hasDbg && !running ? t('o_guard_perm') : t('o_guard_sub');
  // cross-check: চালু করা হয়েছে, কিন্তু resume চালু → বাদ পড়া অংশ (নতুন দিক) দ্রুত পার হবে, media আসবে না
  const offNow = off && ((off.voice && $('fetchVoice').checked) || (off.photo && $('fetchPhotos').checked));
  // (আলাদা box নয় — resume-এর নিচের লেখাতেই, যাতে popup লম্বা না হয়)
  const offClash = offNow && $('resume').checked && !running;
  if (offClash) $('resumeSub').textContent = t('o_off_resume');
  $('resumeSub').classList.toggle('off-hint', !!offClash);
  // Start-এর আগে এক লাইনে: এই run আসলে কী করবে (সব setting মিলিয়ে)
  $('plan').hidden = running || !thread;
  if (!running && thread) {
    const yes = (b) => (b ? '✓' : '✗');
    $('plan').textContent = [
      $('resume').checked ? t('pl_resume') : t('pl_new'),
      `${t('c_photos')} ${yes($('fetchPhotos').checked)}`, `${t('c_voice')} ${yes($('fetchVoice').checked)}`,
      t('sp_' + ((saved && saved.speed) || 'balanced')),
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

// ---- Premium (lib/license.js): ⚙ panel-এ অবস্থা, key চালু/সরানো, কেনার link
let premium = null;
function renderPremium() {
  const on = FBX_licActive(premium);
  $('premState').textContent = on ? t('pr_on', { who: premium.n || '', x: premium.x || '∞' })
    : premium ? t('pr_expired', { x: premium.x }) : t('pr_free', { n: FBX_FREE_LIMIT });
  $('premState').classList.toggle('on', on);
  $('premState').classList.toggle('exp', !!premium && !on);
  $('premForm').hidden = on;
  $('premBuy').hidden = on;
  $('premRemove').hidden = !premium;
  $('premMailRow').hidden = on;
  $('premPlans').hidden = on;
}

// ---- Start-এর আগে cross-check (preflight)
// block = শুরু করলে কিছুই হবে না বা ক্ষতি → শুরু নয়; warns = ঝুঁকি → একবার দেখিয়ে, আবার Start চাপলে তবু শুরু।
//  P2 আগের run FB block-এ থেমেছে আর গতি নিরাপদ নয় → নিরাপদ বাছার পরামর্শ
//  P3 voice চালু + দ্রুত: voice ধরতে play-এর সময় লাগে, দ্রুত গতিতে বেশি ফসকায় → স্বাভাবিক
//  P4 disk-এ খালি জায়গা: ছবি/voice চালু থাকলে < 1 GB হলে সতর্ক (IndexedDB ভরে গেলে লেখা ব্যর্থ হয়)
async function preflight(args, ctx) {
  const warns = [];
  if (ctx.lastNote && /FB বাধা দিয়েছে/.test(ctx.lastNote) && args.speed !== 'safe') warns.push('pf_blocked');
  if (args.fetchVoice && args.speed === 'fast') warns.push('pf_voiceFast');
  if ((args.fetchPhotos || args.fetchVoice) && ctx.freeBytes != null && ctx.freeBytes < 1024 ** 3) warns.push('pf_disk');
  return { warns };
}
// ছোট নিশ্চিতকরণ popup: ঝুঁকিগুলো লাল লেখায়; "তবু শুরু" → true, বাতিল/Esc/বাইরে click → false
let pfOpen = null; // { warns, vars, done } — ভাষা বদলালে আবার লেখার জন্য
function pfRender() {
  if (!pfOpen) return;
  $('pfList').replaceChildren(...pfOpen.warns.map((k) => { const li = document.createElement('li'); li.textContent = t(k, pfOpen.vars); return li; }));
}
function askPreflight(warns, vars) {
  return new Promise((resolve) => {
    const done = (ok) => { if (!pfOpen) return; pfOpen = null; $('pf').hidden = true; document.removeEventListener('keydown', onKey); resolve(ok); };
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    pfOpen = { warns, vars, done };
    pfRender();
    $('pf').hidden = false;
    $('pfGo').onclick = () => done(true);
    $('pfCancel').onclick = () => done(false);
    $('pf').onclick = (e) => { if (e.target === $('pf')) done(false); };
    document.addEventListener('keydown', onKey);
    $('pfCancel').focus();
  });
}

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
  // ⚙ panel: settings যাচাইয়ের ফল + run setting default-এ ফেরানো (ভাষা/থিম থাকে)
  const showCheck = () => {
    const iss = FBX_settingsIssues;
    $('setCheck').textContent = iss.length ? t('set_fixed', { n: iss.length }) : t('set_ok');
    $('setCheck').title = iss.join('\n');
    $('setCheck').classList.toggle('fixed', iss.length > 0);
  };
  await FBX_getSettings(); showCheck();
  $('premLabel').hidden = $('premBox').hidden = !FBX_PREMIUM_ENABLED; // Premium বন্ধ → ⚙-এ অংশটাই নেই
  premium = await FBX_getLicense();
  $('premBuy').href = FBX_BUY_URL;
  $('premMail').textContent = FBX_SUPPORT_EMAIL;
  $('premCopy').onclick = async () => { try { await navigator.clipboard.writeText(FBX_SUPPORT_EMAIL); $('premCopy').textContent = t('pr_copied'); setTimeout(() => { $('premCopy').textContent = t('pr_copy'); }, 1500); } catch { /* */ } };
  renderPremium();
  const premGo = async () => {
    const p = await FBX_setLicense($('premKey').value);
    $('premMsg').textContent = !p ? t('pr_bad') : p.expired ? t('pr_expired', { x: p.x }) : t('pr_ok');
    $('premMsg').className = 'prem-msg ' + (p && p.ok ? 'ok' : 'bad');
    if (p && p.ok) { premium = await FBX_getLicense(); $('premKey').value = ''; renderPremium(); render(); }
  };
  $('premGo').onclick = premGo;
  $('premKey').onkeydown = (e) => { if (e.key === 'Enter') premGo(); };
  $('premRemove').onclick = async () => { await FBX_clearLicense(); premium = null; $('premMsg').textContent = ''; renderPremium(); render(); };
  $('freeNote').onclick = (e) => { e.stopPropagation(); $('panel').hidden = false; $('gear').classList.add('on'); $('premKey').focus(); };
  $('resetRun').onclick = async () => {
    const d = FBX_defaultSettings(), patch = {};
    for (const k of FBX_RUN_KEYS) patch[k] = d[k];
    saved = await FBX_patchSettings(patch);
    for (const id of RUN_OPTS) $(id).checked = effective(id);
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
    b.onclick = async () => { await FBX_setLang(b.dataset.lang); FBX_applyI18n(); if (warnKey) warn(warnKey, warnVars); pfRender(); renderPremium(); render(); };
  }

  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  thread = tab && tab.url ? threadFromUrl(tab.url) : null;
  if (!tab || !/^https:\/\/www\.(facebook|messenger)\.com\//.test(tab.url || '')) warn('w_notFb');
  else if (!thread) warn('w_noChat');
  else send('status');

  // settings মনে রাখা (lib/settings.js: ধরন যাচাই, migrate, ক্রমে লেখা)
  saved = await FBX_getSettings();
  hasDbg = await chrome.permissions.contains({ permissions: ['debugger'] }).catch(() => false);
  for (const id of RUN_OPTS) {
    $(id).checked = effective(id);
    $(id).onchange = async () => {
      const on = $(id).checked;
      if (id === 'guard' && on && !hasDbg) {
        // click-এর gesture থাকতেই অনুমতি চাওয়া (আগে await নয়); আগে setting লিখে রাখা, popup বন্ধ হলেও হারায় না
        const req = chrome.permissions.request({ permissions: ['debugger'] });
        FBX_patchSettings({ guard: true });
        hasDbg = await req.catch(() => false);
        if (!hasDbg) { $(id).checked = false; saved = await FBX_patchSettings({ guard: false }); return; }
      }
      saved = await FBX_patchSettings({ [id]: on });
    };
  }
  $('recUse').onclick = async () => { if (!rec) return; saved = await FBX_patchSettings({ speed: rec.speed }); recKey = ''; render(); };
  for (const b of document.querySelectorAll('[data-speed]')) {
    b.onclick = async () => { if (b.disabled) return; saved = await FBX_patchSettings({ speed: b.dataset.speed }); render(); };
  }
  // Start/Stop background-এর মাধ্যমে (reload হলে resume, guard, log সব সেখানে)
  $('resume').onchange = () => { resumeTouched = true; };
  $('start').onclick = async () => {
    setBusy('start');
    const args = { resume: $('resume').checked, speed: saved.speed, fetchPhotos: $('fetchPhotos').checked, fetchVoice: $('fetchVoice').checked, guard: $('guard').checked };
    const key = 'status:' + tab.id;
    const last = (await chrome.storage.session.get(key))[key];
    let freeBytes = null;
    try { const e = await navigator.storage.estimate(); if (e && e.quota) freeBytes = e.quota - (e.usage || 0); } catch { /* */ }
    const pf = await preflight(args, { lastNote: last && last.thread === thread ? last.note : null, freeBytes });
    if (pf.warns.length) {
      setBusy(null);
      if (!(await askPreflight(pf.warns, { gb: freeBytes != null ? (freeBytes / 1024 ** 3).toFixed(1) : '?' }))) return;
      setBusy('start');
    }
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
