// Chat viewer + PDF (Phase 3)। IndexedDB থেকে পড়ে Messenger-এর মতো page বানায়,
// তারপর Chrome-এর print engine (chrome.debugger → Page.printToPDF) দিয়ে একটাই PDF।
// কেন print engine: বাংলা যুক্তাক্ষর, emoji, CSS ঠিক থাকে, আর text search করা যায় (README D8)।
const $ = (id) => document.getElementById(id);
const thread = new URLSearchParams(location.search).get('thread');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function linkify(s) {
  return esc(s).replace(/\bhttps?:\/\/[^\s<>"']+/g, (u) => `<a href="${u}" target="_blank" rel="noreferrer noopener">${u}</a>`);
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
function tzLabel(d) {
  const off = -d.getTimezoneOffset();
  const h = Math.floor(Math.abs(off) / 60), m = Math.abs(off) % 60;
  return 'GMT' + (off >= 0 ? '+' : '-') + h + (m ? ':' + pad(m) : '');
}
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// "2025-03-14 (Fri) 23:41:07 GMT+6" (README §5F)
function fullTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${dayKey(d)} (${DAYS[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${tzLabel(d)}`;
}
const monthName = (d) => d.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
const dayName = (d) => d.toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
function dur(ms) {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'video/mp4': 'mp4', 'video/webm': 'webm' };
const extOf = (mime) => (EXT[mime] || (mime && mime.split('/')[1]) || 'bin').replace(/[^a-z0-9]/gi, '');

let DATA = null;

async function load() {
  if (!thread) { $('chat').innerHTML = '<p class="loading">কোন chat তা জানা যায়নি (URL-এ thread নেই)।</p>'; return; }
  const { meta, messages } = await FBX_DB.getThread(thread);
  const mediaMeta = await FBX_DB.mediaMeta(thread);
  const urls = {};
  $('progress').textContent = 'media লোড হচ্ছে…';
  await FBX_DB.eachMedia(thread, async (m) => { if (m.blob) urls[m.key] = { url: URL.createObjectURL(m.blob), mime: m.mime, size: m.size }; });
  messages.sort((a, b) =>
    (a.timestampMs ?? 0) - (b.timestampMs ?? 0) ||
    String(a.sortKey?.[0] ?? '').localeCompare(String(b.sortKey?.[0] ?? ''), undefined, { numeric: true }) ||
    String(a.sortKey?.[1] ?? '').localeCompare(String(b.sortKey?.[1] ?? ''), undefined, { numeric: true }));
  DATA = { meta: meta || { names: {} }, messages, mediaMeta, urls };
  render();
  $('progress').textContent = '';
}

function nameOf(id) {
  const { meta } = DATA;
  if (id && meta.selfId && id === meta.selfId) return 'You';
  return (meta.names || {})[id] || null;
}

function attHtml(a, m) {
  const media = a.mediaKey && DATA.urls[a.mediaKey];
  const file = a.mediaKey && media ? `${a.mediaKey}.${extOf(media.mime)}` : null;
  const label = (t) => `<span class="print-only file">${esc(t)}</span>`;
  switch (a.kind) {
    case 'image': case 'gif': case 'sticker':
      return media ? `<img class="${a.kind === 'sticker' ? 'sticker' : ''}" src="${media.url}" alt="${esc(a.alt || a.label || a.kind)}" decoding="async">`
        : `<span class="missing">🖼 ${a.kind} (পাওয়া যায়নি)</span>`;
    case 'audio':
      return media ? `<audio controls preload="none" src="${media.url}"></audio>${label(`🎤 voice ${dur(a.durationMs)} · ${file}`)}<span class="no-print file">🎤 ${dur(a.durationMs)}</span>`
        : `<span class="missing">🎤 voice ${dur(a.durationMs)} (পাওয়া যায়নি)</span>`;
    case 'video':
      return media ? `<video controls preload="metadata" src="${media.url}"></video>${label(`🎬 video ${dur(a.durationMs)} · ${file}`)}`
        : `<span class="missing">🎬 video ${dur(a.durationMs)} (পাওয়া যায়নি)</span>`;
    case 'xma': {
      const t = a.title || a.label || '';
      const d = a.description || a.subtitle || (!t ? a.text : '') || '';
      return `<div class="xma">${t ? `<div class="t">${esc(t)}</div>` : ''}${d ? `<div>${linkify(d)}</div>` : ''}${a.url ? `<div class="u">${linkify(a.url)}</div>` : ''}${!t && !d && !a.url ? '🔗 shared' : ''}</div>`;
    }
    case 'link':
      return `<div class="xma"><div class="u">${linkify(a.href || '')}</div>${a.text ? `<div>${esc(a.text)}</div>` : ''}</div>`;
    default:
      return `<span class="file">📎 ${esc(a.filename || a.title || a.kind)}${file ? ' · ' + esc(file) : ''}</span>`;
  }
}

function render() {
  const { meta, messages } = DATA;
  const seqOf = new Map();
  messages.forEach((m, i) => seqOf.set(m.id, i + 1));

  // ---- cover
  const people = new Map();
  let images = 0, voices = 0, videos = 0, missing = 0;
  for (const m of messages) {
    if (m.senderId) {
      const p = people.get(m.senderId) || { name: nameOf(m.senderId) || m.senderName || (m.isSelf ? 'You' : m.senderId), n: 0 };
      p.n++; people.set(m.senderId, p);
    }
    for (const a of m.attachments || []) {
      if (a.kind === 'image' || a.kind === 'gif' || a.kind === 'sticker') images++;
      if (a.kind === 'audio') voices++;
      if (a.kind === 'video') videos++;
      if (a.mediaKey && !DATA.urls[a.mediaKey]) missing++;
    }
  }
  const timed = messages.filter((m) => m.timestampMs);
  const first = timed[0], last = timed[timed.length - 1];
  const title = [...people.values()].filter((p) => p.name !== 'You').map((p) => p.name).join(', ') || 'Chat';
  document.title = 'Chat — ' + title;
  $('tbTitle').textContent = title;
  const out = [];
  out.push(`<section class="cover">
    <h1>${esc(title)}</h1>
    <div class="sub">Messenger chat export</div>
    <table>
      <tr><td>অংশগ্রহণকারী</td><td class="people">${[...people.values()].map((p) => `<span>${esc(p.name)} (${p.n.toLocaleString()})</span>`).join('')}</td></tr>
      <tr><td>সময়কাল</td><td>${esc(fullTime(first && first.timestampMs))}<br>→ ${esc(fullTime(last && last.timestampMs))}</td></tr>
      <tr><td>মোট message</td><td>${messages.length.toLocaleString()}</td></tr>
      <tr><td>ছবি / voice / video</td><td>${images} / ${voices} / ${videos}${missing ? ` · পাওয়া যায়নি: ${missing}` : ''}</td></tr>
      <tr><td>Export</td><td>${esc(fullTime(Date.now()))} · Messenger Chat Exporter ${esc(chrome.runtime.getManifest().version)}</td></tr>
    </table>
  </section>`);

  // ---- messages
  let lastMonth = null, lastDay = null, prev = null;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const seq = i + 1;
    if (m.timestampMs) {
      const d = new Date(m.timestampMs);
      const mk = `${d.getFullYear()}-${d.getMonth()}`;
      if (mk !== lastMonth) { out.push(`<h2 class="month" id="mon-${mk}">${esc(monthName(d))}</h2>`); lastMonth = mk; lastDay = null; }
      const dk = dayKey(d);
      if (dk !== lastDay) { out.push(`<h3 class="day" id="day-${dk}">${esc(dayName(d))}</h3>`); lastDay = dk; prev = null; }
    }
    if (m.type === 'system') {
      out.push(`<div class="system" id="m${seq}">#${seq.toLocaleString()} · ${esc(m.text || '')}</div>`);
      prev = null;
      continue;
    }
    const me = m.isSelf || (meta.selfId && m.senderId === meta.selfId);
    const who = me ? 'You' : (m.senderName || nameOf(m.senderId) || 'Unknown');
    const newGroup = !prev || prev.senderId !== m.senderId || (m.timestampMs - (prev.timestampMs || 0)) > 10 * 60000;
    const parts = [];
    if (newGroup) parts.push(`<div class="who">${esc(who)}</div>`);
    if (m.reply) {
      const rs = seqOf.get(m.reply.messageId);
      const rname = m.reply.toName || nameOf(m.reply.toUserId) || '';
      const txt = (m.reply.text || (m.reply.attachmentType ? '[attachment]' : '…')).slice(0, 300);
      parts.push(`<div class="reply">↩ ${esc(rname)}: ${rs ? `<a href="#m${rs}">${esc(txt)} (#${rs.toLocaleString()})</a>` : esc(txt)}</div>`);
    }
    if (m.isUnsent) {
      parts.push(`<div class="bubble unsent">${esc(m.unsentLabel || 'Unsent message')}</div>`);
    } else {
      if (m.text) parts.push(`<div class="bubble">${linkify(m.text)}</div>`);
      const atts = (m.attachments || []).filter((a) => !(a.kind === 'link' && m.text && m.text.includes(a.href)));
      if (atts.length) parts.push(`<div class="bubble media att">${atts.map((a) => attHtml(a, m)).join('')}</div>`);
      if (!m.text && !atts.length) parts.push(`<div class="bubble">${esc(m.aria ? m.aria.replace(/^At .+?, [^,:]+: ?/, '') : '')}</div>`);
    }
    if ((m.reactions || []).length) {
      parts.push(`<div class="reacts">${m.reactions.map((r) => `${esc(r.emoji)} ${esc(r.byName || nameOf(r.byId) || '')}`).join(' · ')}</div>`);
    }
    if ((m.previousTexts || []).length) parts.push(`<div class="prev">আগের লেখা: ${m.previousTexts.map(esc).join(' | ')}</div>`);
    const flags = [];
    if (m.isEdited) flags.push('edited');
    if (m.isForwarded) flags.push('forwarded');
    if (m.isUnsent && m.unsentTimestampMs) flags.push('unsent ' + fullTime(m.unsentTimestampMs).slice(11, 19));
    parts.push(`<div class="meta"><span class="seq">#${seq.toLocaleString()}</span><span>${esc(fullTime(m.timestampMs))}</span>${flags.map((f) => `<span class="flag">${esc(f)}</span>`).join('')}</div>`);
    parts.push(`<div class="fbid">${esc(m.id)}</div>`);
    out.push(`<div class="msg${me ? ' me' : ''}" id="m${seq}" data-q="${esc(((m.text || '') + ' ' + who).toLowerCase())}">${parts.join('')}</div>`);
    prev = m;
  }
  $('chat').innerHTML = out.join('');
  applyOpts();
}

function applyOpts() {
  document.body.classList.toggle('hide-images', !$('optImages').checked);
  document.body.classList.toggle('hide-fbid', !$('optRaw').checked);
}

// ---- খোঁজা
let hits = [], hitAt = -1;
$('search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const q = $('search').value.trim().toLowerCase();
  document.querySelectorAll('.hit').forEach((n) => n.classList.remove('hit'));
  if (!q) { $('searchInfo').textContent = ''; return; }
  if (!hits.q || hits.q !== q) { hits = [...document.querySelectorAll('.msg')].filter((n) => n.dataset.q.includes(q)); hits.q = q; hitAt = -1; }
  if (!hits.length) { $('searchInfo').textContent = 'পাওয়া যায়নি'; return; }
  hitAt = (hitAt + 1) % hits.length;
  const n = hits[hitAt];
  n.classList.add('hit');
  n.scrollIntoView({ block: 'center' });
  $('searchInfo').textContent = `${hitAt + 1}/${hits.length}`;
});
$('optImages').onchange = applyOpts;
$('optRaw').onchange = applyOpts;

// ---- PDF
async function waitImages() {
  const imgs = [...document.querySelectorAll('img')];
  let n = 0;
  for (const im of imgs) {
    im.loading = 'eager';
    try { await im.decode(); } catch { /* ভাঙা ছবি বাদ */ }
    if (++n % 50 === 0) $('progress').textContent = `ছবি প্রস্তুত: ${n}/${imgs.length}`;
  }
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

$('makePdf').onclick = async () => {
  const btn = $('makePdf');
  // file বাছাই আগে (click-এর সঙ্গে সঙ্গে, নাহলে browser অনুমতি দেয় না)
  let handle = null;
  const day = new Date().toISOString().slice(0, 10);
  try {
    handle = await window.showSaveFilePicker({ suggestedName: `chat-${thread}-${day}.pdf`, types: [{ description: 'PDF', accept: { 'application/pdf': ['.pdf'] } }] });
  } catch (e) {
    if (e && e.name === 'AbortError') return;
  }
  btn.disabled = true;
  const tab = await chrome.tabs.getCurrent();
  const target = { tabId: tab.id };
  let attached = false;
  try {
    $('progress').textContent = 'ছবি প্রস্তুত হচ্ছে…';
    await waitImages();
    await chrome.debugger.attach(target, '1.3');
    attached = true;
    $('progress').textContent = 'PDF তৈরি হচ্ছে (বড় chat-এ কয়েক মিনিট লাগতে পারে)…';
    const opts = {
      printBackground: true, preferCSSPageSize: true, transferMode: 'ReturnAsStream',
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#888"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      generateDocumentOutline: true, // h2 (মাস) → h3 (দিন) bookmark
    };
    let res;
    try { res = await chrome.debugger.sendCommand(target, 'Page.printToPDF', opts); } catch (e) {
      delete opts.generateDocumentOutline; // পুরোনো Chrome-এ নেই
      res = await chrome.debugger.sendCommand(target, 'Page.printToPDF', opts);
    }
    // stream করে disk-এ লেখা (২০০MB হলেও পুরোটা RAM-এ রাখতে হয় না, README D10)
    const writable = handle ? await handle.createWritable() : null;
    const chunks = [];
    let total = 0;
    for (;;) {
      const r = await chrome.debugger.sendCommand(target, 'IO.read', { handle: res.stream, size: 4 * 1024 * 1024 });
      const bytes = r.base64Encoded ? b64ToBytes(r.data) : new TextEncoder().encode(r.data);
      total += bytes.length;
      if (writable) await writable.write(bytes); else chunks.push(bytes);
      $('progress').textContent = `PDF লেখা হচ্ছে: ${(total / 1048576).toFixed(1)} MB`;
      if (r.eof) break;
    }
    await chrome.debugger.sendCommand(target, 'IO.close', { handle: res.stream });
    if (writable) await writable.close();
    else {
      const url = URL.createObjectURL(new Blob(chunks, { type: 'application/pdf' }));
      await chrome.downloads.download({ url, filename: `chat-${thread}-${day}.pdf`, saveAs: false });
    }
    $('progress').textContent = `PDF তৈরি হয়েছে (${(total / 1048576).toFixed(1)} MB) ✓`;
  } catch (e) {
    console.error(e);
    $('progress').textContent = 'স্বয়ংক্রিয় PDF হয়নি (' + ((e && e.message) || e) + ')। Print dialog খুলছে: Destination = "Save as PDF", More settings → Background graphics ✓।';
    setTimeout(() => window.print(), 800);
  } finally {
    if (attached) { try { await chrome.debugger.detach(target); } catch { /* */ } }
    btn.disabled = false;
  }
};

load().catch((e) => { $('chat').innerHTML = `<p class="loading">লোড করা যায়নি: ${esc(e && e.message || e)}</p>`; });
