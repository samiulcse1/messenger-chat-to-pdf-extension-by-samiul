/*
 * FBX Probe v0.6.0 — fb-chat-exporter Phase 0
 * v0.6: int64 [high,low] decode (msgShape.decoded), FBX.rowData() (attachment/reaction props খোঁজা),
 *       scroll stall fix (top-এ থাকলে একটু নিচে নেমে আবার top)।
 * v0.5: fiber map কাজ করে (v0.4)। FBX.msgShape(): props.message object-এর সব key (redacted)।
 *       scrollTest এখন নতুন messageId গোনে (FB row virtualize করে, row-সংখ্যা ভরসাযোগ্য নয়)।
 * v0.4: DOM-এ __reactFiber$ নেই, কিন্তু __reactContainer$ আছে → root থেকে fiber tree ঘুরে map (buildFiberMap)।
 *       diag এখন সবচেয়ে পুরোনো ৮টা + নতুন ৮টা row দেখে।
 * v0.3: v0.2 message row পেয়েছে (data-scope=messages_table) কিন্তু __reactFiber$ key পায়নি →
 *       FBX.diag(): element-এর expando key scan, aria-label/date_break-এর format (masked), hover tooltip test।
 * v0.2: message pane role=grid নয় (v0.1-এ শুধু বাঁ দিকের chat list পেয়েছিল) → data-scope /
 *       সবচেয়ে বড় scroll pane / FBX.pick() দিয়ে list খোঁজা।
 * ------------------------------------------------------------
 * কোথায় চালাবে: facebook.com/messages/t/<chat-id> খুলে DevTools (F12) → Console-এ পুরো file paste।
 *   (প্রথমবার Chrome "allow pasting" লিখতে বলতে পারে — লিখে Enter, তারপর paste।)
 * কোনো message-এর TEXT বাইরে যায় না: শুধু key-এর নাম, ধরন, দৈর্ঘ্য, timestamp আর URL-এর host।
 *
 * Commands (console-এ):
 *   FBX.pick()               → (দরকার হলে) একটা message-এ ক্লিক করে list চিনিয়ে দেওয়া → probe-pick.json
 *   FBX.inspect()            → message DOM + React props-এর গঠন বের করে  → probe-inspect.json download
 *   FBX.scrollTest(20)       → ২০ বার উপরে scroll করে প্রতি batch-এর সময়/সংখ্যা মাপে (DOM-এ হাত দেয় না)
 *   FBX.soak({minutes:25})   → লম্বা test: logger + টানা scroll + পুরোনো row hide (D3 প্রোটোটাইপ)
 *   FBX.logStart({guard})    → শুধু reload logger (guard:true হলে reload-এর সময় "Leave/Reload site?" dialog আসবে)
 *   FBX.report()             → সব logger session-এর সারাংশ → probe-reload-log.json download
 *   FBX.stop()               → চলমান scrollTest/soak থামায়
 *   FBX.clearLog()           → জমা log মুছে ফেলে
 * Reload হলে: script আবার paste → FBX.logStart() → FBX.report()
 */
(() => {
  'use strict';
  const VERSION = '0.6.0';
  const LS_KEY = 'fbx_probe_log_v1';
  const now = () => Date.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const heapMB = () =>
    performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null;
  let stopFlag = false;

  // ---------------------------------------------------------------- redaction
  function redact(v) {
    if (v === null || v === undefined) return v;
    const t = typeof v;
    if (t === 'boolean') return v;
    if (t === 'number') {
      if (v > 1e12 && v < 2.5e12) return { ts_ms: v, iso: new Date(v).toISOString() };
      if (v > 1e9 && v < 2.5e9) return { ts_s: v, iso: new Date(v * 1000).toISOString() };
      return 'num';
    }
    if (t === 'string') {
      if (/^\d{13}$/.test(v)) return { ts_ms_str: v, iso: new Date(+v).toISOString() };
      if (/^https?:\/\//.test(v)) {
        try { return 'url<' + new URL(v).hostname + '>'; } catch { return 'url'; }
      }
      return 'str<' + v.length + '>';
    }
    if (t === 'function') return 'fn';
    return t;
  }
  const isTs = (r) => r && typeof r === 'object' && ('ts_ms' in r || 'ts_s' in r || 'ts_ms_str' in r);

  function shape(obj, depth = 4, seen = new WeakSet(), maxKeys = 50) {
    if (obj === null || typeof obj !== 'object') return redact(obj);
    if (seen.has(obj)) return '<cycle>';
    seen.add(obj);
    if (obj.$$typeof) return '<ReactElement>';
    if (typeof Node !== 'undefined' && obj instanceof Node) return '<DOM ' + obj.nodeName + '>';
    if (depth <= 0) {
      return Array.isArray(obj)
        ? `arr[${obj.length}]`
        : 'obj{' + Object.keys(obj).slice(0, 15).join(',') + '}';
    }
    if (Array.isArray(obj)) {
      const a = obj.slice(0, 3).map((x) => shape(x, depth - 1, seen, maxKeys));
      if (obj.length > 3) a.push(`…+${obj.length - 3}`);
      return a;
    }
    const out = {};
    for (const k of Object.keys(obj).slice(0, maxKeys)) {
      if (k === 'children') { out[k] = '<children>'; continue; }
      let val;
      try { val = obj[k]; } catch { val = '<throws>'; }
      out[k] = shape(val, depth - 1, seen, maxKeys);
    }
    return out;
  }

  const INTEREST =
    /time|timestamp|message_?id|messageid|^id$|sender|author|actor|reply|replied|reaction|attachment|sticker|audio|voice|video|image|photo|blob|url|unsent|edit|forward|thread|offline/i;

  function findInteresting(obj, path, depth, hits, seen) {
    if (!obj || typeof obj !== 'object' || depth < 0 || seen.has(obj)) return;
    if (obj.$$typeof || (typeof Node !== 'undefined' && obj instanceof Node)) return;
    seen.add(obj);
    for (const k of Object.keys(obj).slice(0, 60)) {
      if (k === 'children') continue;
      let v;
      try { v = obj[k]; } catch { continue; }
      const p = path + '.' + k;
      if (INTEREST.test(k)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          hits.push([p, 'obj{' + Object.keys(v).slice(0, 12).join(',') + '}']);
        } else {
          hits.push([p, Array.isArray(v) ? `arr[${v.length}]` : redact(v)]);
        }
      }
      if (hits.length > 80) return;
      if (v && typeof v === 'object') findInteresting(v, p, depth - 1, hits, seen);
    }
  }

  // ---------------------------------------------------------------- React fiber
  // v0.4: FB DOM node-এ __reactFiber$ রাখে না (v0.3 diag)। কিন্তু root-এ __reactContainer$ আছে →
  // সেখান থেকে পুরো fiber tree ঘুরে DOM element → fiber map বানানো হয়।
  let fiberMap = null;
  let fiberMapInfo = null;
  function buildFiberMap(maxFibers = 600000) {
    const t0 = performance.now();
    fiberMap = new WeakMap();
    const containers = [...document.querySelectorAll('*')].filter((n) =>
      Object.getOwnPropertyNames(n).some((k) => k.startsWith('__reactContainer$')));
    let visited = 0, hosts = 0;
    for (const c of containers) {
      const key = Object.getOwnPropertyNames(c).find((k) => k.startsWith('__reactContainer$'));
      let root = c[key];
      if (root && root.current) root = root.current; // FiberRoot হলে
      const stack = root ? [root] : [];
      while (stack.length && visited < maxFibers) {
        const f = stack.pop();
        visited++;
        if (f.stateNode && f.stateNode.nodeType === 1) { fiberMap.set(f.stateNode, f); hosts++; }
        if (f.sibling) stack.push(f.sibling);
        if (f.child) stack.push(f.child);
      }
    }
    fiberMapInfo = { containers: containers.length, visited, hosts, capped: visited >= maxFibers, ms: Math.round(performance.now() - t0) };
    return fiberMapInfo;
  }

  function fiberOf(el) {
    if (!el) return null;
    for (const k of Object.getOwnPropertyNames(el)) {
      if (/^__react(Fiber|InternalInstance)\$/.test(k)) return el[k];
    }
    if (fiberMap) {
      // element নিজে না থাকলে কাছের ancestor-এর fiber
      for (let n = el, i = 0; n && i < 6; n = n.parentElement, i++) {
        const f = fiberMap.get(n);
        if (f) return f;
      }
    }
    return null;
  }
  function fiberName(f) {
    const t = f && f.type;
    if (!t) return f && f.tag !== undefined ? 'tag' + f.tag : '?';
    if (typeof t === 'string') return t;
    if (typeof t === 'function') return t.displayName || t.name || 'anon';
    return t.displayName || (t.render && (t.render.displayName || t.render.name)) || 'obj';
  }

  // ---------------------------------------------------------------- locate DOM
  function scrollParent(el) {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 50) return n;
    }
    return null;
  }

  let manualAnchor = null; // FBX.pick() দিয়ে user যে message-এ ক্লিক করেছে

  function countBy(nodes, fn) {
    const m = {};
    for (const n of nodes) { const k = fn(n); if (k != null) m[k] = (m[k] || 0) + 1; }
    return m;
  }

  // navigation-এর বাইরে বড় scroll হওয়া div-গুলো (message pane সাধারণত সবচেয়ে বড়)
  function scrollCandidates() {
    const out = [];
    for (const n of document.querySelectorAll('div')) {
      if (n.scrollHeight <= n.clientHeight + 50) continue;
      if (n.closest('[role="navigation"]')) continue;
      const cs = getComputedStyle(n);
      if (!/(auto|scroll)/.test(cs.overflowY)) continue;
      const r = n.getBoundingClientRect();
      if (r.width < 250 || r.height < 200) continue;
      out.push({
        el: n, area: r.width * r.height,
        x: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height),
        scrollHeight: n.scrollHeight, flexDir: cs.flexDirection,
        hasMsgScope: !!n.querySelector('[data-scope="messages_table"]'),
      });
    }
    out.sort((a, b) => (b.hasMsgScope - a.hasMsgScope) || (b.area - a.area));
    return out;
  }

  // root-এর ভেতরে যে element-এর সবচেয়ে বেশি সরাসরি child আছে = message list
  function biggestList(root) {
    let best = root, bestN = root.childElementCount, seen = 0;
    const q = [[root, 0]];
    while (q.length && seen < 4000) {
      const [n, d] = q.shift(); seen++;
      if (n.childElementCount > bestN) { best = n; bestN = n.childElementCount; }
      if (d < 15) for (const c of n.children) q.push([c, d + 1]);
    }
    return best;
  }

  function rowFromAnchor(el, stopAt) {
    for (let n = el; n && n.parentElement && n !== stopAt; n = n.parentElement) {
      if (n.parentElement.childElementCount >= 8) return { row: n, list: n.parentElement };
    }
    return null;
  }

  function locate() {
    const grids = [...document.querySelectorAll('[role="grid"]')].map((g) => {
      const r = g.getBoundingClientRect();
      return {
        rows: g.querySelectorAll('[role="row"]').length,
        inNav: !!g.closest('[role="navigation"]'),
        rect: { x: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) },
      };
    });
    const scopeCounts = countBy(document.querySelectorAll('[data-scope]'), (n) => n.getAttribute('data-scope'));
    const cands = scrollCandidates();
    let method = null, scroller = null, list = null, getRows = () => [];

    // ১) user নিজে message বেছে দিয়েছে
    if (manualAnchor && manualAnchor.isConnected) {
      scroller = scrollParent(manualAnchor);
      const rf = rowFromAnchor(manualAnchor, scroller);
      if (rf) { method = 'manual-pick'; list = rf.list; getRows = () => [...list.children]; }
    }
    // ২) data-scope="messages_table" (অনেকগুলো = প্রতিটা row; ১-২টা = container)
    const ms = [...document.querySelectorAll('[data-scope="messages_table"]')];
    if (!method && ms.length > 2) {
      method = 'data-scope rows';
      scroller = scrollParent(ms[ms.length - 1]);
      getRows = () => [...document.querySelectorAll('[data-scope="messages_table"]')];
    } else if (!method && ms.length) {
      method = 'data-scope container';
      list = biggestList(ms[0]);
      scroller = scrollParent(list) || (cands[0] && cands[0].el);
      getRows = () => [...list.children];
    }
    // ৩) main pane-এর সবচেয়ে বড় list
    if (!method && cands.length) {
      method = 'biggest-list';
      scroller = cands[0].el;
      list = biggestList(scroller);
      getRows = () => [...list.children];
    }
    const rows = getRows();
    let scrollInfo = null;
    if (scroller) {
      const cs = getComputedStyle(scroller);
      scrollInfo = {
        flexDirection: cs.flexDirection,
        scrollTop: Math.round(scroller.scrollTop),
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
      };
    }
    const selectorCounts = {
      'role=row (all)': document.querySelectorAll('[role="row"]').length,
      'role=gridcell': document.querySelectorAll('[role="gridcell"]').length,
      'data-testid*=message': document.querySelectorAll('[data-testid*="message"]').length,
      'data-scope': document.querySelectorAll('[data-scope]').length,
      audio: document.querySelectorAll('audio').length,
      video: document.querySelectorAll('video').length,
    };
    if (scroller) {
      selectorCounts.inScroller = {
        roles: countBy(scroller.querySelectorAll('[role]'), (n) => n.getAttribute('role')),
        dirAuto: scroller.querySelectorAll('[dir="auto"]').length,
        ariaLabel: scroller.querySelectorAll('[aria-label]').length,
        img: scroller.querySelectorAll('img').length,
      };
    }
    return {
      host: location.hostname,
      path: location.pathname.replace(/\d+/g, 'N'),
      method, grids, scopeCounts,
      scrollCandidates: cands.slice(0, 5).map(({ el, ...c }) => c),
      list, rows, getRows, scroller, scrollInfo, selectorCounts,
    };
  }

  function rowCount(ctx) {
    return ctx.getRows().length;
  }

  function toTop(sc) {
    const reverse = getComputedStyle(sc).flexDirection === 'column-reverse';
    sc.scrollTop = reverse ? -sc.scrollHeight : 0;
  }

  function waitFor(cond, timeout, root) {
    return new Promise((res) => {
      let finished = false;
      const done = (v) => {
        if (finished) return;
        finished = true;
        mo.disconnect(); clearTimeout(timer); clearInterval(iv);
        res(v);
      };
      const mo = new MutationObserver(() => { if (cond()) done(true); });
      const timer = setTimeout(() => done(cond()), timeout);
      const iv = setInterval(() => { if (cond()) done(true); }, 250);
      mo.observe(root || document.body, { childList: true, subtree: true });
      if (cond()) done(true);
    });
  }

  // ---------------------------------------------------------------- download
  function download(name, obj) {
    const json = JSON.stringify(obj, null, 2);
    try { if (typeof copy === 'function') copy(json); } catch { /* ignore */ }
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    console.log(`%c[FBX] ${name} download হয়েছে (clipboard-এও copy করা হয়েছে, যদি সম্ভব হয়)`, 'color:#0a0');
  }

  // ---------------------------------------------------------------- inspect
  function inspectRow(row, rowFiber) {
    const levels = [];
    const start =
      row.querySelector('[dir="auto"]') || row.querySelector('img') || row.lastElementChild || row;
    let f = fiberOf(start);
    let passedRow = false;
    let afterRow = 0;
    for (let i = 0; f && i < 60; i++, f = f.return) {
      if (f === rowFiber) passedRow = true;
      if (passedRow && afterRow++ > 15) break;
      const props = f.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const hits = [];
      findInteresting(props, 'props', 3, hits, new WeakSet());
      if (hits.length) {
        levels.push({
          level: i,
          relToRow: passedRow ? 'row-or-above' : 'inside-row',
          name: fiberName(f),
          hasTs: hits.some(([, v]) => isTs(v)),
          hits: hits.slice(0, 40),
          _props: props,
        });
      }
    }
    return levels;
  }

  function inspect(sample = 12) {
    const fm = buildFiberMap();
    console.log('[FBX] fiber map:', fm);
    const ctx = locate();
    if (!ctx.method) {
      console.warn('[FBX] message list পাওয়া যায়নি। FBX.pick() চালিয়ে একটা message-এ ক্লিক করো, তারপর আবার FBX.inspect()।', ctx);
    } else {
      console.log(`[FBX] method=${ctx.method}, rows=${ctx.rows.length}`);
    }
    const rows = ctx.rows;
    const picks = [];
    const contentful = rows
      .map((r, i) => [r, i])
      .filter(([r]) => (r.innerText || '').trim().length > 0 || r.querySelector('img'))
      .map(([, i]) => i);
    const pool = contentful.length ? contentful : rows.map((_, i) => i);
    const step = Math.max(1, Math.floor(pool.length / sample));
    for (let j = pool.length - 1; j >= 0 && picks.length < sample; j -= step) picks.push(pool[j]);

    const rowReports = [];
    let best = null;
    for (const i of picks) {
      const row = rows[i];
      const levels = inspectRow(row, fiberOf(row));
      const r = {
        rowIndex: i,
        textLen: (row.innerText || '').length,
        imgs: row.querySelectorAll('img').length,
        audio: row.querySelectorAll('audio').length,
        video: row.querySelectorAll('video').length,
        ariaLabelled: row.querySelectorAll('[aria-label]').length,
        hasFiber: !!fiberOf(row),
        levels: levels.map(({ _props, ...l }) => l),
      };
      rowReports.push(r);
      const tsLevel = levels.find((l) => l.hasTs);
      if (tsLevel && !best) {
        best = { rowIndex: i, level: tsLevel.level, name: tsLevel.name, shape: shape(tsLevel._props, 4) };
      }
    }
    const report = {
      probe: 'inspect', version: VERSION, at: new Date().toISOString(),
      host: ctx.host, path: ctx.path, method: ctx.method, grids: ctx.grids,
      scopeCounts: ctx.scopeCounts, scrollCandidates: ctx.scrollCandidates, fiberMap: fiberMapInfo,
      rowsInDom: rows.length, scrollInfo: ctx.scrollInfo, selectorCounts: ctx.selectorCounts,
      heapMB: heapMB(),
      verdict: best
        ? 'OK: React props-এ timestamp পাওয়া গেছে (D1 সম্ভব)'
        : 'NO-TS: props-এ timestamp পাওয়া যায়নি → fallback (aria/tooltip) লাগবে',
      bestPropsShape: best,
      rows: rowReports,
    };
    console.log('%c[FBX] inspect:', 'font-weight:bold', report.verdict, report);
    download('probe-inspect.json', report);
    return report;
  }

  // ---------------------------------------------------------------- persistent logger
  const Log = {
    read() {
      try { return JSON.parse(localStorage.getItem(LS_KEY)) || { sessions: [] }; }
      catch { return { sessions: [] }; }
    },
    write(d) {
      try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch { /* quota */ }
    },
  };
  let logger = null;

  function logStart({ guard = false, intervalSec = 30 } = {}) {
    if (logger) { console.log('[FBX] logger আগেই চলছে'); return logger; }
    const d = Log.read();
    const nav = performance.getEntriesByType('navigation')[0];
    const s = {
      id: now(), startedAt: new Date().toISOString(), version: VERSION,
      host: location.hostname, path: location.pathname.replace(/\d+/g, 'N'),
      navType: nav ? nav.type : null,
      wasDiscarded: 'wasDiscarded' in document ? document.wasDiscarded : null,
      guard, events: [],
    };
    d.sessions.push(s);
    if (d.sessions.length > 20) d.sessions.shift();
    const push = (kind, detail = {}) => {
      let rows = null;
      try { rows = rowCount(locate()); } catch { /* ignore */ }
      s.events.push({ t: now(), iso: new Date().toISOString(), kind, heapMB: heapMB(), rows, vis: document.visibilityState, ...detail });
      if (s.events.length > 600) s.events.splice(0, s.events.length - 600);
      Log.write(d);
    };
    const trim = (x) => String(x || '').slice(0, 200);
    const handlers = {
      visibilitychange: () => push('visibility'),
      freeze: () => push('freeze'),          // Chrome tab freeze (Memory Saver/discard-এর লক্ষণ)
      resume: () => push('resume'),
      online: () => push('online'),
      offline: () => push('offline'),
      pagehide: (e) => push('pagehide', { persisted: e.persisted }),
      error: (e) => push('error', { msg: trim(e.message), src: (() => { try { return new URL(e.filename).hostname; } catch { return ''; } })() }),
      unhandledrejection: (e) => push('rejection', { msg: trim(e.reason && (e.reason.message || e.reason)) }),
      beforeunload: (e) => {
        push('beforeunload', { guard });
        if (guard) { e.preventDefault(); e.returnValue = ''; }
      },
    };
    for (const [ev, fn] of Object.entries(handlers)) {
      const target = ev === 'visibilitychange' || ev === 'freeze' || ev === 'resume' ? document : window;
      target.addEventListener(ev, fn, true);
    }
    const iv = setInterval(() => push('heartbeat'), intervalSec * 1000);
    push('start');
    logger = { s, push, stop() { clearInterval(iv); for (const [ev, fn] of Object.entries(handlers)) { (ev === 'visibilitychange' || ev === 'freeze' || ev === 'resume' ? document : window).removeEventListener(ev, fn, true); } logger = null; } };
    console.log(`%c[FBX] logger চালু (navType=${s.navType}, wasDiscarded=${s.wasDiscarded}, guard=${guard})`, 'color:#06c');
    if (guard) console.log('%c[FBX] guard: এখন chat-এর ফাঁকা জায়গায় একবার ক্লিক করো (Chrome-এর dialog দেখাতে user-click লাগে)। Reload dialog এলে "Cancel" চাপবে, তারপর দেখবে page ঠিক চলছে কিনা।', 'color:#c60');
    return logger;
  }

  function report() {
    const d = Log.read();
    const summary = d.sessions.map((s, i) => {
      const ev = s.events;
      const first = ev[0], last = ev[ev.length - 1];
      const next = d.sessions[i + 1];
      return {
        startedAt: s.startedAt,
        durationMin: first && last ? +((last.t - first.t) / 60000).toFixed(1) : 0,
        heapStartMB: first && first.heapMB, heapEndMB: last && last.heapMB,
        rowsEnd: last && last.rows,
        endedWith: last && last.kind,
        sawBeforeunload: ev.some((e) => e.kind === 'beforeunload'),
        sawFreeze: ev.some((e) => e.kind === 'freeze'),
        errors: ev.filter((e) => e.kind === 'error' || e.kind === 'rejection').length,
        hiddenEvents: ev.filter((e) => e.kind === 'visibility' && e.vis === 'hidden').length,
        nextSessionNavType: next ? next.navType : '(এখনো নেই)',
        nextSessionWasDiscarded: next ? next.wasDiscarded : null,
        last8: ev.slice(-8).map((e) => `${e.iso.slice(11, 19)} ${e.kind} heap=${e.heapMB} rows=${e.rows} ${e.vis}`),
      };
    });
    console.log('%c[FBX] reload report', 'font-weight:bold');
    console.table(summary.map(({ last8, ...x }) => x));
    download('probe-reload-log.json', { probe: 'reload-log', version: VERSION, at: new Date().toISOString(), summary, raw: d });
    return summary;
  }

  function clearLog() { localStorage.removeItem(LS_KEY); console.log('[FBX] log মুছে ফেলা হয়েছে'); }

  // ---------------------------------------------------------------- scroll test / soak
  function neutralize(ctx, keepTop) {
    let rows = ctx.getRows();
    // DOM-এর ক্রম উল্টো হলে (column-reverse) উপরের (পুরোনো) row শেষে থাকে → উল্টে নাও
    const vis = rows.filter((r) => !r.dataset.fbxHidden);
    if (vis.length >= 2 && vis[0].getBoundingClientRect().top > vis[vis.length - 1].getBoundingClientRect().top) {
      rows = rows.slice().reverse();
    }
    let hidden = 0;
    for (let i = keepTop; i < rows.length; i++) {
      const r = rows[i];
      if (r.dataset.fbxHidden) continue;
      r.querySelectorAll('img').forEach((im) => { im.removeAttribute('srcset'); im.src = 'data:,'; });
      r.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); } catch { /* */ } m.removeAttribute('src'); });
      r.style.display = 'none';
      r.dataset.fbxHidden = '1';
      hidden++;
    }
    return hidden;
  }

  async function runScroll({ n = Infinity, minutes = Infinity, timeoutMs = 12000, neutralizeKeep = 0, label }) {
    stopFlag = false;
    let ctx = locate();
    if (!ctx.scroller) { console.warn('[FBX] scroll container পাওয়া যায়নি', ctx); return null; }
    const t0 = now();
    const results = [];
    let misses = 0;
    for (let i = 0; i < n && !stopFlag && now() - t0 < minutes * 60000; i++) {
      if (!ctx.scroller.isConnected || (ctx.list && !ctx.list.isConnected)) ctx = locate();
      if (!ctx.scroller) { console.warn('[FBX] scroller হারিয়ে গেছে'); break; }
      const before = rowCount(ctx);
      const idsBefore = seenIds.size;
      const sh0 = ctx.scroller.scrollHeight;
      const s = performance.now();
      // v0.6: আগে থেকেই top-এ থাকলে scrollTop=0 দিলে scroll event হয় না → FB load করে না (12s stall)।
      // তাই একটু নিচে নামিয়ে আবার top-এ।
      if (Math.abs(ctx.scroller.scrollTop) < 5) {
        ctx.scroller.scrollTop = getComputedStyle(ctx.scroller).flexDirection === 'column-reverse' ? -200 : 200;
        await new Promise((r) => requestAnimationFrame(r));
      }
      toTop(ctx.scroller);
      const grew = await waitFor(
        () => rowCount(ctx) > before || ctx.scroller.scrollHeight > sh0 + 5,
        timeoutMs * (misses + 1),
        ctx.scroller,
      );
      await sleep(150); // batch পুরোটা বসতে দাও
      const after = rowCount(ctx);
      collectIds(ctx); // FB নিজেই row virtualize করে, তাই row-সংখ্যা নয়, নতুন messageId গোনা
      let hidden = 0;
      if (neutralizeKeep > 0) hidden = neutralize(ctx, neutralizeKeep);
      results.push({ i, ms: Math.round(performance.now() - s), added: after - before, newMsgs: seenIds.size - idsBefore, uniqueTotal: seenIds.size, rows: after, hidden, heapMB: heapMB(), grew });
      if (logger && i % 10 === 0) logger.push('scroll', { i, rows: after });
      if (i % 10 === 0) console.log(`[FBX] ${label} #${i}: rows=${after} heap=${heapMB()}MB`);
      if (!grew || seenIds.size === idsBefore) {
        misses++;
        if (misses >= 3) { console.warn('[FBX] পরপর ৩ বার নতুন কিছু আসেনি → chat-এর শুরু অথবা stall'); break; }
      } else misses = 0;
      await sleep(200 + Math.random() * 300); // jitter
    }
    const ok = results.filter((r) => r.newMsgs > 0);
    const avgMs = ok.length ? Math.round(ok.reduce((a, r) => a + r.ms, 0) / ok.length) : null;
    const avgAdded = ok.length ? +(ok.reduce((a, r) => a + r.newMsgs, 0) / ok.length).toFixed(1) : null;
    const summary = {
      probe: label, version: VERSION, at: new Date().toISOString(),
      batches: results.length, avgMsPerBatch: avgMs, avgRowsPerBatch: avgAdded,
      estMinutesFor15k: avgMs && avgAdded ? +((15000 / avgAdded) * (avgMs + 450) / 60000).toFixed(1) : null,
      heapStartMB: results[0] && results[0].heapMB, heapEndMB: results.length ? results[results.length - 1].heapMB : null,
      finalRows: results.length ? results[results.length - 1].rows : null,
      stoppedBy: stopFlag ? 'FBX.stop()' : misses >= 3 ? '3 misses' : 'limit',
      results,
    };
    console.table(results.slice(-30));
    console.log(`%c[FBX] ${label}: avg ${avgMs}ms/batch, ${avgAdded} rows/batch, 15k ≈ ${summary.estMinutesFor15k} মিনিট`, 'font-weight:bold');
    download(`probe-${label}.json`, summary);
    return summary;
  }

  function scrollTest(n = 20) {
    return runScroll({ n, label: 'scrolltest' });
  }

  function soak({ minutes = 25, keep = 80, guard = false } = {}) {
    logStart({ guard });
    return runScroll({ minutes, neutralizeKeep: keep, label: 'soak' });
  }

  // ---------------------------------------------------------------- diag (v0.3)
  // সময়/তারিখের token রাখে, বাকি সব শব্দ x-এর দৈর্ঘ্যে ঢাকা (message-এর লেখা বের হয় না)
  const KEEP_TOKEN = new RegExp(
    '^(\\d{1,2}:\\d{2}(:\\d{2})?|[০-৯]{1,2}:[০-৯]{2}|\\d{1,4}|[০-৯]{1,4}|[AaPp]\\.?[Mm]\\.?|' +
    'jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?|' +
    'mon(day)?|tue(s(day)?)?|wed(nesday)?|thu(r(s(day)?)?)?|fri(day)?|sat(urday)?|sun(day)?|today|yesterday|at|sent|you|' +
    'gmt[+-]?\\d*|পূর্বাহ্ণ|অপরাহ্ণ|আজ|গতকাল|জানুয়ারী|ফেব্রুয়ারী|মার্চ|এপ্রিল|মে|জুন|জুলাই|আগস্ট|সেপ্টেম্বর|অক্টোবর|নভেম্বর|ডিসেম্বর|' +
    'শনিবার|রবিবার|সোমবার|মঙ্গলবার|বুধবার|বৃহস্পতিবার|শুক্রবার)$', 'i');
  function maskText(s) {
    return String(s || '')
      .slice(0, 300)
      .split(/(\s+|[,.:;!?()\[\]·•\-–—/])/)
      .map((t) => (!t || /^\s+$/.test(t) || /^[,.:;!?()\[\]·•\-–—/]$/.test(t) || KEEP_TOKEN.test(t) ? t : 'x'.repeat(Math.min(t.length, 12))))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function keyScanIn(nodes) {
    const prefixes = {}; let withKeys = 0, scanned = 0;
    for (const n of nodes) {
      scanned++;
      const ks = Object.getOwnPropertyNames(n).filter((k) => k.startsWith('_') || k.startsWith('$'));
      const syms = Object.getOwnPropertySymbols(n).length;
      if (ks.length || syms) withKeys++;
      for (const k of ks) { const p = k.replace(/\$.*/, '$*'); prefixes[p] = (prefixes[p] || 0) + 1; }
      if (syms) prefixes['<symbol>'] = (prefixes['<symbol>'] || 0) + syms;
    }
    return { scanned, withKeys, prefixes };
  }

  async function hover(el) {
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, composed: true, clientX: r.left + 8, clientY: r.top + r.height / 2, view: window };
    for (const t of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
      el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, o) : new MouseEvent(t, o));
    }
    await sleep(1300);
    const tips = [...document.querySelectorAll('[role="tooltip"]')]
      .map((x) => maskText(x.innerText))
      .filter(Boolean);
    for (const t of ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']) {
      el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, o) : new MouseEvent(t, o));
    }
    await sleep(300);
    return tips;
  }

  async function diag({ tooltipN = 5 } = {}) {
    const ctx = locate();
    console.log(`[FBX] diag শুরু (method=${ctx.method}, rows=${ctx.rows.length}) — tooltip test-এর সময় mouse নাড়িও না`);
    const rowsSubtree = ctx.rows.flatMap((r) => [r, ...r.querySelectorAll('*')]);
    const ancestors = [];
    if (ctx.rows[0]) for (let n = ctx.rows[0].parentElement; n && ancestors.length < 30; n = n.parentElement) ancestors.push(n);
    const all = [...document.querySelectorAll('*')];

    // সবচেয়ে পুরোনো ৮টা + সবচেয়ে নতুন ৮টা (scroll-এর পর পুরোনো তারিখের format দেখা যায়)
    const sampleRows = ctx.rows.length > 16 ? [...ctx.rows.slice(0, 8), ...ctx.rows.slice(-8)] : ctx.rows;
    const rows = sampleRows.map((r) => ({
      dataScope: r.getAttribute('data-scope'),
      ownAria: maskText(r.getAttribute('aria-label')),
      innerAria: [...r.querySelectorAll('[aria-label]')].slice(0, 6).map((n) => ({
        role: n.getAttribute('role'), tag: n.tagName.toLowerCase(), label: maskText(n.getAttribute('aria-label')),
      })),
      roles: countBy(r.querySelectorAll('[role]'), (n) => n.getAttribute('role')),
      imgAlt: [...r.querySelectorAll('img')].slice(0, 3).map((i) => maskText(i.alt)),
      textMasked: maskText(r.innerText).slice(0, 120),
    }));
    const dateBreaks = [...document.querySelectorAll('[data-scope="date_break"]')].map((d) => maskText(d.innerText));

    const tooltip = [];
    const targets = ctx.rows.filter((r) => (r.innerText || '').trim()).slice(-tooltipN);
    for (const r of targets) {
      r.scrollIntoView({ block: 'center' });
      await sleep(300);
      const el = r.querySelector('[dir="auto"]') || r.querySelector('[role="article"]') || r;
      tooltip.push({ target: el.tagName.toLowerCase() + (el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : ''), tips: await hover(el) });
    }

    const out = {
      probe: 'diag', version: VERSION, at: new Date().toISOString(), method: ctx.method,
      keyScan: {
        rowsSubtree: keyScanIn(rowsSubtree),
        rowAncestors: keyScanIn(ancestors),
        wholeDocFirst4000: keyScanIn(all.slice(0, 4000)),
        totalElements: all.length,
      },
      hasReactDevtoolsHook: !!window.__REACT_DEVTOOLS_GLOBAL_HOOK__,
      rows, dateBreaks, tooltip,
    };
    console.log('[FBX] diag:', out);
    download('probe-diag.json', out);
    return out;
  }

  // ---------------------------------------------------------------- message object (v0.5)
  // row-এর ভেতর থেকে উপরে উঠে প্রথম props.message (messageId সহ) খোঁজে
  function messageOf(row) {
    const start = row.querySelector('[dir="auto"]') || row.querySelector('img') || row.lastElementChild || row;
    let f = fiberOf(start) || fiberOf(row);
    for (let i = 0; f && i < 60; i++, f = f.return) {
      const p = f.memoizedProps;
      if (p && p.message && typeof p.message === 'object' && 'messageId' in p.message) return p.message;
    }
    return null;
  }

  const seenIds = new Set();
  function collectIds(ctx) {
    buildFiberMap();
    for (const r of ctx.getRows()) {
      const m = messageOf(r);
      if (m && m.messageId) seenIds.add(m.messageId);
    }
  }

  // Lightspeed int64 = [high, low] → number
  function i64(v) {
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') {
      return v[0] * 4294967296 + (v[1] >>> 0);
    }
    return v;
  }
  const isoOf = (ms) => (typeof ms === 'number' && ms > 1e12 && ms < 2.5e12 ? new Date(ms).toISOString() : null);

  function decodeMsg(m, row) {
    const aria = row ? maskText(row.getAttribute('aria-label')) : '';
    return {
      timestampIso: isoOf(i64(m.timestampMs)),
      localTime: isoOf(i64(m.timestampMs)) ? new Date(i64(m.timestampMs)).toString().slice(0, 24) : null,
      ariaMasked: aria.slice(0, 40),
      senderIdLen: String(i64(m.senderId) || '').length,
      textLen: typeof m.text === 'string' ? m.text.length : null,
      editCount: i64(m.editCount),
      isUnsent: m.isUnsent, isForwarded: m.isForwarded,
      displayedContentTypes: i64(m.displayedContentTypes),
      messageRenderingType: i64(m.messageRenderingType),
      sendStatus: i64(m.sendStatus),
      hasReply: !!m.replySourceId,
      replySourceIso: isoOf(i64(m.replySourceTimestampMs)),
      replyType: i64(m.replyType), replySourceType: i64(m.replySourceType),
    };
  }

  function msgShape({ n = 8 } = {}) {
    buildFiberMap();
    const ctx = locate();
    const msgs = [];
    const pairs = [];
    const seen = new Set();
    for (const r of ctx.rows.slice().reverse()) {
      const m = messageOf(r);
      if (m && !seen.has(m.messageId)) { seen.add(m.messageId); msgs.push(m); pairs.push([m, r]); }
    }
    // সব message-এর key-এর union + প্রতিটা key-এর মানের ধরন
    const union = {};
    for (const m of msgs) {
      for (const k of Object.keys(m)) {
        const v = shape(m[k], 1);
        const t = v === null ? 'null' : Array.isArray(m[k]) ? 'array' : typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v);
        (union[k] = union[k] || new Set()).add(t);
      }
    }
    const unionOut = {};
    for (const [k, s] of Object.entries(union)) unionOut[k] = [...s].slice(0, 4);
    const out = {
      probe: 'msgshape', version: VERSION, at: new Date().toISOString(),
      fiberMap: fiberMapInfo, messagesFound: msgs.length,
      keyCount: Object.keys(unionOut).length,
      keys: unionOut,
      decoded: pairs.map(([m, r]) => decodeMsg(m, r)),
      samples: msgs.slice(0, n).map((m) => shape(m, 3, new WeakSet(), 200)),
    };
    console.log(`[FBX] msgShape: ${msgs.length} message, ${out.keyCount} key`, out);
    download('probe-msgshape.json', out);
    return out;
  }

  // ---------------------------------------------------------------- row subtree props (v0.6)
  // attachment / reaction / sticker / voice ইত্যাদির data message object-এ নেই →
  // row-এর পুরো fiber subtree-তে কোন prop key-এ আছে খোঁজা
  const ATT_RE = /attach|reaction|sticker|xma|image|photo|video|audio|voice|blob|media|preview|playable|filename|filesize|^url$|uri|emoji|gif|share|duration|participant|contact|displayname|^name$|avatar|profile/i;

  function rowData({ maxRows = 40 } = {}) {
    buildFiberMap();
    const ctx = locate();
    const rows = ctx.rows.filter((r) => r.getAttribute('aria-label') || r.querySelector('img'));
    const agg = {}; // path -> {count, types:Set, comps:Set}
    const perRow = [];
    for (const row of rows.slice(-maxRows)) {
      const rf = fiberOf(row);
      if (!rf) continue;
      const found = new Set();
      const stack = rf.child ? [rf.child] : [];
      let visited = 0;
      while (stack.length && visited < 4000) {
        const f = stack.pop();
        visited++;
        const p = f.memoizedProps;
        if (p && typeof p === 'object' && !p.$$typeof) {
          const comp = fiberName(f);
          const hits = [];
          findInterestingRe(p, 'props', 2, hits, new WeakSet(), ATT_RE);
          for (const [path, val] of hits) {
            const key = comp + ' :: ' + path;
            const a = (agg[key] = agg[key] || { count: 0, types: new Set() });
            a.count++;
            a.types.add(typeof val === 'object' ? JSON.stringify(val).slice(0, 60) : String(val));
            found.add(path.split('.').slice(-1)[0]);
          }
        }
        if (f.sibling) stack.push(f.sibling);
        if (f.child) stack.push(f.child);
      }
      perRow.push({
        imgs: row.querySelectorAll('img').length,
        audio: row.querySelectorAll('audio').length,
        video: row.querySelectorAll('video').length,
        ariaMasked: maskText(row.getAttribute('aria-label')).slice(0, 50),
        fibers: visited,
        keys: [...found].slice(0, 30),
      });
    }
    const aggOut = Object.entries(agg)
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 150)
      .map(([k, v]) => ({ where: k, count: v.count, values: [...v.types].slice(0, 3) }));
    const out = { probe: 'rowdata', version: VERSION, at: new Date().toISOString(), rows: perRow.length, agg: aggOut, perRow };
    console.log(`[FBX] rowData: ${perRow.length} row, ${aggOut.length} key-path`, out);
    download('probe-rowdata.json', out);
    return out;
  }

  function findInterestingRe(obj, path, depth, hits, seen, re) {
    if (!obj || typeof obj !== 'object' || depth < 0 || seen.has(obj)) return;
    if (obj.$$typeof || (typeof Node !== 'undefined' && obj instanceof Node)) return;
    seen.add(obj);
    for (const k of Object.keys(obj).slice(0, 60)) {
      if (k === 'children' || k === 'className' || k === 'xstyle' || k === 'style') continue;
      let v;
      try { v = obj[k]; } catch { continue; }
      const p = path + '.' + k;
      if (re.test(k)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) hits.push([p, 'obj{' + Object.keys(v).slice(0, 10).join(',') + '}']);
        else hits.push([p, Array.isArray(v) ? `arr[${v.length}]` : redact(v)]);
      }
      if (hits.length > 60) return;
      if (v && typeof v === 'object') findInterestingRe(v, p, depth - 1, hits, seen, re);
    }
  }

  // ---------------------------------------------------------------- pick (manual anchor)
  function pick() {
    console.log('%c[FBX] এখন chat-এর যেকোনো একটা message bubble-এর লেখার ওপর একবার ক্লিক করো…', 'color:#c60;font-weight:bold');
    return new Promise((res) => {
      const h = (e) => {
        e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
        document.removeEventListener('click', h, true);
        manualAnchor = e.target;
        const chain = [];
        for (let n = e.target; n && n !== document.body && chain.length < 40; n = n.parentElement) {
          const cs = getComputedStyle(n);
          chain.push({
            tag: n.tagName.toLowerCase(), role: n.getAttribute('role'),
            dataScope: n.getAttribute('data-scope'),
            ariaLabelLen: (n.getAttribute('aria-label') || '').length,
            children: n.childElementCount, overflowY: cs.overflowY, flexDir: cs.flexDirection,
            scrollable: n.scrollHeight > n.clientHeight + 50, hasFiber: !!fiberOf(n),
          });
        }
        const ctx = locate();
        const out = { probe: 'pick', version: VERSION, at: new Date().toISOString(), method: ctx.method, rowsFound: ctx.rows.length, chain };
        console.log(`[FBX] pick: method=${ctx.method}, rows=${ctx.rows.length}`, out);
        download('probe-pick.json', out);
        res(out);
      };
      document.addEventListener('click', h, true);
    });
  }

  window.FBX = {
    VERSION, inspect, diag, msgShape, rowData, scrollTest, soak, logStart, report, clearLog, pick,
    stop() { stopFlag = true; console.log('[FBX] থামানো হচ্ছে…'); },
    _locate: locate,
    _mask: maskText,
    _i64: i64,
  };
  console.log(`%c[FBX] Probe v${VERSION} লোড হয়েছে। শুরু: FBX.inspect()`, 'color:#0a0;font-weight:bold');
})();
