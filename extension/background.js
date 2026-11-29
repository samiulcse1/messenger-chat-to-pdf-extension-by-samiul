importScripts('db.js');

// tabId → শেষ status (popup এখান থেকে পড়ে)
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

// https media (signed URL) — সঙ্গে সঙ্গে নামানো, একসঙ্গে সর্বোচ্চ ৩টা
const fetchQ = [];
let fetching = 0;
function fetchMedia(p) {
  fetchQ.push(p);
  pumpFetch();
}
function pumpFetch() {
  while (fetching < 3 && fetchQ.length) {
    const p = fetchQ.shift();
    fetching++;
    (async () => {
      const rec = { key: p.key, thread: p.thread, messageId: p.messageId, kind: p.kind, src: p.src };
      // ৩ বার চেষ্টা, মাঝে অপেক্ষা বাড়ে (1s, 3s)
      for (let attempt = 0; attempt < 3; attempt++) {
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

// Reload guard-এর প্রথম স্তর: চলার সময় tab যেন Chrome discard না করে, আর PC/screen যেন ঘুমিয়ে না পড়ে
const runningTabs = new Set();
function guard(tabId, running) {
  if (running) runningTabs.add(tabId); else runningTabs.delete(tabId);
  chrome.tabs.update(tabId, { autoDiscardable: !running }).catch(() => {});
  if (runningTabs.size) chrome.power.requestKeepAwake('display');
  else chrome.power.releaseKeepAwake();
}

// batch-গুলো ক্রমে লেখা হয় (একই message দুই transaction-এ race না করে)
let queue = Promise.resolve();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  const tabId = sender.tab && sender.tab.id;

  if (msg.from === 'engine' && tabId != null) {
    if (msg.type === 'batch') {
      const p = msg.payload;
      if (!p || !p.thread || !Array.isArray(p.messages)) return;
      queue = queue.then(() => FBX_DB.putBatch(p)).catch((e) => console.error('[FBX] putBatch', e));
    } else if (msg.type === 'media') {
      const p = msg.payload;
      if (!p || !p.key || !p.thread) return;
      const rec = { key: p.key, thread: p.thread, messageId: p.messageId, kind: p.kind, src: p.src, mime: p.mime || null, size: p.size || null };
      if (p.b64) rec.blob = b64ToBlob(p.b64, p.mime);
      else rec.error = p.error || 'no-data';
      queue = queue.then(() => FBX_DB.putMedia(rec)).catch((e) => console.error('[FBX] putMedia', e));
    } else if (msg.type === 'mediaUrl') {
      const p = msg.payload;
      if (!p || !p.key || !p.thread || !/^https:\/\/[^/]*(fbcdn\.net|facebook\.com|fbsbx\.com)\//.test(p.src || '')) return;
      fetchMedia(p);
    } else if (msg.type === 'status') {
      const s = msg.payload || {};
      queue = queue.then(async () => {
        const stored = s.thread ? await FBX_DB.count(s.thread) : 0;
        const full = { ...s, stored };
        await setStatus(tabId, full);
        badge(tabId, stored, s.status);
        guard(tabId, s.status === 'running');
      }).catch((e) => console.error('[FBX] status', e));
    }
    return;
  }

  if (msg.from === 'popup' && msg.type === 'flush') {
    // popup export-এর আগে pending লেখা শেষ হওয়া পর্যন্ত অপেক্ষা করে
    queue.then(() => sendResponse({ ok: true }));
    return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove('status:' + tabId);
  if (runningTabs.delete(tabId) && !runningTabs.size) chrome.power.releaseKeepAwake();
});
