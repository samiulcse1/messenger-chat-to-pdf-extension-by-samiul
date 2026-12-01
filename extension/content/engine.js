// MAIN world capture engine (v0.3)।
// Probe আর v0.2-র প্রথম আসল run থেকে যা যাচাই হয়েছে:
//  - row = [data-scope="messages_table"], scroller = ডানের pane (flex-direction: column)
//  - DOM-এ __reactFiber$ নেই → root-এর __reactContainer$ থেকে fiber tree walk করে element→fiber map
//  - row-এর fiber থেকে উপরে উঠে props.message (messageId সহ); সংখ্যা = Lightspeed int64 [high, low]
//  - aria-label = "At <time>, <Sender|You>: <text>" → sender-এর নাম
//  - row-এর নিচের component props-এ: `attachments` [{attachmentType, attachmentFbid, filesize,
//    playableDurationMs, previewWidth/Height…}] আর `reactions` [{actorId, reaction, reactionCreationTimestampMs}]
//    (v0.2 run: type 2 = ছবি/ভিডিও, 5 = voice, 7 = xma/share; displayedContentTypes 1 text, 2 media, 4 audio, 1024 xma)
//  - E2EE media = page-এর blob: URL, আর ছবি lazy-load হয় (screen-এ না এলে DOM-এ src থাকে না)
//  - FB নিজে row virtualize করে → প্রতি batch-এর পরেই data তুলে নিতে হয়, messageId দিয়ে গোনা হয়
//  - top-এ আটকে থাকলে scroll event হয় না → আগে নামিয়ে তারপর top (12s stall fix)
(() => {
  if (window.__FBX_ENGINE__) return;
  window.__FBX_ENGINE__ = true;

  const TAG = 'FBX_EXT_v1';
  const VERSION = '0.12.1';
  const ROW_SEL = '[data-scope="messages_table"]';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const post = (type, payload) => window.postMessage({ tag: TAG, dir: 'up', type, payload }, '*');

  // ------------------------------------------------------------ hooks (document_start-এ বসে)
  // FB decrypt করা media-র Blob বানিয়ে URL.createObjectURL দেয় → আমরা Blob-টা হাতে রাখি,
  // যাতে URL revoke হলেও পড়া যায়, আর voice play করলে নতুন audio blob চেনা যায়।
  const blobs = new Map(); // url → Blob (শেষ 150টা)
  const blobListeners = new Set();
  try {
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = function (obj) {
      const url = origCreate.apply(this, arguments);
      try {
        if (obj instanceof Blob) {
          blobs.set(url, obj);
          if (blobs.size > 150) blobs.delete(blobs.keys().next().value);
          for (const l of blobListeners) l(url, obj);
        }
      } catch { /* */ }
      return url;
    };
  } catch { /* */ }
  // voice ধরার সময় শব্দ যেন না হয়
  let muteMedia = false;
  let lastPlayed = null;
  try {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (muteMedia) { this.muted = true; lastPlayed = this; }
      return origPlay.apply(this, arguments);
    };
  } catch { /* */ }

  // ------------------------------------------------------------ int64
  const TWO32 = 4294967296;
  const isPair = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number';
  function i64(v) {
    if (isPair(v)) return v[0] * TWO32 + (v[1] >>> 0);
    if (typeof v === 'bigint') return Number(v);
    if (typeof v === 'string' && /^-?\d{1,15}$/.test(v)) return Number(v);
    return v;
  }
  // ID-র জন্য string (2^53-এর বেশি হলে number-এ precision হারায়)
  function i64s(v) {
    if (v == null || v === '') return null;
    if (isPair(v)) return ((BigInt(v[0]) << 32n) + BigInt(v[1] >>> 0)).toString();
    return String(v);
  }
  const isoOf = (ms) => (typeof ms === 'number' && ms > 1e11 && ms < 4e12 ? new Date(ms).toISOString() : null);
  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // ------------------------------------------------------------ fiber map
  let fiberMap = new WeakMap();
  let containers = [];
  function findContainers() {
    containers = [...document.querySelectorAll('*')].filter((n) =>
      Object.getOwnPropertyNames(n).some((k) => k.startsWith('__reactContainer$')));
  }
  function buildFiberMap(maxFibers = 800000) {
    if (!containers.length || containers.some((c) => !c.isConnected)) findContainers();
    fiberMap = new WeakMap();
    let visited = 0;
    for (const c of containers) {
      const key = Object.getOwnPropertyNames(c).find((k) => k.startsWith('__reactContainer$'));
      let root = key && c[key];
      if (root && root.current) root = root.current;
      const stack = root ? [root] : [];
      while (stack.length && visited < maxFibers) {
        const f = stack.pop();
        visited++;
        if (f.stateNode && f.stateNode.nodeType === 1) fiberMap.set(f.stateNode, f);
        if (f.sibling) stack.push(f.sibling);
        if (f.child) stack.push(f.child);
      }
    }
    return visited;
  }
  function fiberOf(el) {
    for (let n = el, i = 0; n && i < 6; n = n.parentElement, i++) {
      for (const k of Object.getOwnPropertyNames(n)) {
        if (k.startsWith('__reactFiber$')) return n[k];
      }
      const f = fiberMap.get(n);
      if (f) return f;
    }
    return null;
  }
  function messageOf(row) {
    const starts = [row.querySelector('[dir="auto"]'), row.querySelector('img'), row.lastElementChild, row];
    for (const s of starts) {
      let f = s && fiberOf(s);
      for (let i = 0; f && i < 60; i++, f = f.return) {
        const p = f.memoizedProps;
        if (p && p.message && typeof p.message === 'object' && 'messageId' in p.message) return p.message;
      }
    }
    return null;
  }

  // ------------------------------------------------------------ aria-label
  // "At Monday 23:07, Sender: text" — time অংশে ", " থাকলেও কাজ করে, কারণ sender-এর পরে ": " লাগে
  const ARIA_RE = /^At (.+?), ([^,:\n]{1,100}?): ([\s\S]*)$/;
  // text ছাড়া message: "At 27 October 2026, 23:07, Name" (v0.2 run-এ দেখা)
  const ARIA_NOTEXT_RE = /^At (.+?\d{1,2}:\d{2}), ([^,:\n]{1,100})$/;
  function ariaOf(row) {
    const a = row.getAttribute('aria-label') ||
      (row.querySelector('[aria-label^="At "]') || {}).getAttribute?.('aria-label') || null;
    if (!a) return { raw: null };
    let m = ARIA_RE.exec(a);
    if (m) return { raw: a, time: m[1], sender: m[2], text: m[3] };
    m = ARIA_NOTEXT_RE.exec(a);
    return m ? { raw: a, time: m[1], sender: m[2], text: null } : { raw: a };
  }

  function selfIdFromCookie() {
    const m = /(?:^|;\s*)c_user=(\d+)/.exec(document.cookie);
    return m ? m[1] : null;
  }

  // message object-এর সব primitive/int64 field (পরে analysis-এর জন্য; object/function বাদ)
  function rawOf(m) {
    const out = {};
    for (const k of Object.keys(m)) {
      const v = m[k];
      if (v == null || typeof v === 'string' || typeof v === 'boolean') out[k] = v;
      else if (typeof v === 'number') out[k] = v;
      else if (isPair(v)) {
        const n = i64(v);
        out[k] = Number.isSafeInteger(n) ? n : i64s(v);
      } else if (typeof v === 'bigint') out[k] = v.toString();
    }
    return out;
  }

  // ------------------------------------------------------------ fiber: attachments + reactions
  // row-এর নিচের fiber-গুলোর props-এ প্রথম `attachments` (attachmentType সহ) আর `reactions` (actorId সহ) array
  function fiberData(row) {
    const top = fiberOf(row);
    const out = { atts: null, reacts: null, xma: [] };
    if (!top) return out;
    const stack = top.child ? [top.child] : [];
    let visited = 0;
    while (stack.length && visited < 3000) {
      const f = stack.pop();
      visited++;
      const p = f.memoizedProps;
      if (p && typeof p === 'object' && typeof f.type !== 'string') {
        if (!out.atts && Array.isArray(p.attachments) && p.attachments.length && p.attachments[0] && 'attachmentType' in p.attachments[0]) out.atts = p.attachments;
        if (!out.reacts && Array.isArray(p.reactions) && p.reactions.length && p.reactions[0] && 'actorId' in p.reactions[0]) out.reacts = p.reactions;
        if (p.attachment && typeof p.attachment === 'object' && 'attachmentType' in p.attachment && out.xma.length < 4 && !out.xma.includes(p.attachment)) out.xma.push(p.attachment);
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    return out;
  }

  const FB_KIND = { 1: 'sticker', 2: 'media', 4: 'video', 5: 'audio', 7: 'xma' }; // 4 = video (v0.3.4 run: playableUrl video/mp4, dashManifest)
  // attachment object-এর সব primitive field (decode করা); বড় string ছাঁটা
  function plain(o) {
    const out = {};
    for (const k of Object.keys(o || {})) {
      const v = o[k];
      if (v == null || typeof v === 'boolean') out[k] = v;
      else if (typeof v === 'number') out[k] = v;
      else if (typeof v === 'string') out[k] = v.length > 2000 ? v.slice(0, 2000) : v;
      else if (isPair(v)) { const n = i64(v); out[k] = Number.isSafeInteger(n) ? n : i64s(v); }
    }
    return out;
  }
  function attFromFiber(a) {
    const p = plain(a);
    const t = i64(a.attachmentType);
    const dur = i64(a.playableDurationMs) || null;
    return {
      kind: FB_KIND[t] || 'type' + t,
      fbType: t,
      fbid: p.attachmentFbid ?? null,
      index: i64(a.attachmentIndex) ?? null,
      filesize: i64(a.filesize) || null,
      durationMs: dur,
      width: i64(a.previewWidthLarge) || i64(a.previewWidth) || null,
      height: i64(a.previewHeightLarge) || i64(a.previewHeight) || null,
      isHd: !!a.isHd,
      title: p.titleText || p.title || p.xmaTitle || p.headerTitle || null,
      subtitle: p.subtitleText || p.subtitle || null,
      description: p.descriptionText || null,
      label: p.accessibilitySummaryText || null,
      url: p.actionUrl || p.playableUrl || p.previewUrl || p.url || null,
      // non-E2EE chat-এ FB সরাসরি file-এর link দেয় (playable = মূল, preview = ছোট)
      fileUrl: /^https:/.test(p.playableUrl || '') ? p.playableUrl : /^https:/.test(p.previewUrl || '') ? p.previewUrl : null,
      filename: p.filename || p.fileName || null,
      mime: p.mimeType || p.mimetype || null,
      src: null,
      fb: p, // সব field (পরে PDF/analysis-এ কাজে লাগবে)
    };
  }

  // ------------------------------------------------------------ DOM media
  function unwrapLink(href) {
    try {
      const u = new URL(href, location.href);
      if (/^l\.facebook\.com$|^lm\.facebook\.com$/.test(u.hostname) && u.searchParams.get('u')) return u.searchParams.get('u');
      return u.href;
    } catch { return href; }
  }
  // blob: ছবি = সবসময় attachment। https ছবি = avatar/emoji হতে পারে (v0.3 run: 100x100 avatar, alt = নাম,
  // screen-এ ~28px) → শুধু screen-এ বড় (>=100px) বা sticker/gif হলে নেওয়া।
  function domMedia(row, senderName) {
    const media = [];
    const links = [];
    const seen = new Set();
    const add = (a) => { if (!a.src || seen.has(a.src)) return; seen.add(a.src); media.push(a); };
    for (const im of row.querySelectorAll('img')) {
      const src = im.currentSrc || im.src;
      if (!src) continue;
      const r = im.getBoundingClientRect();
      const alt = im.alt || im.getAttribute('aria-label') || null;
      if (src.startsWith('data:')) {
        // E2EE-তে chat-এর ছোট ছবি data: URL হতে পারে (v0.3.1 run)। ছোট placeholder/emoji বাদ।
        if (Math.max(r.width, r.height) < 100 || src.length < 3000) continue;
        add({ kind: 'image', src, preview: true, width: im.naturalWidth || Math.round(r.width) || null, height: im.naturalHeight || Math.round(r.height) || null, alt });
        continue;
      }
      if (!src.startsWith('blob:')) {
        const stickerish = /sticker|gif/i.test(alt || '');
        if (!stickerish && Math.max(r.width, r.height) < 100) continue;
        if (alt && senderName && alt.trim() === senderName.trim()) continue; // avatar
        if (im.closest('a[href^="/"]') && !stickerish && Math.max(r.width, r.height) < 160) continue; // profile link-এর ভেতরের ছবি
      }
      const kind = /sticker/i.test(alt || '') ? 'sticker' : /\.gif(\?|$)|giphy|tenor/i.test(src) ? 'gif' : 'image';
      add({ kind, src, width: im.naturalWidth || Math.round(r.width) || null, height: im.naturalHeight || Math.round(r.height) || null, alt });
    }
    for (const im of row.querySelectorAll('image')) {
      const src = (im.href && im.href.baseVal) || im.getAttribute('href') || im.getAttribute('xlink:href');
      if (src && src.startsWith('blob:')) add({ kind: 'image', src, width: null, height: null, alt: null });
    }
    for (const v of row.querySelectorAll('video')) {
      add({
        kind: 'video', src: v.currentSrc || v.src || null, poster: v.poster || null,
        durationMs: Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : null,
        width: v.videoWidth || null, height: v.videoHeight || null,
      });
    }
    for (const a of row.querySelectorAll('audio')) {
      add({ kind: 'audio', src: a.currentSrc || a.src || null, durationMs: Number.isFinite(a.duration) ? Math.round(a.duration * 1000) : null });
    }
    for (const el of row.querySelectorAll('[style*="background-image"]')) {
      const m = /url\(["']?([^"')]+)["']?\)/.exec(el.style.backgroundImage || '');
      if (!m) continue;
      const r = el.getBoundingClientRect();
      if (m[1].startsWith('data:') && (Math.max(r.width, r.height) < 100 || m[1].length < 3000)) continue;
      if (!m[1].startsWith('blob:') && Math.max(r.width, r.height) < 60) continue;
      const label = el.getAttribute('aria-label') || el.closest('[aria-label]')?.getAttribute('aria-label') || null;
      add({ kind: /sticker/i.test(label || '') ? 'sticker' : 'image', src: m[1], width: Math.round(r.width) || null, height: Math.round(r.height) || null, alt: label });
    }
    for (const a of row.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#') || /^\/(messages|[^/]+\/?$)/.test(href)) continue; // profile/নিজের link বাদ
      const h = unwrapLink(href);
      if (links.some((l) => l.href === h)) continue;
      links.push({ kind: 'link', href: h, text: (a.innerText || '').trim().slice(0, 300) || null });
    }
    return { media, links };
  }
  const REACT_RE = /reaction|react with|প্রতিক্রিয়া/i;
  function domReactionLabels(row) {
    const s = new Set();
    for (const el of row.querySelectorAll('[aria-label]')) {
      const l = el.getAttribute('aria-label');
      if (l && REACT_RE.test(l) && !/^React with/i.test(l) && l.length < 300) s.add(l);
    }
    return [...s];
  }

  // fiber attachment + DOM media মেলানো (একই ক্রমে)
  function buildAttachments(row, fd, senderName) {
    const { media, links } = domMedia(row, senderName);
    const atts = [];
    const fiberAtts = (fd.atts || []).map(attFromFiber);
    const pool = media.slice();
    for (const a of fiberAtts) {
      if (['media', 'audio', 'video', 'sticker'].includes(a.kind)) {
        // DOM-এর একই ধরনের media-র সঙ্গে জোড়া (নাহলে একই video দুবার গোনা হয়)
        const want = { audio: ['audio'], video: ['video'], sticker: ['sticker', 'image', 'gif'] }[a.kind] || ['image', 'video', 'gif', 'sticker'];
        const i = pool.findIndex((m) => want.includes(m.kind));
        if (i >= 0) {
          const m = pool.splice(i, 1)[0];
          a.src = m.src;
          if (a.kind === 'media') a.kind = m.kind;
          if (m.poster) a.poster = m.poster;
          if (!a.durationMs && m.durationMs) a.durationMs = m.durationMs;
          if (m.alt) a.alt = m.alt;
        } else if (a.kind === 'media') {
          a.kind = (a.durationMs || 0) > 0 ? 'video' : 'image'; // এখনো load হয়নি
        }
      }
      if (a.fileUrl && a.kind !== 'xma' && (!a.src || !/^(blob|data):/.test(a.src))) {
        if (a.src && a.src !== a.fileUrl) a.previewSrc = a.src;
        a.src = a.fileUrl;
      }
      delete a.fileUrl;
      atts.push(a);
    }
    for (const x of fd.xma) {
      if (!(fd.atts || []).includes(x) && !fiberAtts.some((a) => a.kind === 'xma')) {
        const a = attFromFiber(x);
        a.kind = 'xma';
        atts.push(a);
      }
    }
    for (const m of pool) atts.push(m); // fiber-এ নেই কিন্তু DOM-এ আছে (sticker/gif ইত্যাদি)
    const xma = atts.find((a) => a.kind === 'xma');
    if (xma && !xma.title) xma.text = (row.innerText || '').trim().slice(0, 600) || null;
    for (const l of links) {
      if (xma && !xma.url) { xma.url = l.href; continue; }
      atts.push(l);
    }
    return atts;
  }

  function reactionsOf(fd) {
    return (fd.reacts || []).map((r) => ({
      emoji: r.reaction ?? null,
      byId: i64s(r.actorId),
      timestampMs: i64(r.reactionCreationTimestampMs) || i64(r.timestampMs) || null,
      time: isoOf(i64(r.reactionCreationTimestampMs) || i64(r.timestampMs)),
    }));
  }

  const MEDIA_KINDS = ['image', 'video', 'gif', 'sticker', 'audio'];
  // src নেই, বা শুধু data: preview (E2EE-র ছোট ছবি) → পূর্ণ file আনার চেষ্টা দরকার
  // src নেই → আনার চেষ্টা দরকার। (v0.3.6 E2EE run: data: ছবির size = filesize হুবহু, অর্থাৎ পূর্ণ ছবি)
  const needsFull = (a) => MEDIA_KINDS.includes(a.kind) && !a.src && (a.kind !== 'audio' || state.fetchVoice) && (a.kind === 'audio' || state.fetchPhotos);
  function typeOf(rec) {
    if (rec.isUnsent) return 'unsent';
    const k = rec.attachments.map((a) => a.kind);
    if (k.includes('audio')) return 'voice';
    if (k.includes('video')) return 'video';
    if (k.includes('sticker')) return 'sticker';
    if (k.includes('gif')) return 'gif';
    if (k.includes('image')) return 'image';
    if (k.includes('xma')) return 'share';
    if (k.some((x) => x === 'link')) return 'link';
    if (rec.attachments.length) return 'file';
    return 'text';
  }

  // ------------------------------------------------------------ text
  // E2EE chat-এ (v0.5 run) props.message.text কখনো decrypt হওয়ার আগের লেখা:
  // "<id>##<id><base64>==<id>##<id>"। তখন screen-এর লেখা (aria-label / row-এর লেখা) নেওয়া।
  const CIPHER_RE = /^\d{5,}##\d{5,}[A-Za-z0-9+/=]{16,}\d{5,}##\d{5,}$/;
  function domText(row) {
    const parts = [...row.querySelectorAll('[dir="auto"]')].map((e) => (e.innerText || '').trim()).filter(Boolean);
    return parts.length ? parts.join('\n') : null;
  }
  function textOf(m, aria, row) {
    const t = typeof m.text === 'string' ? m.text : null;
    if (t && !CIPHER_RE.test(t)) return t;
    if (aria.text != null && !CIPHER_RE.test(aria.text)) return aria.text;
    if (t && CIPHER_RE.test(t)) { const d = domText(row); if (d && !CIPHER_RE.test(d)) return d; }
    return t === '' ? '' : (t && CIPHER_RE.test(t) ? null : t);
  }

  // ------------------------------------------------------------ normalize
  // FB-এর নিজের notice যেগুলো message object হিসেবে আসে (sender = "a participant") — মানুষ নয়, system row।
  // শর্ত: (sender সাধারণ নাম "a participant") অথবা (পুরো লেখাটাই চেনা notice-বাক্য) — যাতে কেউ নিজে
  // "end-to-end encrypted" লিখলে সেটা ভুল করে system না হয়।
  const NOTICE_RE = /^(new )?messages and calls are secured with end-to-end encryption|^only people in this chat can read|এন্ড-টু-এন্ড এনক্রিপশন/i;
  const GENERIC_SENDER_RE = /^a participant$/i;
  function isFbNotice(rec) {
    const txt = String(rec.text || '').trim();
    const generic = GENERIC_SENDER_RE.test(String(rec.senderName || '').trim());
    return (generic && !rec.attachments.length) || (!rec.isSelf && NOTICE_RE.test(txt));
  }
  function normalize(m, row, thread) {
    const ts = i64(m.timestampMs);
    const aria = ariaOf(row);
    const senderId = i64s(m.senderId);
    const isSelf = aria.sender === 'You' || (state.selfId && senderId === state.selfId) || false;
    const replyId = m.replySourceId ? String(m.replySourceId) : null;
    const editCount = i64(m.editCount) || 0;
    const unsentTs = i64(m.unsentTimestampMs);
    const fd = fiberData(row);
    const rec = {
      id: String(m.messageId),
      thread,
      threadKey: i64s(m.threadKey),
      timestampMs: typeof ts === 'number' ? ts : null,
      time: isoOf(ts),
      senderId,
      senderName: isSelf ? null : (aria.sender || null),
      isSelf,
      text: textOf(m, aria, row),
      isUnsent: !!m.isUnsent,
      unsentTimestampMs: unsentTs || null,
      editCount,
      isEdited: editCount > 0,
      isForwarded: !!m.isForwarded,
      textHasLinks: !!m.textHasLinks,
      reply: replyId ? {
        messageId: replyId,
        text: m.replyMessageText ?? m.replySnippet ?? null,
        toUserId: i64s(m.replyToUserId),
        sourceTimestampMs: i64(m.replySourceTimestampMs) || null,
        sourceTime: isoOf(i64(m.replySourceTimestampMs)),
        type: i64(m.replyType) ?? null,
        attachmentType: m.replyAttachmentType ?? null,
        attachmentId: m.replyAttachmentId != null ? i64s(m.replyAttachmentId) : null,
      } : null,
      sendStatus: i64(m.sendStatus) ?? null,
      displayedContentTypes: i64(m.displayedContentTypes) ?? null,
      messageRenderingType: i64(m.messageRenderingType) ?? null,
      sortKey: [i64s(m.primarySortKey), i64s(m.secondarySortKey)],
      attachments: [],
      reactions: [],
      aria: aria.raw,
      captureSource: 'fiber',
      raw: rawOf(m),
      capturedAt: Date.now(),
    };
    try { rec.attachments = buildAttachments(row, fd, aria.sender); } catch { rec.attachments = []; }
    rec.reactions = reactionsOf(fd);
    if (!rec.reactions.length) {
      const labels = domReactionLabels(row);
      if (labels.length) rec.reactionLabels = labels; // fiber-এ না পেলে শুধু লেখা
    }
    if (rec.isUnsent) { rec.unsentLabel = rec.text; rec.text = null; }
    rec.type = typeOf(rec);
    if (isFbNotice(rec)) { // E2EE notice ইত্যাদি: তৃতীয় 'অংশগ্রহণকারী' নয়
      rec.type = 'system'; rec.fbNotice = true; rec.noticeSender = rec.senderName; rec.senderId = null; rec.senderName = null; rec.isSelf = false; rec.reactions = [];
    }
    return rec;
  }

  // message object নেই এমন row (call log, nickname/theme বদল ইত্যাদি)
  function systemRec(row, prev) {
    const text = (row.innerText || '').trim().replace(/\n{2,}/g, '\n');
    if (!text || text.length < 2 || row.querySelector('[role="progressbar"]')) return null;
    return {
      id: 'sys_' + hash(text + '|' + (prev ? prev.id : '')),
      thread: state.thread,
      type: 'system',
      timestampMs: prev ? prev.timestampMs : null, // কাছের message-এর সময় (আনুমানিক)
      time: prev ? prev.time : null,
      timeApprox: true,
      afterMessageId: prev ? prev.id : null,
      text: text.slice(0, 800),
      aria: row.getAttribute('aria-label') || null,
      attachments: [],
      reactions: [],
      captureSource: 'dom',
      capturedAt: Date.now(),
    };
  }

  // ------------------------------------------------------------ media save
  // blob: URL (E2EE) → এখানেই পড়ে base64 করে পাঠাই (hook-এ রাখা Blob থাকলে সেটাই)।
  // https URL হলে background নিজে fetch করে (signed URL, তাই দেরি নয়)।
  const MEDIA_MAX = 40 * 1024 * 1024;
  const mediaQ = [];
  const mediaSeen = new Map(); // key → 1 (data: preview) | 2 (পূর্ণ file); ভালো copy এলে আবার save
  let mediaBusy = 0;
  function b64(buf) {
    const u8 = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function queueMedia(rec, noFetch) {
    rec.attachments.forEach((a, i) => {
      if (!MEDIA_KINDS.includes(a.kind)) return;
      if (a.kind === 'audio' && !state.fetchVoice) { a.status = 'off'; return; } // voice সংগ্রহ বন্ধ
      if (a.kind !== 'audio' && !state.fetchPhotos) { a.status = 'off'; return; } // ছবি/video সংগ্রহ বন্ধ
      const key = rec.id + '_' + i;
      a.mediaKey = key;
      if (noFetch) { a.status = 'queued'; return; } // আগের run-এ save হয়েছে
      if (!a.src && !a._blob) { a.status = 'missing'; return; }
      a.status = 'queued';
      const q = a._blob || !a.src.startsWith('data:') ? 2 : 1;
      if ((mediaSeen.get(key) || 0) >= q) return;
      mediaSeen.set(key, q);
      mediaQ.push({ key, src: a.src, blob: a._blob || null, kind: a.kind, messageId: rec.id });
    });
    for (const a of rec.attachments) { delete a._blob; if (a.src && a.src.startsWith('data:')) a.src = a.src.slice(0, 40) + '…'; } // chat.json ছোট রাখা
    pumpMedia();
  }
  function pumpMedia() {
    while (mediaBusy < 3 && mediaQ.length) {
      const job = mediaQ.shift();
      mediaBusy++;
      saveMedia(job).finally(() => {
        mediaBusy--; state.mediaDone++;
        pumpMedia();
        if (!mediaBusy && !mediaQ.length && state.status !== 'running') sendStatus(); // scroll শেষে media-র শেষ খবর
      });
    }
  }
  async function saveMedia(job) {
    const base = { key: job.key, thread: state.thread, messageId: job.messageId, kind: job.kind, src: job.src && job.src.startsWith('data:') ? job.src.slice(0, 40) + '…' : job.src };
    if (!job.blob && job.src && !/^(blob|data):/.test(job.src)) { post('mediaUrl', base); return; }
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        let blob = job.blob || blobs.get(job.src) || null;
        if (!blob && job.src.startsWith('data:')) {
          const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(job.src);
          if (!m) throw new Error('bad data url');
          if (m[2]) { post('media', { ...base, mime: m[1] || null, size: Math.floor(m[3].length * 3 / 4), b64: m[3], preview: true }); return; }
          blob = new Blob([decodeURIComponent(m[3])], { type: m[1] || 'application/octet-stream' });
        }
        if (!blob) blob = await (await fetch(job.src)).blob();
        if (blob.size > MEDIA_MAX) { post('media', { ...base, error: 'too-large', size: blob.size }); return; }
        post('media', { ...base, mime: blob.type || null, size: blob.size, b64: b64(await blob.arrayBuffer()) });
        blobs.delete(job.src);
        return;
      } catch (e) {
        lastErr = e;
        await sleep(400 * (attempt + 1));
      }
    }
    // video-র MediaSource blob বা সরিয়ে ফেলা URL পড়া যায় না
    post('media', { ...base, error: String(lastErr && lastErr.message || lastErr).slice(0, 120) });
  }

  // ------------------------------------------------------------ missing media আনা
  // ছবি: row screen-এ আনলে FB decrypt করে load করে। Voice: play চাপলে (শব্দ বন্ধ রেখে) blob আসে।
  const mediaTries = new Map(); // messageId → কতবার চেষ্টা হয়েছে
  function waitBlob(test, timeout) {
    return new Promise((res) => {
      const l = (url, blob) => { if (test(blob)) { done({ url, blob }); } };
      const t = setTimeout(() => done(null), timeout);
      function done(v) { clearTimeout(t); blobListeners.delete(l); res(v); }
      blobListeners.add(l);
    });
  }
  function playButton(row) {
    return row.querySelector('[role="button"][aria-label*="Play" i], [aria-label="Play"], [aria-label*="play voice" i], [aria-label*="বাজান"]');
  }
  async function fetchMissing(row, rec) {
    const tries = mediaTries.get(rec.id) || 0;
    if (tries >= 2) return null;
    mediaTries.set(rec.id, tries + 1);
    const missing = rec.attachments.filter(needsFull);
    if (!missing.length) return null;
    row.scrollIntoView({ block: 'center' });
    const diag = { at: Date.now(), try: tries + 1 };
    // ১) ছবি/ভিডিও: lazy-load হওয়ার জন্য অপেক্ষা
    const images = [];
    if (state.fetchPhotos && missing.some((a) => a.kind !== 'audio') && state.imageFails < 6) {
      const want = missing.filter((a) => a.kind !== 'audio');
      const got = [];
      // FB আগেই decrypt করে রাখলে: জমা blob-এর মধ্যে ঠিক filesize-এর ছবি
      for (const a of want) {
        if (!a.filesize) continue;
        for (const [url, blob] of blobs) {
          if (blob.size === a.filesize && /^image\/|^video\//.test(blob.type || '') && !got.some((g) => g.url === url)) { got.push({ url, blob }); break; }
        }
      }
      const l = (url, blob) => { if (/^image\/|^video\//.test(blob.type || '') && blob.size > 1500) got.push({ url, blob }); };
      blobListeners.add(l);
      const ok = await waitFor(() => got.length >= want.length ||
        domMedia(row).media.filter((m) => m.kind !== 'audio' && m.src.startsWith('blob:')).length >= want.length, 3000, row);
      await sleep(250); // একসঙ্গে আসা blob-গুলোও ধরা
      blobListeners.delete(l);
      // filesize মিলিয়ে ভাগ করা (না মিললে ক্রমে)
      for (const a of want) {
        if (!got.length) break;
        let best = 0;
        if (a.filesize) {
          let d0 = Infinity;
          got.forEach((g, i) => { const dd = Math.abs(g.blob.size - a.filesize); if (dd < d0) { d0 = dd; best = i; } });
        }
        const g = got.splice(best, 1)[0];
        images.push({ att: a, url: g.url, blob: g.blob });
      }
      const loaded = ok || images.length > 0;
      state.imageFails = loaded ? 0 : state.imageFails + 1;
      diag.imageLoaded = loaded;
      diag.imageBlobs = images.map((x) => ({ type: x.blob.type, size: x.blob.size, want: x.att.filesize || null }));
      if (!loaded) diag.dom = domShape(row);
    }
    // ২) voice: play চাপা
    let voice = null;
    if (state.fetchVoice && missing.some((a) => a.kind === 'audio') && state.batches >= state.voicePauseUntil) {
      const btn = playButton(row);
      diag.playButton = btn ? (btn.getAttribute('aria-label') || 'yes') : null;
      if (btn) {
        muteMedia = true; lastPlayed = null;
        const wait = waitBlob((b) => /^audio|^video\/mp4|octet/.test(b.type || '') || b.size > 2000, 6000);
        btn.click();
        voice = await wait;
        if (!voice && lastPlayed && (lastPlayed.currentSrc || lastPlayed.src)) {
          const s = lastPlayed.currentSrc || lastPlayed.src;
          voice = { url: s, blob: blobs.get(s) || null };
        }
        try { if (lastPlayed) { lastPlayed.pause(); lastPlayed.currentTime = 0; } } catch { /* */ }
        const pause = row.querySelector('[role="button"][aria-label*="Pause" i]');
        if (pause) pause.click();
        muteMedia = false;
        diag.voiceBlob = voice ? { type: voice.blob && voice.blob.type, size: voice.blob && voice.blob.size } : null;
      }
      state.voiceFails = voice ? 0 : state.voiceFails + 1;
      if (voice) state.voiceNote = '';
      if (state.voiceFails >= 4) {
        state.voiceFails = 0;
        state.voicePauseUntil = state.batches + 5;
        state.voiceNote = 'voice ধরা যাচ্ছে না, একটু পরে আবার চেষ্টা করবে (বাকি সব চলছে)';
      }
    }
    return { voice, images, diag };
  }

  // ছবি না পেলে row-এর গঠনের ছোট নমুনা (লেখা ছাড়া) — পরের fix-এর জন্য
  function domShape(row) {
    const out = [];
    const walk = (el, d) => {
      if (out.length > 80 || d > 18) return;
      const r = el.getBoundingClientRect();
      if ((r.width >= 60 && r.height >= 60) || el.tagName === 'IMG' || el.tagName === 'image') {
        const st = el.getAttribute('style') || '';
        out.push(`${d}:${el.tagName.toLowerCase()}${el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : ''} ${Math.round(r.width)}x${Math.round(r.height)}` +
          (/background-image/.test(st) ? ' bg' : '') + (el.tagName === 'IMG' ? ' src=' + String(el.currentSrc || el.src || 'none').split(':')[0] + ' ' + (el.naturalWidth || 0) + 'n' : '') +
          (el.tagName === 'CANVAS' ? ' canvas' : ''));
      }
      for (const c of el.children) walk(c, d + 1);
    };
    walk(row, 0);
    return out;
  }

  // ------------------------------------------------------------ state
  const state = {
    status: 'idle', // idle | running | done | stalled | stopped | error
    note: '',
    thread: null,
    selfId: null,
    seen: new Map(), // id → signature (শুধু বদলানোগুলো পাঠানো হয়)
    names: {}, // senderId → name
    avatars: new Set(), // যাদের profile ছবি নেওয়া হয়েছে
    batches: 0,
    mediaDone: 0,
    missingMedia: 0,
    system: 0,
    health: null,
    oldestMs: null,
    newestMs: null,
    startedAt: null,
    stop: false,
    fetchPhotos: true, // ছবি না পেলে screen-এ এনে নিশ্চিতভাবে নামানো
    fetchVoice: false, // voice: শব্দ ছাড়া play চেপে নামানো (ধীর, তাই ঐচ্ছিক)
    guard: false,          // চলার সময় beforeunload দিয়ে reload আটকানো
    resumeBeforeMs: null,  // reload-এর পর: এর চেয়ে নতুন message আগেই তোলা আছে
    resumed: 0,
    imageFails: 0,
    voiceFails: 0,
    voiceNote: '',
    voicePauseUntil: 0,
    pace: null,
  };
  function resetState() {
    state.seen.clear(); state.names = {}; state.oldestMs = state.newestMs = null; state.batches = 0;
    state.mediaDone = 0; state.missingMedia = 0; state.system = 0; state.health = null;
    mediaSeen.clear(); mediaTries.clear(); state.avatars.clear();
    state.imageFails = 0; state.voiceFails = 0; state.voiceNote = ''; state.voicePauseUntil = 0; state.voicePauseUntil = 0;
  }

  // facebook.com/messages/t/<id>, /messages/e2ee/t/<id>, messenger.com/t/<id>, /e2ee/t/<id>
  function threadFromUrl() {
    const m = /^(?:\/messages)?\/(?:e2ee\/)?t\/([^/?#]+)/.exec(location.pathname);
    return m ? m[1] : null;
  }
  const heapMB = () => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);

  function sendStatus() {
    post('status', {
      status: state.status,
      note: state.note,
      thread: state.thread,
      count: state.seen.size,
      batches: state.batches,
      mediaDone: state.mediaDone,
      mediaPending: mediaQ.length + mediaBusy,
      missingMedia: state.missingMedia,
      system: state.system,
      health: state.health,
      heapMB: heapMB(),
      oldest: isoOf(state.oldestMs),
      newest: isoOf(state.newestMs),
      startedAt: state.startedAt,
      resuming: !!state.resumeBeforeMs,
      resumed: state.resumed,
      pace: state.pace ? { speed: state.pace.speed, ...pacer.info() } : null,
      version: VERSION,
    });
  }

  function rows() { return [...document.querySelectorAll(ROW_SEL)]; }

  function sigOf(rec) {
    return [rec.text, rec.isUnsent, rec.editCount, rec.senderName, rec.reply && rec.reply.text, rec.aria,
      rec.attachments.map((a) => a.kind + (a.src ? 1 : 0)).join(','),
      rec.reactions.map((r) => r.emoji + r.byId).join('|'), (rec.reactionLabels || []).join('|')].join('\u0001');
  }

  // অন্যজনের profile ছবি (viewer/PDF-এ message-এর পাশে, Messenger-এর মতো) — প্রত্যেক sender-এর একবার।
  // avatar = row-এর ছোট (16–60px) ছবি, alt = sender-এর নাম (v0.3 run-এ দেখা)।
  function grabAvatar(row, rec) {
    let best = null;
    for (const im of row.querySelectorAll('img')) {
      const src = im.currentSrc || im.src || '';
      if (!src || src.startsWith('data:')) continue;
      const r = im.getBoundingClientRect();
      const small = r.width >= 16 && r.width <= 60 && Math.abs(r.width - r.height) < 4;
      const altMatch = rec.senderName && (im.alt || '').trim() === rec.senderName.trim();
      if (altMatch || (small && /fbcdn|scontent/.test(src))) { best = { src, altMatch }; if (altMatch) break; }
    }
    if (!best) return; // এই row-এ avatar দেখানো নেই (group-এর মাঝের message) — পরে আবার চেষ্টা
    state.avatars.add(rec.senderId);
    const key = 'avatar_' + rec.senderId;
    if (/^(blob|data):/.test(best.src)) { mediaQ.push({ key, src: best.src, kind: 'avatar', messageId: null }); pumpMedia(); }
    else post('mediaUrl', { key, thread: state.thread, messageId: null, kind: 'avatar', src: best.src });
  }

  // DOM-এ এখন যা আছে তার সব message তুলে নেয়, নতুন/বদলানোগুলো background-এ পাঠায়।
  // ফেরত দেয়: media বাকি থাকা row-গুলো (fetchMissing-এর জন্য)
  function collect() {
    buildFiberMap();
    const out = [];
    const names = {};
    const needMedia = [];
    let prev = null;
    let found = 0, total = 0;
    for (const row of rows()) {
      total++;
      const m = messageOf(row);
      let rec = null;
      if (m && m.messageId) {
        try { rec = normalize(m, row, state.thread); } catch { rec = null; }
      }
      if (!rec) {
        const s = systemRec(row, prev);
        if (s && !state.seen.has(s.id)) { state.seen.set(s.id, 'sys'); state.system++; out.push(s); }
        continue;
      }
      found++;
      prev = rec;
      if (rec.isSelf && rec.senderId && !state.selfId) state.selfId = rec.senderId;
      if (!rec.isSelf && rec.senderId && !state.avatars.has(rec.senderId)) grabAvatar(row, rec);
      if (rec.senderId && rec.senderName && !state.names[rec.senderId]) {
        state.names[rec.senderId] = rec.senderName;
        names[rec.senderId] = rec.senderName;
      }
      const old = state.resumeBeforeMs && rec.timestampMs && rec.timestampMs > state.resumeBeforeMs;
      if (!old && rec.attachments.some(needsFull)) needMedia.push({ row, rec });
      const sig = sigOf(rec);
      if (state.seen.get(rec.id) === sig) continue;
      state.seen.set(rec.id, sig);
      queueMedia(rec, old);
      if (rec.timestampMs) {
        if (state.oldestMs == null || rec.timestampMs < state.oldestMs) state.oldestMs = rec.timestampMs;
        if (state.newestMs == null || rec.timestampMs > state.newestMs) state.newestMs = rec.timestampMs;
      }
      out.push(rec);
    }
    if (out.length || Object.keys(names).length) {
      post('batch', { thread: state.thread, selfId: state.selfId, names, messages: out });
    }
    return { sent: out.length, needMedia, found, total };
  }

  // media বাকি থাকা row-গুলো একটা একটা করে (প্রতি batch-এ সর্বোচ্চ 8টা)
  async function fillMissing(needMedia) {
    if (!state.fetchPhotos && !state.fetchVoice) return;
    let n = 0;
    for (const { row, rec } of needMedia) {
      if (state.stop || n >= 8) break;
      if (!row.isConnected || (mediaTries.get(rec.id) || 0) >= 2) continue;
      n++;
      let r = null;
      try { r = await fetchMissing(row, rec); } catch (e) { r = { diag: { error: String(e && e.message || e) } }; }
      if (!r) continue;
      buildFiberMap();
      const m = messageOf(row);
      if (!m) continue;
      const fresh = normalize(m, row, state.thread);
      for (const im of r.images || []) {
        const a = fresh.attachments.find((x) => x.kind !== 'audio' && needsFull(x) && !x._blob && (!im.att.fbid || x.fbid === im.att.fbid));
        if (a) {
          if (a.src && a.src.startsWith('data:')) a.previewSrc = 'data:(preview)';
          a.src = im.url; a._blob = im.blob; a.fullFrom = im.via || 'blob';
        }
      }
      if (r.voice) {
        const a = fresh.attachments.find((x) => x.kind === 'audio' && !x.src);
        if (a) { a.src = r.voice.url; a._blob = r.voice.blob || null; }
      }
      fresh.mediaCapture = r.diag;
      state.seen.set(fresh.id, sigOf(fresh));
      queueMedia(fresh);
      if (fresh.attachments.some((a) => MEDIA_KINDS.includes(a.kind) && !a.src) && (mediaTries.get(rec.id) || 0) >= 2) state.missingMedia++;
      post('batch', { thread: state.thread, selfId: state.selfId, names: {}, messages: [fresh] });
    }
  }

  function scrollerOf(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 50) return n;
    }
    return null;
  }
  function findScroller() {
    const r = rows();
    return r.length ? scrollerOf(r[r.length - 1]) : null;
  }
  const isReverse = (sc) => getComputedStyle(sc).flexDirection === 'column-reverse';
  function toTop(sc) { sc.scrollTop = isReverse(sc) ? -sc.scrollHeight : 0; }
  function toBottom(sc) { sc.scrollTop = isReverse(sc) ? 0 : sc.scrollHeight; }
  function atTop(sc) {
    return isReverse(sc)
      ? Math.abs(sc.scrollTop) >= sc.scrollHeight - sc.clientHeight - 5
      : sc.scrollTop < 5;
  }
  function nudgeDown(sc, px) {
    sc.scrollTop = isReverse(sc) ? -(sc.scrollHeight - sc.clientHeight - px) : px;
  }

  function waitFor(cond, timeout, root) {
    return new Promise((res) => {
      let fin = false;
      const done = (v) => {
        if (fin) return;
        fin = true; mo.disconnect(); clearTimeout(t); clearInterval(iv); res(v);
      };
      const mo = new MutationObserver(() => { if (cond()) done(true); });
      const t = setTimeout(() => done(cond()), timeout);
      const iv = setInterval(() => { if (state.stop || cond()) done(cond()); }, 250);
      mo.observe(root || document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'style'] });
      if (cond()) done(true);
    });
  }

  // chat-এর একদম শুরুর চিহ্ন: profile card / "You're friends on Facebook" / encryption notice
  const START_RE = /you('|’)re friends on facebook|you are friends on facebook|you('|’)re now connected|say hi to|wave to|view profile|messages and calls are secured with end-to-end encryption|ফেসবুকে বন্ধু/i;
  function chatStartVisible(sc) {
    const first = rows()[0];
    const top = sc.getBoundingClientRect().top;
    let text = '';
    for (const el of sc.querySelectorAll('div,span,a')) {
      if (first && (first.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) break; // প্রথম row-এর আগের অংশ
      const r = el.getBoundingClientRect();
      if (r.bottom < top - 50) continue;
      if (el.childElementCount === 0) text += ' ' + (el.textContent || '');
      if (text.length > 4000) break;
    }
    return START_RE.test(text) || START_RE.test(((first && first.innerText) || '').slice(0, 1500));
  }
  // block/login/checkpoint দেখলে সঙ্গে সঙ্গে থামা
  const BLOCK_RE = /temporarily blocked|you('|’)re temporarily restricted|going too fast|misusing this feature|log in to continue|সাময়িকভাবে ব্লক/i;
  function blocked() {
    if (/^\/(checkpoint|login)/.test(location.pathname)) return 'FB login/checkpoint page';
    for (const d of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
      const t = (d.innerText || '').slice(0, 2000);
      if (BLOCK_RE.test(t)) return t.split('\n')[0].slice(0, 120);
    }
    return null;
  }

  // ------------------------------------------------------------ main loop
  // pace = গতির profile (background দেয়: lib/settings.js FBX_PACE); না এলে balanced
  const PACE_DEFAULT = { minDelay: 200, maxDelay: 500, timeoutMs: 10000, maxMisses: 4, speed: 'balanced' };
  function cleanPace(p) {
    const o = { ...PACE_DEFAULT };
    if (p && typeof p === 'object') for (const k of ['minDelay', 'maxDelay', 'timeoutMs', 'maxMisses']) if (Number.isFinite(p[k]) && p[k] > 0) o[k] = p[k];
    if (o.maxDelay < o.minDelay) o.maxDelay = o.minDelay;
    o.timeoutMs = Math.min(Math.max(o.timeoutMs, 3000), 60000); o.maxMisses = Math.min(Math.max(Math.round(o.maxMisses), 2), 10);
    if (p && typeof p.speed === 'string') o.speed = p.speed;
    return o;
  }
  // ---- adaptive pacing (AIMD, TCP congestion control-এর মতো)
  // m = delay-এর গুণক। খালি batch (miss) → m দ্বিগুণ (সর্বোচ্চ ×4) = দ্রুত পিছিয়ে আসা;
  // ঠিকঠাক batch → m 0.1 করে কমে (সর্বনিম্ন ×1) = সাবধানে আবার গতি তোলা।
  // FB-এর উত্তরের সময় (latency) EWMA দিয়ে মাপা; শুরুর ৫ batch-এর গড় = baseline। EWMA baseline-এর ২ গুণ
  // ছাড়ালে (FB ধীর হচ্ছে: memory/server) m একটু বাড়ে, যাতে চাপ না বাড়িয়ে ধীর হয়।
  // rate = message/মিনিট (EWMA, α=0.2) — popup-এ ETA-র জন্য। reload-এর পর দ্রুত পার হওয়ার অংশ গোনা হয় না।
  const pacer = {
    m: 1, ewma: null, base: null, n: 0, rate: null,
    reset() { this.m = 1; this.ewma = null; this.base = null; this.n = 0; this.rate = null; },
    onBatch(grew, latMs, gained, batchMs, skipping) {
      if (!grew && gained === 0) { this.m = Math.min(4, this.m * 2); return; }
      if (grew) {
        this.ewma = this.ewma == null ? latMs : 0.3 * latMs + 0.7 * this.ewma;
        this.n++;
        if (this.n <= 5) this.base = this.base == null ? latMs : (this.base * (this.n - 1) + latMs) / this.n;
      }
      const slow = this.base && this.n > 5 && this.ewma > 2 * this.base;
      this.m = slow ? Math.min(4, this.m + 0.25) : Math.max(1, +(this.m - 0.1).toFixed(2));
      if (!skipping && batchMs > 0 && gained > 0) {
        const inst = (gained / batchMs) * 60000;
        this.rate = this.rate == null ? inst : 0.2 * inst + 0.8 * this.rate;
      }
    },
    delay(p) { return (p.minDelay + Math.random() * (p.maxDelay - p.minDelay)) * this.m; },
    info() { return { m: +this.m.toFixed(2), latMs: this.ewma == null ? null : Math.round(this.ewma), baseMs: this.base == null ? null : Math.round(this.base), rate: this.rate == null ? null : Math.round(this.rate) }; },
  };

  async function run({ fromBottom = true, fetchPhotos, fetchVoice, fetchMedia = true, guard = false, resumeBeforeMs = null, resumed = 0, pace = null } = {}) {
    state.pace = cleanPace(pace);
    pacer.reset();
    const { timeoutMs, maxMisses } = state.pace;
    if (state.status === 'running') return;
    const thread = threadFromUrl();
    if (!thread) { state.status = 'error'; state.note = 'কোনো chat খোলা নেই (URL-এ /t/… নেই)'; sendStatus(); return; }
    if (state.thread !== thread) resetState();
    state.thread = thread;
    state.selfId = state.selfId || selfIdFromCookie();
    state.stop = false;
    // পুরোনো `fetchMedia` (v0.8 পর্যন্ত) এলে: ছবি = সেটা, voice = সেটা
    state.fetchPhotos = typeof fetchPhotos === 'boolean' ? fetchPhotos : !!fetchMedia;
    state.fetchVoice = typeof fetchVoice === 'boolean' ? fetchVoice : false;
    state.guard = !!guard;
    state.resumeBeforeMs = typeof resumeBeforeMs === 'number' ? resumeBeforeMs : null;
    state.resumed = resumed || 0;
    const hb = setInterval(() => { if (state.status === 'running') sendStatus(); }, 10000); // heartbeat
    state.imageFails = 0; state.voiceFails = 0; state.voiceNote = '';
    state.status = 'running';
    state.note = '';
    state.startedAt = Date.now();
    sendStatus();

    let sc = findScroller();
    if (!sc) { state.status = 'error'; state.note = 'message pane পাওয়া যায়নি, chat পুরো load হয়েছে কিনা দেখুন'; clearInterval(hb); sendStatus(); return; }

    if (fromBottom) { toBottom(sc); await sleep(1500); }
    let c = collect();
    // health check: DOM-এর row-এর কত ভাগ থেকে message object পাওয়া গেল
    state.health = { rows: c.total, messages: c.found, ok: c.total === 0 || c.found / c.total >= 0.6 };
    if (!state.health.ok) state.note = `সতর্কতা: ${c.total}টা row-এর মধ্যে মাত্র ${c.found}টা থেকে data পাওয়া গেছে (FB বদলেছে?)`;
    sendStatus();
    await fillMissing(c.needMedia);

    let misses = 0;
    while (!state.stop) {
      if (!sc.isConnected) sc = findScroller();
      if (!sc) { state.status = 'error'; state.note = 'scroller হারিয়ে গেছে (chat বদলানো হয়েছে?)'; break; }
      if (threadFromUrl() !== state.thread) { state.status = 'stopped'; state.note = 'অন্য chat-এ চলে যাওয়ায় থেমেছে'; break; }
      const b = blocked();
      if (b) { state.status = 'error'; state.note = 'FB বাধা দিয়েছে, থামানো হলো: ' + b; break; }

      const before = state.seen.size;
      const tBatch = performance.now();
      const sh0 = sc.scrollHeight;
      const firstRow = rows()[0];

      // stall fix: top-এ থাকলে scroll event হয় না → আগে নামাও (miss হলে আরও বেশি)
      if (atTop(sc) || misses > 0) {
        nudgeDown(sc, 200 + misses * 400);
        // tab hidden/minimize থাকলে requestAnimationFrame চলে না → সর্বোচ্চ 100ms অপেক্ষা
        await new Promise((r) => { requestAnimationFrame(() => r()); setTimeout(r, 100); });
        await sleep(60);
      }
      toTop(sc);
      const tAsk = performance.now();

      // exponential: 10s, 20s, 40s, 60s
      const grew = await waitFor(
        () => sc.scrollHeight > sh0 + 5 || rows()[0] !== firstRow,
        Math.min(timeoutMs * 2 ** misses, 60000),
        sc,
      );
      if (state.stop) break;
      const latMs = performance.now() - tAsk;
      await sleep(150); // batch পুরো বসতে দাও
      c = collect();
      state.batches++;
      if (state.resumeBeforeMs && state.oldestMs && state.oldestMs <= state.resumeBeforeMs) {
        state.resumeBeforeMs = null;
        state.note = 'reload-এর আগের জায়গায় পৌঁছেছে, এখান থেকে আবার তোলা চলছে';
      }
      await fillMissing(c.needMedia);
      const gained = state.seen.size - before;
      pacer.onBatch(grew, latMs, gained, performance.now() - tBatch, !!state.resumeBeforeMs);

      if (!grew && gained === 0) {
        misses++;
        const start = chatStartVisible(sc);
        if (start && misses >= 2) { state.status = 'done'; state.note = 'chat-এর একদম শুরুতে পৌঁছেছে ✓'; break; }
        state.note = `নতুন কিছু আসেনি (${misses}/${maxMisses}), আবার চেষ্টা…`;
        if (misses >= maxMisses) {
          state.status = 'stalled';
          state.note = 'অনেকক্ষণ নতুন কিছু আসেনি, কিন্তু chat-এর শুরুর চিহ্ন দেখা যায়নি। উপরে নিজে দেখে নিন: শুরু হলে PDF বানান, না হলে আবার Start দিন (যেখানে থেমেছিল সেখান থেকে চলবে)।';
          break;
        }
      } else {
        misses = 0;
        const h = heapMB();
        state.note = state.resumeBeforeMs ? `reload-এর পর আগের জায়গায় ফিরছে… (${isoOf(state.oldestMs) ? new Date(state.oldestMs).toLocaleDateString() : ''})`
          : document.hidden ? 'tab background-এ আছে: FB ধীর হতে পারে, tab সামনে রাখুন'
          : h && h > 2500 ? `memory বেশি (${h}MB): ধীর হলে Stop → tab reload → আবার Start (data হারাবে না)` : state.voiceNote;
      }
      sendStatus();
      // jitter; reload-এর পর আগে তোলা অংশ পার হওয়ার সময় ছোট বিরতি (দ্রুত ফেরা)
      await sleep(state.resumeBeforeMs ? 60 + Math.random() * 60 : pacer.delay(state.pace));
    }
    if (state.stop && state.status === 'running') { state.status = 'stopped'; state.note = 'ব্যবহারকারী থামিয়েছে'; }
    clearInterval(hb);
    collect();
    sendStatus();
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.tag !== TAG || d.dir !== 'down') return;
    if (d.cmd === 'start') run(d.args).catch((e) => { state.status = 'error'; state.note = String(e && e.message || e); sendStatus(); });
    else if (d.cmd === 'stop') { state.stop = true; }
    else if (d.cmd === 'reset') {
      // popup-এ data মুছলে engine-এর memory-ও খালি করো, নাহলে পরের run-এ পুরোনো message আর পাঠানো হবে না
      if (state.status === 'running') return;
      resetState();
      state.status = 'idle'; state.note = ''; state.startedAt = null;
      sendStatus();
    } else if (d.cmd === 'status') {
      if (state.status === 'idle') state.thread = threadFromUrl();
      sendStatus();
    }
  });

  // reload-এর আগে যা আছে তুলে রাখো
  window.addEventListener('beforeunload', (e) => {
    if (state.status !== 'running') return;
    try { collect(); } catch { /* */ }
    post('event', { kind: 'beforeunload', guard: state.guard, at: Date.now(), heapMB: heapMB(), hidden: document.hidden });
    if (state.guard) { e.preventDefault(); e.returnValue = ''; }
  });
  // reload-এর পর কারণ খোঁজার জন্য: tab discard হয়েছিল কিনা, navigation-এর ধরন
  try {
    const nav = performance.getEntriesByType('navigation')[0];
    setTimeout(() => post('event', { kind: 'pageload', navType: nav && nav.type, wasDiscarded: !!document.wasDiscarded, at: Date.now() }), 3000);
  } catch { /* */ }
})();
