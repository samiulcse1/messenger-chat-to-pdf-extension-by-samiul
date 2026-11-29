// MAIN world capture engine (Phase 1)।
// Probe v0.4-v0.6-এ যা যাচাই হয়েছে তা দিয়ে বানানো:
//  - row = [data-scope="messages_table"], scroller = ডানের pane (flex-direction: column)
//  - DOM-এ __reactFiber$ নেই → root-এর __reactContainer$ থেকে fiber tree walk করে element→fiber map
//  - row-এর fiber থেকে উপরে উঠে props.message (messageId সহ)
//  - সংখ্যা = Lightspeed int64 [high, low]
//  - aria-label = "At <time>, <Sender|You>: <text>" → sender-এর নাম
//  - FB নিজে row virtualize করে → প্রতি batch-এর পরেই data তুলে নিতে হয়, messageId দিয়ে গোনা হয়
//  - top-এ আটকে থাকলে scroll event হয় না → আগে 200px নামিয়ে তারপর top (12s stall fix)
(() => {
  if (window.__FBX_ENGINE__) return;
  window.__FBX_ENGINE__ = true;

  const TAG = 'FBX_EXT_v1';
  const VERSION = '0.2.0';
  const ROW_SEL = '[data-scope="messages_table"]';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const post = (type, payload) => window.postMessage({ tag: TAG, dir: 'up', type, payload }, '*');

  // ------------------------------------------------------------ int64
  const TWO32 = 4294967296;
  const isPair = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number';
  // সময়, count ইত্যাদির জন্য number
  function i64(v) {
    if (isPair(v)) return v[0] * TWO32 + (v[1] >>> 0);
    if (typeof v === 'bigint') return Number(v);
    return v;
  }
  // ID-র জন্য string (2^53-এর বেশি হলে number-এ precision হারায়)
  function i64s(v) {
    if (v == null || v === '') return null;
    if (isPair(v)) return ((BigInt(v[0]) << 32n) + BigInt(v[1] >>> 0)).toString();
    return String(v);
  }
  const isoOf = (ms) => (typeof ms === 'number' && ms > 1e11 && ms < 4e12 ? new Date(ms).toISOString() : null);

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
  function ariaOf(row) {
    const a = row.getAttribute('aria-label') ||
      (row.querySelector('[aria-label^="At "]') || {}).getAttribute?.('aria-label') || null;
    if (!a) return { raw: null };
    const m = ARIA_RE.exec(a);
    return m ? { raw: a, time: m[1], sender: m[2], text: m[3] } : { raw: a };
  }

  function selfIdFromCookie() {
    const m = /(?:^|;\s*)c_user=(\d+)/.exec(document.cookie);
    return m ? m[1] : null;
  }

  // ------------------------------------------------------------ normalize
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

  function normalize(m, row, thread) {
    const ts = i64(m.timestampMs);
    const aria = ariaOf(row);
    const senderId = i64s(m.senderId);
    const isSelf = aria.sender === 'You' || (state.selfId && senderId === state.selfId) || false;
    const replyId = m.replySourceId ? String(m.replySourceId) : null;
    const editCount = i64(m.editCount) || 0;
    const unsentTs = i64(m.unsentTimestampMs);
    return {
      id: String(m.messageId),
      thread,
      threadKey: i64s(m.threadKey),
      timestampMs: typeof ts === 'number' ? ts : null,
      time: isoOf(ts),
      senderId,
      senderName: isSelf ? null : (aria.sender || null),
      isSelf,
      text: typeof m.text === 'string' ? m.text : (aria.text ?? null),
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
      aria: aria.raw,
      raw: rawOf(m),
      capturedAt: Date.now(),
    };
  }

  // ------------------------------------------------------------ attachment / reaction (v0.2)
  // DOM থেকে: row-এর ভেতরের ছবি/video/audio/background-image/link আর reaction-এর aria-label।
  // ছোট (<40px) ছবি বাদ = avatar/emoji।
  function unwrapLink(href) {
    try {
      const u = new URL(href, location.href);
      if (/^l\.facebook\.com$|^lm\.facebook\.com$/.test(u.hostname) && u.searchParams.get('u')) return u.searchParams.get('u');
      return u.href;
    } catch { return href; }
  }
  const REACT_RE = /react|reaction|প্রতিক্রিয়া/i;
  function domExtras(row) {
    const atts = [];
    const seenSrc = new Set();
    const add = (a) => { const k = a.kind + '|' + (a.src || a.href); if (seenSrc.has(k)) return; seenSrc.add(k); atts.push(a); };

    for (const im of row.querySelectorAll('img')) {
      const src = im.currentSrc || im.src;
      if (!src || src.startsWith('data:')) continue;
      const r = im.getBoundingClientRect();
      if (r.width < 40 && r.height < 40) continue;
      const alt = im.alt || im.getAttribute('aria-label') || null;
      const kind = /sticker/i.test(alt || '') ? 'sticker' : /\.gif(\?|$)|giphy|tenor/i.test(src) ? 'gif' : 'image';
      add({ kind, src, width: im.naturalWidth || Math.round(r.width), height: im.naturalHeight || Math.round(r.height), alt });
    }
    for (const v of row.querySelectorAll('video')) {
      add({
        kind: 'video', src: v.currentSrc || v.src || null, poster: v.poster || null,
        durationSec: Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null,
        width: v.videoWidth || null, height: v.videoHeight || null,
      });
    }
    for (const a of row.querySelectorAll('audio')) {
      add({ kind: 'audio', src: a.currentSrc || a.src || null, durationSec: Number.isFinite(a.duration) ? Math.round(a.duration * 10) / 10 : null });
    }
    // sticker/ছবি অনেক সময় div-এর background-image
    for (const el of row.querySelectorAll('[style*="background-image"]')) {
      const m = /url\(["']?([^"')]+)["']?\)/.exec(el.style.backgroundImage || '');
      if (!m || m[1].startsWith('data:')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 40 && r.height < 40) continue;
      const label = el.getAttribute('aria-label') || el.closest('[aria-label]')?.getAttribute('aria-label') || null;
      add({ kind: /sticker/i.test(label || '') ? 'sticker' : 'image', src: m[1], width: Math.round(r.width), height: Math.round(r.height), alt: label });
    }
    for (const a of row.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#') || /^\/(messages|[^/]+\/?$)/.test(href)) continue; // profile/নিজের link বাদ
      add({ kind: 'link', href: unwrapLink(href), text: (a.innerText || '').trim().slice(0, 300) || null });
    }
    // voice message-এর সময় অনেক সময় শুধু লেখা থাকে ("0:12")
    const voice = row.querySelector('[aria-label*="voice" i], [aria-label*="audio" i]');
    if (voice && !atts.some((a) => a.kind === 'audio')) {
      add({ kind: 'audio', src: null, label: voice.getAttribute('aria-label') });
    }

    const reactions = new Set();
    for (const el of row.querySelectorAll('[aria-label]')) {
      const l = el.getAttribute('aria-label');
      if (l && REACT_RE.test(l) && l.length < 300) reactions.add(l);
    }
    return { attachments: atts, reactions: [...reactions] };
  }

  // fiber থেকে: row-এর নিচের component-গুলোর props-এ attachment/reaction-জাতীয় key কী আছে।
  // পরের version-এ এখান থেকেই exact field ঠিক করা হবে (আলাদা probe লাগবে না)।
  const HINT_RE = /attach|sticker|react|media|image|photo|video|audio|voice|xma|gif|blob|uri|url|preview|thumbnail|playable|duration|filename|mimetype|share/i;
  function summarize(v) {
    if (v == null) return v;
    if (typeof v === 'string') return v.length > 160 ? v.slice(0, 160) + '…' : v;
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (isPair(v)) return i64s(v);
    if (typeof v === 'function') return 'ƒ';
    if (Array.isArray(v)) return { arr: v.length, first: v.length ? summarize0(v[0]) : null };
    if (typeof v === 'object') return summarize0(v);
    return typeof v;
  }
  function summarize0(o) {
    if (o == null || typeof o !== 'object') return summarize(o);
    if (o.nodeType) return '<' + (o.nodeName || 'node') + '>';
    if (o.$$typeof) return '<react-el>';
    const out = {};
    for (const k of Object.keys(o).slice(0, 30)) {
      const v = o[k];
      out[k] = v && typeof v === 'object' ? (isPair(v) ? i64s(v) : Array.isArray(v) ? `[${v.length}]` : '{…}') : summarize(v);
    }
    return out;
  }
  function fiberHints(row, max = 40) {
    const top = fiberOf(row);
    if (!top) return null;
    const hints = {};
    let n = 0;
    const stack = top.child ? [top.child] : [];
    let visited = 0;
    while (stack.length && visited < 2500 && n < max) {
      const f = stack.pop();
      visited++;
      const p = f.memoizedProps;
      if (p && typeof p === 'object' && typeof f.type !== 'string') {
        const name = (f.type && (f.type.displayName || f.type.name)) || 'anon';
        for (const k of Object.keys(p)) {
          if (k === 'children' || k === 'message' || !HINT_RE.test(k)) continue;
          const path = name + '.' + k;
          if (path in hints) continue;
          hints[path] = summarize(p[k]);
          if (++n >= max) break;
        }
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    return n ? hints : null;
  }

  // ------------------------------------------------------------ media (v0.2)
  // E2EE chat-এ ছবি = page-এর blob: URL (শুধু এই page fetch করতে পারে) → এখানেই পড়ে base64 করে পাঠাই।
  // https URL হলে background নিজে fetch করে (signed URL, তাই দেরি নয়)।
  const MEDIA_MAX = 30 * 1024 * 1024;
  const mediaQ = [];
  const mediaSeen = new Set();
  let mediaBusy = 0;
  function b64(buf) {
    const u8 = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function queueMedia(rec) {
    rec.attachments.forEach((a, i) => {
      if (!a.src || !['image', 'sticker', 'gif', 'audio', 'video'].includes(a.kind)) return;
      const key = rec.id + '_' + i;
      a.mediaKey = key;
      if (mediaSeen.has(key)) return;
      mediaSeen.add(key);
      mediaQ.push({ key, src: a.src, kind: a.kind, messageId: rec.id });
    });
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
    const base = { key: job.key, thread: state.thread, messageId: job.messageId, kind: job.kind, src: job.src };
    if (!job.src.startsWith('blob:')) { post('mediaUrl', base); return; }
    try {
      const res = await fetch(job.src);
      const blob = await res.blob();
      if (blob.size > MEDIA_MAX) { post('media', { ...base, error: 'too-large', size: blob.size }); return; }
      post('media', { ...base, mime: blob.type || null, size: blob.size, b64: b64(await blob.arrayBuffer()) });
    } catch (e) {
      // video-র MediaSource blob বা সরিয়ে ফেলা URL পড়া যায় না
      post('media', { ...base, error: String(e && e.message || e).slice(0, 120) });
    }
  }

  // ------------------------------------------------------------ state
  const state = {
    status: 'idle', // idle | running | done | stopped | error
    note: '',
    thread: null,
    selfId: null,
    seen: new Map(), // id → signature (শুধু বদলানোগুলো পাঠানো হয়)
    names: {}, // senderId → name
    batches: 0,
    mediaDone: 0,
    hintBudget: 400, // fiber hint কতগুলো message-এ রাখা হবে (file ছোট রাখতে)
    oldestMs: null,
    newestMs: null,
    startedAt: null,
    stop: false,
  };

  function threadFromUrl() {
    const m = /\/messages\/(?:e2ee\/)?t\/([^/?#]+)/.exec(location.pathname);
    return m ? m[1] : null;
  }

  function sendStatus() {
    post('status', {
      status: state.status,
      note: state.note,
      thread: state.thread,
      count: state.seen.size,
      batches: state.batches,
      mediaDone: state.mediaDone,
      mediaPending: mediaQ.length + mediaBusy,
      oldest: isoOf(state.oldestMs),
      newest: isoOf(state.newestMs),
      startedAt: state.startedAt,
      version: VERSION,
    });
  }

  function rows() { return [...document.querySelectorAll(ROW_SEL)]; }

  // DOM-এ এখন যা আছে তার সব message তুলে নেয়, নতুন/বদলানোগুলো background-এ পাঠায়
  function collect() {
    buildFiberMap();
    const out = [];
    const names = {};
    for (const row of rows()) {
      const m = messageOf(row);
      if (!m || !m.messageId) continue;
      let rec;
      try { rec = normalize(m, row, state.thread); } catch (e) { continue; }
      try {
        const x = domExtras(row);
        rec.attachments = x.attachments;
        rec.reactions = x.reactions;
      } catch { rec.attachments = []; rec.reactions = []; }
      if (rec.isSelf && rec.senderId && !state.selfId) state.selfId = rec.senderId;
      if (rec.senderId && rec.senderName && !state.names[rec.senderId]) {
        state.names[rec.senderId] = rec.senderName;
        names[rec.senderId] = rec.senderName;
      }
      const sig = [rec.text, rec.isUnsent, rec.editCount, rec.senderName, rec.reply && rec.reply.text, rec.aria,
        rec.attachments.map((a) => a.kind + (a.src ? 1 : 0)).join(','), rec.reactions.join('|')].join('\u0001');
      if (state.seen.get(rec.id) === sig) continue;
      const firstTime = !state.seen.has(rec.id);
      state.seen.set(rec.id, sig);
      // text ছাড়া বা attachment/reaction থাকা message-এ fiber hint (প্রথমবার দেখার সময়)
      if (firstTime && state.hintBudget > 0 && (rec.attachments.length || rec.reactions.length || !rec.text)) {
        try { rec.fiberHints = fiberHints(row); } catch { rec.fiberHints = null; }
        if (rec.fiberHints) state.hintBudget--;
      }
      queueMedia(rec);
      if (rec.timestampMs) {
        if (state.oldestMs == null || rec.timestampMs < state.oldestMs) state.oldestMs = rec.timestampMs;
        if (state.newestMs == null || rec.timestampMs > state.newestMs) state.newestMs = rec.timestampMs;
      }
      out.push(rec);
    }
    if (out.length || Object.keys(names).length) {
      post('batch', { thread: state.thread, selfId: state.selfId, names, messages: out });
    }
    return out.length;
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
      mo.observe(root || document.body, { childList: true, subtree: true });
      if (cond()) done(true);
    });
  }

  // ------------------------------------------------------------ main loop
  async function run({ fromBottom = true, timeoutMs = 12000, maxMisses = 4 } = {}) {
    if (state.status === 'running') return;
    const thread = threadFromUrl();
    if (!thread) { state.status = 'error'; state.note = 'কোনো chat খোলা নেই (URL-এ /messages/t/… নেই)'; sendStatus(); return; }
    if (state.thread !== thread) {
      state.seen.clear(); state.names = {}; state.oldestMs = state.newestMs = null; state.batches = 0;
      state.hintBudget = 400; mediaSeen.clear();
    }
    state.thread = thread;
    state.selfId = state.selfId || selfIdFromCookie();
    state.stop = false;
    state.status = 'running';
    state.note = '';
    state.startedAt = Date.now();
    sendStatus();

    let sc = findScroller();
    if (!sc) { state.status = 'error'; state.note = 'message pane পাওয়া যায়নি, chat পুরো load হয়েছে কিনা দেখুন'; sendStatus(); return; }

    if (fromBottom) { toBottom(sc); await sleep(1500); }
    collect();
    sendStatus();

    let misses = 0;
    while (!state.stop) {
      if (!sc.isConnected) sc = findScroller();
      if (!sc) { state.status = 'error'; state.note = 'scroller হারিয়ে গেছে (chat বদলানো হয়েছে?)'; break; }
      if (threadFromUrl() !== state.thread) { state.status = 'stopped'; state.note = 'অন্য chat-এ চলে যাওয়ায় থেমেছে'; break; }

      const before = state.seen.size;
      const sh0 = sc.scrollHeight;
      const firstRow = rows()[0];

      // stall fix: top-এ থাকলে scroll event হয় না → আগে নামাও (miss হলে আরও বেশি)
      if (atTop(sc) || misses > 0) {
        nudgeDown(sc, 200 + misses * 400);
        await new Promise((r) => requestAnimationFrame(r));
        await sleep(60);
      }
      toTop(sc);

      const grew = await waitFor(
        () => sc.scrollHeight > sh0 + 5 || rows()[0] !== firstRow,
        timeoutMs * (misses + 1),
        sc,
      );
      if (state.stop) break;
      await sleep(150); // batch পুরো বসতে দাও
      collect();
      state.batches++;
      const gained = state.seen.size - before;

      if (!grew && gained === 0) {
        misses++;
        state.note = `নতুন কিছু আসেনি (${misses}/${maxMisses}), আবার চেষ্টা…`;
        if (misses >= maxMisses) { state.status = 'done'; state.note = 'chat-এর শুরুতে পৌঁছেছে (বা FB আর load করছে না)'; break; }
      } else {
        misses = 0;
        state.note = document.hidden ? 'tab background-এ আছে: FB ধীর হতে পারে, tab সামনে রাখুন' : '';
      }
      sendStatus();
      await sleep(200 + Math.random() * 300); // jitter
    }
    if (state.stop && state.status === 'running') { state.status = 'stopped'; state.note = 'ব্যবহারকারী থামিয়েছে'; }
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
      state.seen.clear(); state.names = {}; state.oldestMs = state.newestMs = null; state.batches = 0;
      state.hintBudget = 400; mediaSeen.clear(); state.mediaDone = 0;
      state.status = 'idle'; state.note = ''; state.startedAt = null;
      sendStatus();
    }
    else if (d.cmd === 'status') {
      if (state.status === 'idle') state.thread = threadFromUrl();
      sendStatus();
    } else if (d.cmd === 'snapshot') { state.thread = state.thread || threadFromUrl(); collect(); sendStatus(); }
  });

  // reload-এর আগে যা আছে তুলে রাখো
  window.addEventListener('beforeunload', () => { if (state.status === 'running') collect(); });
})();
