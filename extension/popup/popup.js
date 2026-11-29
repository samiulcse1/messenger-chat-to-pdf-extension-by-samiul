const $ = (id) => document.getElementById(id);
let tab = null;
let thread = null;
let last = null;
let mediaSaved = 0;
let exportingMedia = false;

const STATUS_BN = { idle: 'প্রস্তুত', running: 'চলছে…', done: 'শেষ ✓', stopped: 'থামানো', error: 'সমস্যা' };

function threadFromUrl(u) {
  try {
    const m = /\/messages\/(?:e2ee\/)?t\/([^/?#]+)/.exec(new URL(u).pathname);
    return m ? m[1] : null;
  } catch { return null; }
}
const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : '–');
function dur(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function warn(text) { $('warn').hidden = !text; $('warn').textContent = text || ''; }

function send(cmd, args) {
  return chrome.tabs.sendMessage(tab.id, { to: 'engine', cmd, args }).then(() => true, () => {
    warn('এই tab-এ extension এখনো চালু হয়নি। Tab-টা একবার reload করুন (F5)।');
    return false;
  });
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
  $('note').textContent = (s && s.thread === thread && s.note) || '';
  $('start').disabled = !thread || running;
  $('stop').disabled = !running;
  $('export').disabled = !thread || stored === 0;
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
function buildExport(meta, messages) {
  const names = (meta && meta.names) || {};
  const selfId = meta && meta.selfId;
  messages.sort((a, b) =>
    (a.timestampMs ?? 0) - (b.timestampMs ?? 0) ||
    String(a.sortKey?.[0] ?? '').localeCompare(String(b.sortKey?.[0] ?? ''), undefined, { numeric: true }) ||
    String(a.sortKey?.[1] ?? '').localeCompare(String(b.sortKey?.[1] ?? ''), undefined, { numeric: true }));

  const ids = new Set(messages.map((m) => m.id));
  const people = new Map();
  let unsent = 0, edited = 0, replies = 0, forwarded = 0, attachments = 0, reacted = 0;
  const kinds = {};
  const out = messages.map((m) => {
    const isSelf = m.isSelf || (selfId && m.senderId === selfId) || false;
    const senderName = isSelf ? 'You' : (m.senderName || names[m.senderId] || null);
    const p = people.get(m.senderId) || { id: m.senderId, name: senderName, isSelf, messageCount: 0 };
    p.messageCount++;
    if (!p.name && senderName) p.name = senderName;
    people.set(m.senderId, p);
    if (m.isUnsent) unsent++;
    if (m.isEdited) edited++;
    if (m.reply) replies++;
    if (m.isForwarded) forwarded++;
    for (const a of m.attachments || []) { attachments++; kinds[a.kind] = (kinds[a.kind] || 0) + 1; }
    if ((m.reactions || []).length) reacted++;
    const { thread: _t, ...rest } = m;
    return {
      ...rest,
      isSelf,
      senderName,
      reply: m.reply ? { ...m.reply, inExport: ids.has(m.reply.messageId) } : null,
    };
  });

  return {
    format: 'fbx-chat',
    formatVersion: 1,
    exporter: 'Messenger Chat Exporter ' + chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    thread,
    selfId: selfId || null,
    participants: [...people.values()].sort((a, b) => b.messageCount - a.messageCount),
    stats: {
      messages: out.length,
      first: out[0]?.time ?? null,
      last: out[out.length - 1]?.time ?? null,
      unsent, edited, replies, forwarded, attachments, attachmentKinds: kinds, messagesWithReactions: reacted,
      captureComplete: !!(last && last.thread === thread && last.status === 'done'),
    },
    notes: [
      'time = UTC ISO; timestampMs = epoch ms (FB-এর নিজের মান)।',
      'attachments[].mediaKey = Export media-র file-এর নাম (media/<mediaKey>.<ext>)। ছবি = chat-এ দেখানো preview size।',
      'reactions = FB-এর aria-label যেমন আছে (এখনো parse করা নয়)। fiberHints = পরের version-এর জন্য FB-এর ভেতরের field-এর নমুনা।',
      'raw = FB message object-এর সব primitive field (int64 decode করা)।',
    ],
    messages: out,
  };
}

async function doExport() {
  $('export').disabled = true;
  $('note').textContent = 'Export তৈরি হচ্ছে…';
  try {
    await chrome.runtime.sendMessage({ from: 'popup', type: 'flush' });
    const { meta, messages } = await FBX_DB.getThread(thread);
    const data = buildExport(meta, messages);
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
  }
}

// ------------------------------------------------------------ media export
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'video/mp4': 'mp4', 'video/webm': 'webm' };
async function doExportMedia() {
  exportingMedia = true;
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
  }
}

// ------------------------------------------------------------ init
(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  thread = tab && tab.url ? threadFromUrl(tab.url) : null;
  if (!tab || !/^https:\/\/www\.facebook\.com\//.test(tab.url || '')) {
    warn('facebook.com/messages-এ একটা chat খুলে তারপর এই popup খুলুন।');
  } else if (!thread) {
    warn('কোনো chat খোলা নেই। বাঁ দিক থেকে একটা chat বেছে নিন।');
  } else {
    send('status');
  }

  $('start').onclick = async () => {
    if (await send('start', { fromBottom: $('fromBottom').checked })) setTimeout(render, 300);
  };
  $('stop').onclick = () => send('stop');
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
