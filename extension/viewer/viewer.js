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
// message-এর মাথায় শুধু সময় (তারিখ দিনের শিরোনামে আছে): "11:21:15 PM"
function clockTime(ms) {
  const d = new Date(ms), h = d.getHours();
  return `${(h % 12) || 12}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${h < 12 ? 'AM' : 'PM'}`;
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
let OUTLINE = []; // [{level, title, id}] — PDF bookmark (মাস → দিন)
const CHUNK = 1200; // PDF ভাগে ভাগে print (README D9): প্রতি ভাগে ~১২০০ message, দিনের শেষে কাটা

async function load() {
  await FBX_loadLang(); // ভাষা আগে, তারপর page আঁকা
  await FBX_loadTheme();
  if (!thread) { $('chat').innerHTML = '<p class="loading">কোন chat তা জানা যায়নি (URL-এ thread নেই)।</p>'; return; }
  const { meta, messages } = await FBX_DB.getThread(thread);
  const mediaMeta = await FBX_DB.mediaMeta(thread);
  const urls = {};
  $('progress').textContent = t('v_loadingMedia');
  await FBX_DB.eachMedia(thread, async (m) => { if (m.blob) urls[m.key] = { url: URL.createObjectURL(m.blob), mime: m.mime, size: m.size }; });
  messages.sort((a, b) =>
    (a.timestampMs ?? 0) - (b.timestampMs ?? 0) ||
    String(a.sortKey?.[0] ?? '').localeCompare(String(b.sortKey?.[0] ?? ''), undefined, { numeric: true }) ||
    String(a.sortKey?.[1] ?? '').localeCompare(String(b.sortKey?.[1] ?? ''), undefined, { numeric: true }));
  // Free: সবচেয়ে নতুন FBX_FREE_LIMIT-টা (viewer, PDF, PDF-এর chat.json, voice/video সব এখান থেকেই নেয়)
  const all = FBX_fixAll(messages);
  const lic = await FBX_getLicense();
  const limited = FBX_PREMIUM_ENABLED && !FBX_licActive(lic) && all.length > FBX_FREE_LIMIT;
  DATA = { meta: meta || { names: {} }, messages: limited ? all.slice(-FBX_FREE_LIMIT) : all, mediaMeta, urls, total: all.length, limited, lic };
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
      if (!a.mediaKey) return `<span class="file">🖼 ${esc(t('v_photoOff'))}</span>`;
      return media ? `<img class="${a.kind === 'sticker' ? 'sticker' : 'photo'}" src="${media.url}" data-size="${media.size || 0}" alt="${esc(a.alt || a.label || a.kind)}" decoding="async">`
        : `<span class="missing">🖼 ${a.kind} (${esc(t('v_notFound'))})</span>`;
    case 'audio':
      if (!a.mediaKey) return `<span class="file">🎤 ${dur(a.durationMs)} · ${esc(t('v_voiceOff'))}</span>`;
      return media ? `<audio controls preload="none" src="${media.url}"></audio>${label(`🎤 voice ${dur(a.durationMs)} · ${file}`)}<span class="no-print file">🎤 ${dur(a.durationMs)}</span>`
        : `<span class="missing">🎤 voice ${dur(a.durationMs)} (${esc(t('v_notFound'))})</span>`;
    case 'video':
      return media ? `<video controls preload="metadata" src="${media.url}"></video>${label(`🎬 video ${dur(a.durationMs)} · ${file}`)}`
        : `<span class="missing">🎬 video ${dur(a.durationMs)} (${esc(t('v_notFound'))})</span>`;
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
  // যেগুলোর reply আছে → PDF-এ লাফের জায়গা (named destination) লাগবে
  const targets = new Set();
  for (const m of messages) { const t = m.reply && seqOf.get(m.reply.messageId); if (t) targets.add(t); }
  OUTLINE = [];
  const chunks = [];
  let inChunk = 0;
  const missingList = [];
  const avatarHtml = (id, name) => {
    const u = DATA.urls['avatar_' + id];
    return u ? `<img class="av" src="${u.url}" alt="">` : `<span class="av ini">${esc((name || '?').trim().charAt(0).toUpperCase())}</span>`;
  };
  const sameGroup = (a, b) => a && b && a.type !== 'system' && b.type !== 'system' && a.senderId === b.senderId &&
    Math.abs((b.timestampMs || 0) - (a.timestampMs || 0)) <= 10 * 60000 &&
    dayKey(new Date(a.timestampMs || 0)) === dayKey(new Date(b.timestampMs || 0));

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
      if (a.mediaKey && !DATA.urls[a.mediaKey]) { missing++; missingList.push({ seq: messages.indexOf(m) + 1, kind: a.kind, t: m.timestampMs, who: m.isSelf ? 'You' : (m.senderName || nameOf(m.senderId) || '') }); }
    }
  }
  const timed = messages.filter((m) => m.timestampMs);
  const first = timed[0], last = timed[timed.length - 1];
  const title = [...people.values()].filter((p) => p.name !== 'You').map((p) => p.name).join(', ') || 'Chat';
  document.title = 'Chat — ' + title;
  $('tbTitle').textContent = title;
  let out = [];
  // ---- cover (premium): অংশগ্রহণকারীর ছবি, বড় সংখ্যা, সময়কাল
  const others = [...people.entries()].filter(([, p]) => p.name !== 'You');
  const avatars = others.slice(0, 4).map(([id, p]) => {
    const u = DATA.urls['avatar_' + id];
    return u ? `<img class="cv-av" src="${u.url}" alt="">` : `<span class="cv-av ini">${esc((p.name || '?').trim().charAt(0).toUpperCase())}</span>`;
  }).join('') + `<span class="cv-av me">Y</span>`;
  const days = first && last ? Math.max(1, Math.round((new Date(dayKey(new Date(last.timestampMs))) - new Date(dayKey(new Date(first.timestampMs)))) / 86400000) + 1) : 0;
  const dOnly = (ms) => (ms ? new Date(ms).toLocaleDateString(FBX_LANG === 'en' ? 'en-GB' : 'bn-BD', { day: 'numeric', month: 'long', year: 'numeric' }) : '–');
  const tile = (n, label, cls) => `<div class="cv-tile ${cls}"><b>${Number(n).toLocaleString()}</b><span>${esc(label)}</span></div>`;
  out.push(`<section class="cover">
    <div class="cv-top">
      <div class="cv-avs">${avatars}</div>
      <div class="cv-kicker">${esc(t('c_sub'))}</div>
      <h1>${esc(title)}</h1>
      <div class="cv-people">${[...people.values()].map((p) => `<span>${esc(p.name)} <i>${p.n.toLocaleString()}</i></span>`).join('')}</div>
    </div>
    <div class="cv-tiles">
      ${tile(messages.length, t('c_messages'), 't1')}${tile(images, t('c_photos'), 't2')}${tile(voices, t('c_voice'), 't3')}${tile(videos, t('c_video'), 't4')}
    </div>
    <div class="cv-period">
      <div><span>${esc(t('c_from'))}</span><b>${esc(dOnly(first && first.timestampMs))}</b></div>
      <div class="cv-line"><i>${esc(t('c_days', { n: days.toLocaleString() }))}</i></div>
      <div><span>${esc(t('c_to'))}</span><b>${esc(dOnly(last && last.timestampMs))}</b></div>
    </div>
    ${DATA.limited ? `<div class="cv-free">${esc(t('pr_cover', { n: messages.length.toLocaleString(), total: DATA.total.toLocaleString() }))}</div>` : ''}
    ${missing ? `<div class="cv-note">${esc(t('c_missing'))}: ${missing} · <a class="anc" href="#missing-media">↓</a></div>` : ''}
    <div class="cv-foot">${esc(t('c_made', { time: fullTime(Date.now()), v: chrome.runtime.getManifest().version }))}<br>${esc(t('c_search'))}</div>
  </section>`);

  // ---- messages
  let lastMonth = null, lastDay = null, prev = null;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const seq = i + 1;
    if (m.timestampMs) {
      const d = new Date(m.timestampMs);
      const mk = `${d.getFullYear()}-${d.getMonth()}`;
      const dk = dayKey(d);
      // নতুন দিনে, আর যথেষ্ট message জমলে → নতুন ভাগ
      if (dk !== lastDay && inChunk >= CHUNK) { chunks.push(out.join('')); out = []; inChunk = 0; }
      if (mk !== lastMonth) {
        out.push(`<h2 class="month" id="mon-${mk}"><a class="anc" href="#mon-${mk}">${esc(monthName(d))}</a></h2>`);
        OUTLINE.push({ level: 1, title: monthName(d), id: `mon-${mk}` });
        lastMonth = mk; lastDay = null;
      }
      if (dk !== lastDay) {
        out.push(`<h3 class="day" id="day-${dk}"><a class="anc" href="#day-${dk}">${esc(dayName(d))}<span class="tz">${esc(tzLabel(d))}</span></a></h3>`);
        OUTLINE.push({ level: 2, title: dayName(d), id: `day-${dk}` });
        lastDay = dk; prev = null;
      }
    }
    inChunk++;
    if (m.type === 'system') {
      out.push(`<div class="system" id="m${seq}">#${seq.toLocaleString()} · ${esc(m.text || '')}</div>`);
      prev = null;
      continue;
    }
    const me = m.isSelf || (meta.selfId && m.senderId === meta.selfId);
    const who = me ? 'You' : (m.senderName || nameOf(m.senderId) || 'Unknown');
    const newGroup = !prev || !sameGroup(prev, m);
    const lastOfGroup = !sameGroup(m, messages[i + 1]);
    const parts = [];
    if (newGroup) parts.push(`<div class="who">${esc(who)}</div>`);
    if (m.reply) {
      const rs = seqOf.get(m.reply.messageId);
      const rname = m.reply.toName || nameOf(m.reply.toUserId) || '';
      const txt = (m.reply.text || (m.reply.textWasEncrypted ? '[লেখা পাওয়া যায়নি: পুরোনো message, এই export-এ নেই]' : m.reply.attachmentType ? '[attachment]' : '…')).slice(0, 300);
      parts.push(`<div class="reply">↩ ${esc(rname)}: ${rs ? `<a class="rl" data-t="${rs}" href="#m${rs}">${esc(txt)} (#${rs.toLocaleString()})</a>` : esc(txt)}</div>`);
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
    const seqHtml = targets.has(seq) ? `<a class="anc" href="#m${seq}">#${seq.toLocaleString()}</a>` : `#${seq.toLocaleString()}`;
    parts.push(`<div class="meta"><span class="seq">${seqHtml}</span><span class="tm" title="${esc(fullTime(m.timestampMs))}">${m.timestampMs ? esc(clockTime(m.timestampMs)) : ''}</span>${flags.map((f) => `<span class="flag">${esc(f)}</span>`).join('')}</div>`);
    const av = me ? '' : `<div class="avcol">${lastOfGroup ? avatarHtml(m.senderId, who) : ''}</div>`;
    out.push(`<div class="msg${me ? ' me' : ''}" id="m${seq}" data-q="${esc(((m.text || '') + ' ' + who).toLowerCase())}">${av}<div class="body">${parts.join('')}</div></div>`);
    prev = m;
  }
  if (missingList.length) {
    out.push(`<section class="appendix"><h2 class="month" id="missing-media"><a class="anc" href="#missing-media">${t('m_missingTitle')} (${missingList.length})</a></h2>
      <p class="sub">${esc(t('m_missingSub'))}</p>
      <table><tr><th>#</th><th>${esc(t('m_time'))}</th><th>${esc(t('m_who'))}</th><th>${esc(t('m_kind'))}</th></tr>${missingList.map((x) =>
        `<tr><td><a class="rl" data-t="${x.seq}" href="#m${x.seq}">#${x.seq.toLocaleString()}</a></td><td>${esc(fullTime(x.t))}</td><td>${esc(x.who)}</td><td>${esc(x.kind)}</td></tr>`).join('')}</table></section>`);
    OUTLINE.push({ level: 1, title: `${t('m_missingTitle')} (${missingList.length})`, id: 'missing-media' });
  }
  chunks.push(out.join(''));
  $('chat').innerHTML = freeBarHtml() + chunks.map((h, k) => `<section class="chunk" data-k="${k}">${h}</section>`).join('');
  bindFreeBar();
  applyOpts();
}

// Free সংস্করণে উপরে বার্তা: কতগুলো দেখাচ্ছে + Premium নেওয়া + key দিয়ে চালু করা (print-এ আসে না)
function freeBarHtml() {
  if (!DATA.limited) return '';
  return `<div id="freeBar" class="free-bar no-print">
    <div class="fb-text"><b>${esc(t('pr_bar', { n: DATA.messages.length.toLocaleString(), total: DATA.total.toLocaleString() }))}</b><span>${esc(DATA.lic && DATA.lic.expired ? t('pr_expired', { x: DATA.lic.x }) : t('pr_bar2'))}</span><span class="fb-plans">${esc(t('pr_plans'))}</span></div>
    <div class="fb-cta"><a class="fb-buy" href="${FBX_BUY_URL}" target="_blank" rel="noopener">${esc(t('pr_buy'))}</a>
      <div class="fb-mail">${esc(t('pr_mail'))} <b>${esc(FBX_SUPPORT_EMAIL)}</b> <button id="mailCopy">${esc(t('pr_copy'))}</button></div></div>
    <div class="fb-key"><input id="licKey" type="text" spellcheck="false" autocomplete="off" placeholder="${esc(t('pr_key_ph'))}"><button id="licGo">${esc(t('pr_activate'))}</button></div>
    <div id="licMsg" class="fb-msg"></div>
  </div>`;
}
function bindFreeBar() {
  if (!$('licGo')) return;
  $('mailCopy').onclick = async () => { try { await navigator.clipboard.writeText(FBX_SUPPORT_EMAIL); $('mailCopy').textContent = t('pr_copied'); setTimeout(() => { $('mailCopy').textContent = t('pr_copy'); }, 1500); } catch { /* */ } };
  const go = async () => {
    const p = await FBX_setLicense($('licKey').value);
    $('licMsg').textContent = !p ? t('pr_bad') : p.expired ? t('pr_expired', { x: p.x }) : t('pr_ok_until', { x: p.x || '∞' });
    $('licMsg').className = 'fb-msg ' + (p && p.ok ? 'ok' : 'bad');
    if (p && p.ok) setTimeout(() => location.reload(), 900);
  };
  $('licGo').onclick = go;
  $('licKey').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

function applyOpts() {
  document.body.classList.toggle('hide-images', !$('optImages').checked);
  crossCheckOpts();
}

// option-গুলোর মধ্যে মিল যাচাই: যা এই chat-এ কোনো কাজ করবে না তা বন্ধ দেখাও (কারণ tooltip-এ)
//  - কোনো voice/video জমা নেই → "voice/video PDF-এর ভেতরে" অকেজো (chat.json তখনও যায়, তাই শুধু জানানো)
//  - ছবি দেখানো বন্ধ → "PDF হালকা" অকেজো
function crossCheckOpts() {
  if (!DATA) return;
  const av = Object.values(DATA.urls).filter((u) => /^(audio|video)\//.test(u.mime || '')).length;
  $('optAttach').parentElement.title = av ? t('v_attach_t') : t('v_attach_none');
  const imgsOn = $('optImages').checked;
  $('optCompress').disabled = !imgsOn;
  $('optCompress').parentElement.title = imgsOn ? t('v_compress_t') : t('v_compress_off');
}

// ---- খোঁজা
let hits = [], hitAt = -1;
$('search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const q = $('search').value.trim().toLowerCase();
  document.querySelectorAll('.hit').forEach((n) => n.classList.remove('hit'));
  if (!q) { $('searchInfo').textContent = ''; return; }
  if (!hits.q || hits.q !== q) { hits = [...document.querySelectorAll('.msg')].filter((n) => n.dataset.q.includes(q)); hits.q = q; hitAt = -1; }
  if (!hits.length) { $('searchInfo').textContent = t('v_notFound'); return; }
  hitAt = (hitAt + 1) % hits.length;
  const n = hits[hitAt];
  n.classList.add('hit');
  n.scrollIntoView({ block: 'center' });
  $('searchInfo').textContent = `${hitAt + 1}/${hits.length}`;
});
// option মনে রাখা (lib/settings.js)
const VIEW_OPTS = { optImages: 'viewImages', optAttach: 'viewAttach', optCompress: 'viewCompress' };
for (const [id, key] of Object.entries(VIEW_OPTS)) {
  $(id).onchange = async () => { await FBX_patchSettings({ [key]: $(id).checked }); applyOpts(); };
}

// ---- PDF: viewer/pdf.js (ভাগে ভাগে print → জোড়া → bookmark, link, page নম্বর, attachment)
$('makePdf').onclick = () => FBX_makePdf();

(async () => {
  await FBX_loadLang();
  const st = await FBX_getSettings();
  for (const [id, key] of Object.entries(VIEW_OPTS)) $(id).checked = st[key];
  FBX_applyI18n();
  applyOpts(); // i18n-এর পরে, যাতে cross-check-এর tooltip থাকে
  for (const b of document.querySelectorAll('.lang button')) {
    b.onclick = async () => { await FBX_setLang(b.dataset.lang); FBX_applyI18n(); if (DATA) render(); };
  }
})();

load().catch((e) => { $('chat').innerHTML = `<p class="loading">লোড করা যায়নি: ${esc(e && e.message || e)}</p>`; });
