// IndexedDB (extension origin) — background আর popup দুজনেই ব্যবহার করে।
// messages: key = id (FB messageId), index thread · threads: key = thread
const FBX_DB = (() => {
  const NAME = 'fbx';
  const VER = 3; // v2: media store · v3: thread_ts index + logs
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(NAME, VER);
      r.onupgradeneeded = (ev) => {
        const db = r.result;
        const tx = r.transaction;
        if (!db.objectStoreNames.contains('messages')) {
          db.createObjectStore('messages', { keyPath: 'id' }).createIndex('thread', 'thread');
        }
        if (!db.objectStoreNames.contains('threads')) db.createObjectStore('threads', { keyPath: 'thread' });
        // media: key = <messageId>_<index>, blob সহ (না পেলে error)
        if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'key' }).createIndex('thread', 'thread');
        // v3: সবচেয়ে পুরোনো message দ্রুত পাওয়া (reload-এর পর resume), আর run-এর log
        const ms = tx.objectStore('messages');
        if (!ms.indexNames.contains('thread_ts')) ms.createIndex('thread_ts', ['thread', 'timestampMs']);
        if (!db.objectStoreNames.contains('logs')) db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true }).createIndex('thread', 'thread');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => { dbp = null; rej(r.error); };
    });
    return dbp;
  }

  const done = (tx) => new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = tx.onabort = () => rej(tx.error);
  });
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  async function putBatch({ thread, selfId, names, messages }) {
    const db = await open();
    const tx = db.transaction(['messages', 'threads'], 'readwrite');
    const ms = tx.objectStore('messages');
    const ts = tx.objectStore('threads');
    for (const m of messages) {
      // আগের version থাকলে প্রথম দেখার সময় আর আগের text রেখে দাও (edit-এর ইতিহাস)
      const getR = ms.get(m.id);
      getR.onsuccess = () => {
        const old = getR.result;
        if (old) {
          m.firstCapturedAt = old.firstCapturedAt || old.capturedAt;
          if (old.mediaCapture && !m.mediaCapture) m.mediaCapture = old.mediaCapture;
          // decrypt-এর আগের লেখা (cipher) দিয়ে ভালো লেখা overwrite নয়
          if (m.text == null && old.text) m.text = old.text;
          const prev = old.previousTexts || [];
          if (old.text != null && old.text !== m.text && !prev.includes(old.text)) prev.push(old.text);
          if (prev.length) m.previousTexts = prev;
        } else m.firstCapturedAt = m.capturedAt;
        ms.put(m);
      };
    }
    const tr = ts.get(thread);
    tr.onsuccess = () => {
      const t = tr.result || { thread, names: {}, selfId: null, createdAt: Date.now() };
      if (selfId) t.selfId = selfId;
      Object.assign(t.names, names || {});
      t.updatedAt = Date.now();
      ts.put(t);
    };
    await done(tx);
  }

  async function count(thread) {
    const db = await open();
    return req(db.transaction('messages').objectStore('messages').index('thread').count(thread));
  }

  async function getThread(thread) {
    const db = await open();
    const t = await req(db.transaction('threads').objectStore('threads').get(thread));
    const messages = await req(db.transaction('messages').objectStore('messages').index('thread').getAll(thread));
    return { meta: t || null, messages };
  }

  async function listThreads() {
    const db = await open();
    return req(db.transaction('threads').objectStore('threads').getAll());
  }

  async function putMedia(rec) {
    const db = await open();
    const tx = db.transaction('media', 'readwrite');
    const st = tx.objectStore('media');
    const g = st.get(rec.key);
    g.onsuccess = () => {
      const old = g.result;
      if (old && old.blob && !rec.blob) return; // ভালো copy থাকলে error দিয়ে overwrite নয়
      st.put({ ...rec, savedAt: Date.now() });
    };
    await done(tx);
  }

  async function mediaStats(thread) {
    const db = await open();
    const all = await req(db.transaction('media').objectStore('media').index('thread').getAll(thread));
    let saved = 0, failed = 0, bytes = 0;
    for (const m of all) { if (m.blob) { saved++; bytes += m.size || 0; } else failed++; }
    return { saved, failed, bytes };
  }

  // key → {ok, mime, size, error} (export-এ attachment-এর status বসাতে)
  async function mediaMeta(thread) {
    const db = await open();
    const all = await req(db.transaction('media').objectStore('media').index('thread').getAll(thread));
    const out = {};
    for (const m of all) out[m.key] = { ok: !!m.blob, mime: m.mime || null, size: m.size || null, error: m.error || null };
    return out;
  }

  // একটা একটা করে (সব blob একসঙ্গে memory-তে না তুলে)
  async function eachMedia(thread, fn) {
    const db = await open();
    const keys = await req(db.transaction('media').objectStore('media').index('thread').getAllKeys(thread));
    for (const k of keys) {
      const m = await req(db.transaction('media').objectStore('media').get(k));
      if (m) await fn(m);
    }
  }

  // সংগ্রহ বন্ধ থাকায় যে media নামানো হয়নি (status 'off'), ধরন অনুযায়ী + তাদের মধ্যে সবচেয়ে নতুন সময়।
  // cursor দিয়ে এক এক করে (১৫ হাজার message-এও memory কম); popup শুধু run-এর বাইরে মাঝে মাঝে ডাকে।
  async function offStats(thread) {
    const db = await open();
    const idx = db.transaction('messages').objectStore('messages').index('thread');
    const out = { voice: 0, photo: 0, newestOffMs: null };
    return new Promise((res, rej) => {
      const c = idx.openCursor(IDBKeyRange.only(thread));
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur) { res(out); return; }
        const m = cur.value;
        for (const a of m.attachments || []) {
          if (a.status !== 'off') continue;
          if (a.kind === 'audio') out.voice++; else out.photo++;
          if (m.timestampMs && (out.newestOffMs == null || m.timestampMs > out.newestOffMs)) out.newestOffMs = m.timestampMs;
        }
        cur.continue();
      };
      c.onerror = () => rej(c.error);
    });
  }

  // thread-এর সবচেয়ে পুরোনো message-এর সময় (system row-এর সময় null, তাই index-এ নেই)
  async function oldestTs(thread) {
    const db = await open();
    const idx = db.transaction('messages').objectStore('messages').index('thread_ts');
    return new Promise((res, rej) => {
      const c = idx.openCursor(IDBKeyRange.bound([thread, 0], [thread, Number.MAX_SAFE_INTEGER]));
      c.onsuccess = () => res(c.result ? c.result.value.timestampMs : null);
      c.onerror = () => rej(c.error);
    });
  }

  async function addLog(rec) {
    const db = await open();
    const tx = db.transaction('logs', 'readwrite');
    tx.objectStore('logs').add({ at: Date.now(), ...rec });
    await done(tx);
  }
  async function getLogs(thread) {
    const db = await open();
    return req(db.transaction('logs').objectStore('logs').index('thread').getAll(thread));
  }

  async function clearThread(thread) {
    const db = await open();
    const tx = db.transaction(['messages', 'threads', 'media', 'logs'], 'readwrite');
    const lc = tx.objectStore('logs').index('thread').openKeyCursor(IDBKeyRange.only(thread));
    lc.onsuccess = () => { const c = lc.result; if (c) { tx.objectStore('logs').delete(c.primaryKey); c.continue(); } };
    const mc = tx.objectStore('media').index('thread').openKeyCursor(IDBKeyRange.only(thread));
    mc.onsuccess = () => { const c = mc.result; if (c) { tx.objectStore('media').delete(c.primaryKey); c.continue(); } };
    const idx = tx.objectStore('messages').index('thread');
    const cur = idx.openKeyCursor(IDBKeyRange.only(thread));
    cur.onsuccess = () => {
      const c = cur.result;
      if (c) { tx.objectStore('messages').delete(c.primaryKey); c.continue(); }
    };
    tx.objectStore('threads').delete(thread);
    await done(tx);
  }

  return { putBatch, count, getThread, listThreads, clearThread, putMedia, mediaStats, mediaMeta, eachMedia, oldestTs, offStats, addLog, getLogs };
})();
