const $ = (id) => document.getElementById(id);
let tab = null;
let thread = null;
let last = null;
let mediaSaved = 0;
let exportingMedia = false;
let busyNote = false; // export চলার সময় note যেন status-এ ঢাকা না পড়ে

const STATUS_BN = { idle: 'প্রস্তুত', running: 'চলছে…', done: 'শেষ ✓', stalled: 'থেমে আছে (শেষ কিনা নিশ্চিত নয়)', stopped: 'থামানো', error: 'সমস্যা' };

function threadFromUrl(u) {
  try {
    const m = /^(?:\/messages)?\/(?:e2ee\/)?t\/([^/?#]+)/.exec(new URL(u).pathname);
    return m ? m[1] : null;
  } catch { return null; }
}
const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : '–');
function dur(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function warn(text) { $('warn').hidden = !text; $('warn').textContent = text || ''; }

// content script না থাকলে (tab আগে খোলা, বা Chrome inject করেনি) popup নিজেই বসায়।
// তখন blob hook (document_start) দেরিতে বসে, তাই E2EE ছবি/voice-এর জন্য F5 করে চালানো ভালো।
let injected = false;
async function inject() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/engine.js'], world: 'MAIN' });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/bridge.js'] });
  injected = true;
}
async function send(cmd, args) {
  const msg = { to: 'engine', cmd, args };
  try {
    await chrome.tabs.sendMessage(tab.id, msg);
    return true;
  } catch (e1) {
    try {
      await inject();
      await chrome.tabs.sendMessage(tab.id, msg);
      warn('Extension এই tab-এ নিজে চালু করা হলো। ভালো ফলের জন্য (E2EE ছবি/voice) পরে একবার F5 দিয়ে আবার খুলুন।');
      return true;
    } catch (e2) {
      warn('Extension এই tab-এ চালু করা যাচ্ছে না। Chrome-এর কারণ: ' + ((e2 && e2.message) || e2) +
        ' | chrome://extensions-এ দেখুন: extension চালু আছে কিনা, "Errors" আছে কিনা, আর Details → Site access = "On all sites"।');
      return false;
    }
  }
}

async function render() {
  const key = 'status:' + tab.id;
  const s = (await chrome.storage.session.get(key))[key];
  const stored = thread ? await FBX_DB.count(thread) : 0;
  last = s || null;
  const running = s && s.status === 'running' && s.thread === thread;
  $('status').textContent = s && s.thread === thread ? (STATUS_BN[s.status] || s.status) : STATUS_BN.idle;
  $('stored').textContent = stored.toLocaleString();
  $('batches').textContent = s && s.thread === thread ? s.batches : 0;
  $('oldest').textContent = fmt(s && s.thread === thread && s.oldest);
  $('newest').textContent = fmt(s && s.thread === thread && s.newest);
  $('elapsed').textContent = s && s.startedAt && s.thread === thread ? dur((running ? Date.now() : s.at) - s.startedAt) : '–';
  if (!busyNote) $('note').textContent = (s && s.thread === thread && s.note) || '';
  $('missing').textContent = s && s.thread === thread ? (s.missingMedia || 0) : 0;
  $('heap').textContent = s && s.heapMB ? s.heapMB + ' MB' : '–';
  if (thread && $('logBox').open) {
    const LOG_BN = { start: 'শুরু', end: 'শেষ', reload: 'FB reload', 'reload-blocked': 'reload আটকানো হলো', 'reload-allowed': 'reload হতে দেওয়া হলো', resume: 'আবার শুরু', stall: 'সাড়া নেই', 'stall-reload': 'আটকে যাওয়ায় reload', beforeunload: 'page ছাড়ার চেষ্টা', pageload: 'page load', 'debugger-detached': 'guard বন্ধ (debugger)', 'guard-failed': 'guard চালু হয়নি', 'resume-failed': 'আবার শুরু হয়নি', 'navigation-requested': 'navigation' };
    const logs = (await FBX_DB.getLogs(thread)).slice(-8).reverse();
    $('log').innerHTML = logs.map((l) => `<li>${new Date(l.at).toLocaleTimeString()} · ${LOG_BN[l.kind] || l.kind}${l.kind === 'end' && l.detail ? ' (' + String(l.detail).slice(0, 60).replace(/</g, '&lt;') + ')' : ''}</li>`).join('') || '<li>এখনো কিছু নেই</li>';
  }
  $('resumed').textContent = s && s.thread === thread ? (s.resumed || 0) + (s.resuming ? ' (ফিরছে…)' : '') : 0;
  $('start').disabled = !thread || running;
  $('stop').disabled = !running;
  $('export').disabled = !thread || stored === 0;
  $('openViewer').disabled = !thread || stored === 0;
  $('clear').disabled = !thread || running || stored === 0;
  if (thread) {
    const ms = await FBX_DB.mediaStats(thread);
    const pend = s && s.thread === thread && s.mediaPending ? ` · বাকি ${s.mediaPending}` : '';
    $('media').textContent = `${ms.saved} / ${ms.failed} (${(ms.bytes / 1048576).toFixed(1)} MB)${pend}`;
    mediaSaved = ms.saved;
    if (!exportingMedia) $('exportMedia').disabled = ms.saved === 0;
  }
}

// ------------------------------------------------------------ export
async function doExport() {
  $('export').disabled = true;
  busyNote = true;
  $('note').textContent = 'Export তৈরি হচ্ছে…';
  try {
    await chrome.runtime.sendMessage({ from: 'popup', type: 'flush' });
    const { meta, messages } = await FBX_DB.getThread(thread);
    const data = FBX_buildExport(meta, messages, await FBX_DB.mediaMeta(thread), (await FBX_DB.getLogs(thread)).map(({ id, ...l }) => ({ ...l, time: new Date(l.at).toISOString() })), { thread, last });
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const day = new Date().toISOString().slice(0, 10);
    await chrome.downloads.download({ url, filename: `chat-${thread}-${day}.json`, saveAs: false });
    $('note').textContent = `${data.messages.length.toLocaleString()}টা message export হয়েছে (Downloads)।`;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    $('note').textContent = 'Export ব্যর্থ: ' + (e && e.message || e);
  } finally {
    $('export').disabled = false;
    setTimeout(() => { busyNote = false; }, 4000);
  }
}

// ------------------------------------------------------------ media export
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'video/mp4': 'mp4', 'video/webm': 'webm' };
async function doExportMedia() {
  exportingMedia = true;
  busyNote = true;
  $('exportMedia').disabled = true;
  const folder = `chat-${thread}-media`;
  let n = 0;
  try {
    await chrome.runtime.sendMessage({ from: 'popup', type: 'flush' });
    await FBX_DB.eachMedia(thread, async (m) => {
      if (!m.blob) return;
      const ext = EXT[m.mime] || (m.mime && m.mime.split('/')[1]) || 'bin';
      const url = URL.createObjectURL(m.blob);
      await chrome.downloads.download({ url, filename: `${folder}/${m.key}.${ext.replace(/[^a-z0-9]/gi, '')}`, saveAs: false, conflictAction: 'overwrite' });
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      n++;
      $('note').textContent = `media export: ${n}/${mediaSaved}…`;
    });
    $('note').textContent = `${n}টা media file Downloads/${folder}/-এ গেছে।`;
  } catch (e) {
    $('note').textContent = 'Media export ব্যর্থ: ' + (e && e.message || e);
  } finally {
    exportingMedia = false;
    $('exportMedia').disabled = false;
    setTimeout(() => { busyNote = false; }, 4000);
  }
}

// ------------------------------------------------------------ init
(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  thread = tab && tab.url ? threadFromUrl(tab.url) : null;
  if (!tab || !/^https:\/\/www\.(facebook|messenger)\.com\//.test(tab.url || '')) {
    warn('facebook.com/messages (বা messenger.com)-এ একটা chat খুলে তারপর এই popup খুলুন।');
  } else if (!thread) {
    warn('কোনো chat খোলা নেই। বাঁ দিক থেকে একটা chat বেছে নিন।');
  } else {
    send('status');
  }

  // settings মনে রাখা
  const st = (await chrome.storage.local.get('settings')).settings || {};
  for (const id of ['fetchMedia', 'guard']) {
    if (typeof st[id] === 'boolean') $(id).checked = st[id];
    $(id).onchange = () => { st[id] = $(id).checked; chrome.storage.local.set({ settings: st }); };
  }
  // Start/Stop background-এর মাধ্যমে (reload হলে resume, guard, log সব সেখানে)
  $('start').onclick = async () => {
    if (!(await send('status'))) return; // engine আছে কিনা (না থাকলে inject)
    const args = { fromBottom: $('fromBottom').checked, fetchMedia: $('fetchMedia').checked, guard: $('guard').checked };
    const r = await chrome.runtime.sendMessage({ from: 'popup', type: 'start', tabId: tab.id, thread, args });
    if (!r || !r.ok) warn('Start পাঠানো যায়নি। Tab একবার F5 দিয়ে আবার চেষ্টা করুন।');
    setTimeout(render, 300);
  };
  $('stop').onclick = () => chrome.runtime.sendMessage({ from: 'popup', type: 'stop', tabId: tab.id });
  $('openViewer').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('viewer/viewer.html') + '?thread=' + encodeURIComponent(thread) });
  $('export').onclick = doExport;
  $('exportMedia').onclick = doExportMedia;
  $('clear').onclick = async () => {
    if (!confirm('এই chat-এর জমানো সব message আর media মুছে যাবে। আগে Export করে রেখেছেন তো?')) return;
    await FBX_DB.clearThread(thread);
    await chrome.storage.session.remove('status:' + tab.id);
    await send('reset');
    chrome.action.setBadgeText({ tabId: tab.id, text: '' });
    render();
  };

  render();
  setInterval(render, 1000);
})();
