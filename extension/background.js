importScripts('db.js', 'lib/settings.js');

// ============================================================ status / badge
async function setStatus(tabId, s) {
  await chrome.storage.session.set({ ['status:' + tabId]: { ...s, at: Date.now() } });
}
function badge(tabId, n, status) {
  const text = n >= 10000 ? Math.floor(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n || '');
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  const color = status === 'running' ? '#1877f2' : status === 'done' ? '#2e7d32' : status === 'error' ? '#c62828' : '#757575';
  chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {});
}

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Blob([u8], { type: mime || 'application/octet-stream' });
}

// ============================================================ https media (signed URL) — সঙ্গে সঙ্গে, একসঙ্গে ৩টা
const fetchQ = [];
let fetching = 0;
function fetchMedia(p) { fetchQ.push(p); pumpFetch(); }
function pumpFetch() {
  while (fetching < 3 && fetchQ.length) {
    const p = fetchQ.shift();
    fetching++;
    (async () => {
      const rec = { key: p.key, thread: p.thread, messageId: p.messageId, kind: p.kind, src: p.src };
      for (let attempt = 0; attempt < 3; attempt++) { // ৩ বার, মাঝে 1s, 3s
        try {
          const res = await fetch(p.src, { credentials: 'include' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const blob = await res.blob();
          Object.assign(rec, { blob, mime: blob.type || null, size: blob.size });
          delete rec.error;
          break;
        } catch (e) {
          rec.error = String(e && e.message || e).slice(0, 120);
          if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt * 2 + 1)));
        }
      }
      await FBX_DB.putMedia(rec);
    })().catch((e) => console.error('[FBX] fetchMedia', e)).finally(() => { fetching--; pumpFetch(); });
  }
}

// ============================================================ Reload Guard (README §6)
// run = { tabId, thread, args, startedAt, resumes, lastBeat, reloading, userStop, debugger, selfReload, stallReloads }
// SW ঘুমিয়ে গেলেও যেন হারায় না, তাই storage.session-এ।
const MAX_RESUMES = 30;
async function getRuns() { return (await chrome.storage.session.get('runs')).runs || {}; }
async function saveRuns(runs) { await chrome.storage.session.set({ runs }); }
async function updateRun(tabId, fn) {
  const runs = await getRuns();
  const r = runs[tabId];
  if (!r) return null;
  fn(r);
  await saveRuns(runs);
  return r;
}
function log(run, kind, detail) {
  if (!run) return;
  FBX_DB.addLog({ thread: run.thread, tabId: run.tabId, kind, detail: detail || null }).catch(() => {});
}

// ঠেকানো স্তর: discard বন্ধ, screen জাগানো
async function applyKeepAlive() {
  const runs = await getRuns();
  const ids = Object.keys(runs).map(Number);
  for (const id of ids) chrome.tabs.update(id, { autoDiscardable: false }).catch(() => {});
  if (ids.length) chrome.power.requestKeepAwake('display'); else chrome.power.releaseKeepAwake();
}

async function sendToEngine(tabId, cmd, args) {
  const msg = { to: 'engine', cmd, args };
  try { await chrome.tabs.sendMessage(tabId, msg); return true; } catch { /* inject নিচে */ }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/engine.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/bridge.js'] });
    await chrome.tabs.sendMessage(tabId, msg);
    return true;
  } catch (e) {
    return false;
  }
}

// debugger: FB-এর reload-এর সময় beforeunload dialog এলে নিজে "থাকুন" (accept:false) চাপে
// ফেরত: null = ঠিক আছে, নাহলে কারণ (popup-এ দেখানো হয়)
// debugger permission না থাকলে (Chrome-এ 'debugger' optional হতে পারে না, তাই সাধারণত থাকে) guard চলে না, বাকি সব চলে
let lastAttachErr = null;
async function attachDebugger(tabId) {
  lastAttachErr = null;
  if (!chrome.debugger) { lastAttachErr = 'no-permission'; return false; }
  bindDebugger();
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (e) {
    const m = String(e && e.message || e);
    if (!/already attached/i.test(m)) { lastAttachErr = m.slice(0, 160); return false; }
  }
  try { await chrome.debugger.sendCommand({ tabId }, 'Page.enable'); } catch (e) {
    lastAttachErr = 'Page.enable: ' + String(e && e.message || e).slice(0, 120); return false; // dialog ধরা যাবে না
  }
  return true;
}
async function detachDebugger(tabId) {
  if (!chrome.debugger) return;
  try { await chrome.debugger.detach({ tabId }); } catch { /* */ }
}

// "যেখানে থেমেছিলেন": page যেখানেই থাকুক, DB-র সবচেয়ে পুরোনো message-এর চেয়ে নতুন অংশ দ্রুত পার হয়
// (media আবার নয়), তারপর স্বাভাবিক তোলা। page আগে থেকেই উপরে থাকলে নিচে নামে না (fromBottom false)।
async function resolveStartArgs(thread, args) {
  const a = { ...args };
  a.pace = FBX_paceOf(a.speed); // popup শুধু নাম পাঠায়; সংখ্যা এক জায়গা থেকে (lib/settings.js)
  delete a.speed;
  if (a.resume) {
    const oldest = await FBX_DB.oldestTs(thread).catch(() => null);
    if (oldest) { a.fromBottom = false; a.resumeBeforeMs = oldest; } else a.fromBottom = true;
  } else if (typeof a.fromBottom !== 'boolean') a.fromBottom = true;
  delete a.resume;
  return a;
}

async function startRun(tabId, thread, args) {
  args = await resolveStartArgs(thread, args);
  const runs = await getRuns();
  const prev = runs[tabId];
  runs[tabId] = {
    tabId, thread, args, startedAt: Date.now(), resumes: prev && prev.thread === thread ? prev.resumes : 0,
    lastBeat: Date.now(), reloading: false, userStop: false, debugger: false, selfReload: false, stallReloads: 0,
  };
  await saveRuns(runs);
  if (args.guard) {
    const ok = await attachDebugger(tabId);
    await updateRun(tabId, (r) => { r.debugger = ok; r.guardErr = ok ? null : lastAttachErr; });
    if (!ok) log(runs[tabId], 'guard-failed', lastAttachErr || 'debugger attach হয়নি');
  }
  await applyKeepAlive();
  log(runs[tabId], 'start', { args, resumes: runs[tabId].resumes });
  return sendToEngine(tabId, 'start', args);
}

async function endRun(tabId, why) {
  const runs = await getRuns();
  const r = runs[tabId];
  if (!r) return;
  delete runs[tabId];
  await saveRuns(runs);
  if (r.debugger) await detachDebugger(tabId);
  await applyKeepAlive();
  log(r, 'end', why);
}

async function resumeRun(tabId) {
  const r = await updateRun(tabId, (x) => { x.reloading = false; x.resumes++; x.lastBeat = Date.now(); });
  if (!r) return;
  if (r.resumes > MAX_RESUMES) { log(r, 'resume-limit', r.resumes); await endRun(tabId, 'resume-limit'); return; }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !(tab.url || '').includes(r.thread)) { log(r, 'resume-skip', 'tab-এ আর এই chat নেই'); await endRun(tabId, 'chat changed'); return; }
  const oldest = await FBX_DB.oldestTs(r.thread).catch(() => null);
  if (r.args.guard) { // cross-check: আগে attach ব্যর্থ হলেও 'চালু' ধরে নেওয়া হতো — এখন আসল ফল
    const ok = await attachDebugger(tabId);
    await updateRun(tabId, (x) => { x.debugger = ok; x.guardErr = ok ? null : lastAttachErr; });
    if (!ok) log(r, 'guard-failed', lastAttachErr);
  }
  const args = { ...r.args, fromBottom: true, resumeBeforeMs: oldest, resumed: r.resumes };
  log(r, 'resume', { oldest, resumes: r.resumes });
  // FB পুরো load হওয়া পর্যন্ত অপেক্ষা, তারপর কয়েকবার চেষ্টা
  for (let i = 0; i < 5; i++) {
    await new Promise((res) => setTimeout(res, 4000));
    if (await sendToEngine(tabId, 'start', args)) return;
  }
  log(r, 'resume-failed', 'engine সাড়া দেয়নি');
}

let debuggerBound = false;
function bindDebugger() {
  if (debuggerBound || !chrome.debugger) return;
  debuggerBound = true;
chrome.debugger.onEvent.addListener(async (src, method, params) => {
  const tabId = src.tabId;
  if (method === 'Page.javascriptDialogOpening' && params.type === 'beforeunload') {
    const runs = await getRuns();
    const r = runs[tabId];
    // আমাদের নিজের (stall-এর) reload বা user Stop করলে যেতে দাও; বাকি সময় আটকাও
    const allow = !r || r.selfReload || r.userStop;
    try { await chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', { accept: allow }); } catch { /* */ }
    if (r) log(r, allow ? 'reload-allowed' : 'reload-blocked', { message: params.message || null });
  } else if (method === 'Page.frameRequestedNavigation') {
    const runs = await getRuns();
    if (runs[tabId]) log(runs[tabId], 'navigation-requested', { reason: params.reason, disposition: params.disposition });
  }
});
chrome.debugger.onDetach.addListener(async (src, reason) => {
  const r = await updateRun(src.tabId, (x) => { x.debugger = false; x.guardErr = reason === 'canceled_by_user' ? 'canceled_by_user' : 'detached: ' + reason; });
  if (r) log(r, 'debugger-detached', reason); // user হলুদ bar-এ Cancel চাপলে
});
}
bindDebugger();
// popup/viewer-এ অনুমতি দিলে এখানেও সঙ্গে সঙ্গে
chrome.permissions.onAdded.addListener(() => bindDebugger());

// reload/crash ধরা
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== 'loading' && info.status !== 'complete') return;
  const runs = await getRuns();
  const r = runs[tabId];
  if (!r || r.userStop) return;
  if (info.status === 'loading' && !r.reloading) {
    await updateRun(tabId, (x) => { x.reloading = true; x.selfReload = false; });
    log(r, 'reload', { url: (info.url || '').replace(/\d{6,}/g, 'N') });
  } else if (info.status === 'complete' && r.reloading) {
    resumeRun(tabId);
  }
});

// heartbeat watchdog: engine প্রতি ~১০s status পাঠায়। ৯০s চুপ = সমস্যা; ৩ মিনিট = tab reload (তারপর resume)
chrome.alarms.create('fbx-watchdog', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'fbx-watchdog') return;
  const runs = await getRuns();
  for (const r of Object.values(runs)) {
    if (r.reloading || r.userStop) continue;
    const quiet = Date.now() - r.lastBeat;
    if (quiet > 180000 && r.stallReloads < 3) {
      log(r, 'stall-reload', { quietSec: Math.round(quiet / 1000) });
      await updateRun(r.tabId, (x) => { x.selfReload = true; x.stallReloads++; x.lastBeat = Date.now(); });
      chrome.tabs.reload(r.tabId).catch(() => {});
    } else if (quiet > 90000) {
      log(r, 'stall', { quietSec: Math.round(quiet / 1000) });
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  chrome.storage.session.remove('status:' + tabId);
  await endRun(tabId, 'tab closed');
});

// ============================================================ messages
let queue = Promise.resolve(); // DB লেখা ক্রমে

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  const tabId = sender.tab && sender.tab.id;

  if (msg.from === 'engine' && tabId != null) {
    const p = msg.payload;
    if (msg.type === 'batch') {
      if (!p || !p.thread || !Array.isArray(p.messages)) return;
      queue = queue.then(() => FBX_DB.putBatch(p)).catch((e) => console.error('[FBX] putBatch', e));
    } else if (msg.type === 'media') {
      if (!p || !p.key || !p.thread) return;
      const rec = { key: p.key, thread: p.thread, messageId: p.messageId, kind: p.kind, src: p.src, mime: p.mime || null, size: p.size || null, preview: !!p.preview };
      if (p.b64) rec.blob = b64ToBlob(p.b64, p.mime);
      else rec.error = p.error || 'no-data';
      queue = queue.then(() => FBX_DB.putMedia(rec)).catch((e) => console.error('[FBX] putMedia', e));
    } else if (msg.type === 'mediaUrl') {
      if (!p || !p.key || !p.thread || !/^https:\/\/[^/]*(fbcdn\.net|facebook\.com|fbsbx\.com)\//.test(p.src || '')) return;
      fetchMedia(p);
    } else if (msg.type === 'event') {
      getRuns().then((runs) => { if (runs[tabId]) log(runs[tabId], p && p.kind || 'event', p); });
    } else if (msg.type === 'status') {
      const s = p || {};
      queue = queue.then(async () => {
        const stored = s.thread ? await FBX_DB.count(s.thread) : 0;
        await setStatus(tabId, { ...s, stored });
        badge(tabId, stored, s.status);
        const runs = await getRuns();
        if (runs[tabId]) {
          if (s.status === 'running') await updateRun(tabId, (x) => { x.lastBeat = Date.now(); x.stallReloads = 0; });
          else if (['done', 'stalled', 'stopped', 'error'].includes(s.status) && !runs[tabId].reloading) await endRun(tabId, s.status + (s.note ? ': ' + s.note : ''));
        }
      }).catch((e) => console.error('[FBX] status', e));
    }
    return;
  }

  if (msg.from === 'popup') {
    if (msg.type === 'flush') {
      queue.then(() => sendResponse({ ok: true }));
      return true;
    }
    if (msg.type === 'start') {
      startRun(msg.tabId, msg.thread, msg.args || {}).then((ok) => sendResponse({ ok }));
      return true;
    }
    if (msg.type === 'stop') {
      (async () => {
        await updateRun(msg.tabId, (x) => { x.userStop = true; });
        await sendToEngine(msg.tabId, 'stop');
        setTimeout(() => endRun(msg.tabId, 'user stop'), 3000);
        sendResponse({ ok: true });
      })();
      return true;
    }
  }
});
