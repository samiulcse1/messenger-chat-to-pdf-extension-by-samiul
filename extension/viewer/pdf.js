// PDF pipeline (README §5F, D8–D11):
//  ১) page-এর প্রতিটা ভাগ (section.chunk) আলাদা করে Chrome-এর print engine-এ (Page.printToPDF) — বড় chat-এ renderer যেন memory-তে না ফাটে
//  ২) pdf-lib দিয়ে সব ভাগ জোড়া → একটাই PDF
//  ৩) জোড়ার পর: reply link (ভাগ পেরিয়েও), মাস/দিন bookmark, পুরো PDF-এ page নম্বর
//  ৪) voice, video আর chat.json PDF-এর ভেতরে attachment (Adobe/Foxit-এ খোলে; Chrome-এর viewer খোলে না)
//  ৫) একটাই folder-এ download: Downloads/<folder>/chat.pdf + chat.json + media/…
// নিজের extension page-এ debugger attach না হলে → window.print() fallback (তখন একটা pass, attachment ছাড়া)।
(() => {
  const { PDFDocument, PDFName, PDFString, PDFHexString, PDFArray, PDFDict, PDFNumber, PDFNull, PDFRef, StandardFonts, rgb } = PDFLib;
  const progress = (t) => { document.getElementById('progress').textContent = t; };
  const MB = (n) => (n / 1048576).toFixed(1) + ' MB';
  const ATTACH_TOTAL_MAX = 400 * 1048576; // PDF-এর ভেতরে মোট file-এর সীমা
  const ATTACH_ONE_MAX = 100 * 1048576;   // একটা video-র সীমা

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function concat(parts, total) {
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));

  async function decodeImages(root) {
    for (const im of root.querySelectorAll('img')) {
      im.loading = 'eager';
      try { await im.decode(); } catch { /* ভাঙা ছবি বাদ */ }
    }
  }

  // "PDF ছোট": বড় ছবি (>1600px বা >400KB) → 1600px JPEG (q 0.82) শুধু print-এর সময়; পরে আসল ছবি ফেরত (README §5E)
  async function shrinkImages(root) {
    const done = [];
    for (const im of root.querySelectorAll('img.photo')) {
      const big = im.naturalWidth > 1600 || Number(im.dataset.size || 0) > 400000;
      if (!big || !im.naturalWidth) continue;
      const scale = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * scale); c.height = Math.round(im.naturalHeight * scale);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
      if (!blob || blob.size >= Number(im.dataset.size || Infinity)) continue;
      const url = URL.createObjectURL(blob);
      done.push([im, im.src, url]);
      im.src = url;
      try { await im.decode(); } catch { /* */ }
    }
    return () => { for (const [im, orig, url] of done) { im.src = orig; URL.revokeObjectURL(url); } };
  }

  async function printChunk(target) {
    const res = await chrome.debugger.sendCommand(target, 'Page.printToPDF', {
      printBackground: true, preferCSSPageSize: true, transferMode: 'ReturnAsStream', displayHeaderFooter: false,
    });
    const parts = [];
    let total = 0;
    for (;;) {
      const r = await chrome.debugger.sendCommand(target, 'IO.read', { handle: res.stream, size: 4 * 1048576 });
      const bytes = r.base64Encoded ? b64ToBytes(r.data) : new TextEncoder().encode(r.data);
      parts.push(bytes); total += bytes.length;
      if (r.eof) break;
    }
    await chrome.debugger.sendCommand(target, 'IO.close', { handle: res.stream });
    return concat(parts, total);
  }

  // ---------- named destination (Chrome = Skia: catalog /Dests dict; অন্যরা /Names → /Dests tree)
  function nameText(o) {
    if (!o) return null;
    if (o instanceof PDFName) return (o.decodeText ? o.decodeText() : o.asString().slice(1)).replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    if (o instanceof PDFString || o instanceof PDFHexString) return o.decodeText();
    return null;
  }
  function destArray(ctx, v) {
    let o = v instanceof PDFRef ? ctx.lookup(v) : v;
    if (o instanceof PDFDict) o = o.lookup(PDFName.of('D'));
    if (o instanceof PDFRef) o = ctx.lookup(o);
    return o instanceof PDFArray ? o : null;
  }
  function collectDests(doc, cb) {
    const ctx = doc.context;
    const cat = doc.catalog;
    const dests = cat.lookup(PDFName.of('Dests'));
    if (dests instanceof PDFDict) {
      for (const [k, v] of dests.entries()) { const a = destArray(ctx, v); if (a) cb(nameText(k), a); }
    }
    const names = cat.lookup(PDFName.of('Names'));
    const tree = names instanceof PDFDict ? names.lookup(PDFName.of('Dests')) : null;
    const walk = (node, depth) => {
      if (!(node instanceof PDFDict) || depth > 20) return;
      const arr = node.lookup(PDFName.of('Names'));
      if (arr instanceof PDFArray) {
        for (let i = 0; i + 1 < arr.size(); i += 2) {
          const a = destArray(ctx, arr.get(i + 1));
          if (a) cb(nameText(arr.lookup(i)), a);
        }
      }
      const kids = node.lookup(PDFName.of('Kids'));
      if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) walk(kids.lookup(i), depth + 1);
    };
    walk(tree, 0);
  }
  const numOrNull = (o) => (o instanceof PDFNumber ? o.asNumber() : null);

  // link annotation কোথায় যেতে চায় (name)
  function linkTargetName(d) {
    const dest = d.lookup(PDFName.of('Dest'));
    if (dest) return nameText(dest);
    const a = d.lookup(PDFName.of('A'));
    if (!(a instanceof PDFDict)) return null;
    const s = a.lookup(PDFName.of('S'));
    if (s === PDFName.of('GoTo')) return nameText(a.lookup(PDFName.of('D')));
    if (s === PDFName.of('URI')) {
      const u = nameText(a.lookup(PDFName.of('URI'))) || '';
      let m = /^https:\/\/fbx\.invalid\/(m\d+)$/.exec(u); // ভাগের বাইরের reply (print-এর সময় বদলানো)
      if (m) return m[1];
      m = /^chrome-extension:\/\/[^#]+#(.+)$/.exec(u);
      if (m) return m[1];
    }
    return null;
  }

  function fixLinks(out, destMap) {
    const pages = out.getPages();
    let fixed = 0, dropped = 0;
    for (const page of pages) {
      const annots = page.node.lookup(PDFName.of('Annots'));
      if (!(annots instanceof PDFArray)) continue;
      const keep = [];
      for (let i = 0; i < annots.size(); i++) {
        const ref = annots.get(i);
        const d = annots.lookup(i);
        if (!(d instanceof PDFDict) || d.lookup(PDFName.of('Subtype')) !== PDFName.of('Link')) { keep.push(ref); continue; }
        const name = linkTargetName(d);
        if (!name) { keep.push(ref); continue; } // বাইরের web link যেমন আছে
        const t = destMap.get(name);
        if (t) {
          d.delete(PDFName.of('A'));
          d.set(PDFName.of('Dest'), out.context.obj([pages[t.page].ref, PDFName.of('XYZ'), PDFNull, t.y == null ? PDFNull : PDFNumber.of(t.y), PDFNull]));
          keep.push(ref); fixed++;
        } else if (/^m\d+$|^mon-|^day-/.test(name)) {
          dropped++; // লক্ষ্য পাওয়া যায়নি → মরা link বাদ
        } else keep.push(ref);
      }
      page.node.set(PDFName.of('Annots'), out.context.obj(keep));
    }
    return { fixed, dropped };
  }

  // মাস → দিন bookmark
  function buildOutline(out, items, destMap) {
    const ctx = out.context;
    const pages = out.getPages();
    const destOf = (id) => {
      const t = destMap.get(id);
      return t ? ctx.obj([pages[t.page].ref, PDFName.of('XYZ'), PDFNull, t.y == null ? PDFNull : PDFNumber.of(t.y), PDFNull]) : null;
    };
    const rootRef = ctx.nextRef();
    const tops = [];
    for (const it of items) {
      const dest = destOf(it.id);
      if (!dest) continue;
      const node = { title: it.title, dest, kids: [] };
      if (it.level === 1 || !tops.length) tops.push(node); else tops[tops.length - 1].kids.push(node);
    }
    if (!tops.length) return 0;
    const make = (list, parentRef) => {
      const refs = list.map(() => ctx.nextRef());
      list.forEach((n, i) => {
        const d = ctx.obj({ Title: PDFHexString.fromText(n.title), Parent: parentRef, Dest: n.dest });
        if (i > 0) d.set(PDFName.of('Prev'), refs[i - 1]);
        if (i < list.length - 1) d.set(PDFName.of('Next'), refs[i + 1]);
        if (n.kids.length) {
          const kr = make(n.kids, refs[i]);
          d.set(PDFName.of('First'), kr[0]);
          d.set(PDFName.of('Last'), kr[kr.length - 1]);
          d.set(PDFName.of('Count'), PDFNumber.of(-n.kids.length)); // বন্ধ অবস্থায়
        }
        ctx.assign(refs[i], d);
      });
      return refs;
    };
    const topRefs = make(tops, rootRef);
    ctx.assign(rootRef, ctx.obj({ Type: 'Outlines', First: topRefs[0], Last: topRefs[topRefs.length - 1], Count: PDFNumber.of(tops.length) }));
    out.catalog.set(PDFName.of('Outlines'), rootRef);
    out.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
    return tops.length;
  }

  async function pageNumbers(out) {
    const font = await out.embedFont(StandardFonts.Helvetica);
    const pages = out.getPages();
    const n = pages.length;
    pages.forEach((p, i) => {
      const t = `${i + 1} / ${n}`;
      const w = font.widthOfTextAtSize(t, 8);
      p.drawText(t, { x: (p.getWidth() - w) / 2, y: 14, size: 8, font, color: rgb(0.55, 0.55, 0.55) });
    });
  }

  async function attachFiles(out) {
    const { meta, messages, mediaMeta, urls } = DATA;
    // chat.json (পুরো data, analysis-এর জন্য)
    const logs = (await FBX_DB.getLogs(thread)).map(({ id, ...l }) => ({ ...l, time: new Date(l.at).toISOString() }));
    const json = JSON.stringify(FBX_buildExport(meta, messages.slice(), mediaMeta, logs, { thread }), null, 1);
    await out.attach(new TextEncoder().encode(json), 'chat.json', { mimeType: 'application/json', description: 'পুরো chat-এর data (analysis-এর জন্য)', creationDate: new Date() });
    let total = 0, n = 0, skipped = 0;
    for (const m of messages) {
      for (const a of m.attachments || []) {
        if ((a.kind !== 'audio' && a.kind !== 'video') || !a.mediaKey || !urls[a.mediaKey]) continue;
        const u = urls[a.mediaKey];
        if ((u.size || 0) > ATTACH_ONE_MAX || total + (u.size || 0) > ATTACH_TOTAL_MAX) { skipped++; continue; }
        const bytes = new Uint8Array(await (await fetch(u.url)).arrayBuffer());
        const ext = (u.mime && ({ 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'video/mp4': 'mp4', 'video/webm': 'webm' }[u.mime] || u.mime.split('/')[1])) || 'bin';
        await out.attach(bytes, `${a.mediaKey}.${ext.replace(/[^a-z0-9]/gi, '')}`, {
          mimeType: u.mime || 'application/octet-stream',
          description: `${a.kind === 'audio' ? 'voice' : 'video'} · ${m.time || ''} · ${m.isSelf ? 'You' : (m.senderName || '')}`,
          creationDate: m.timestampMs ? new Date(m.timestampMs) : new Date(),
        });
        total += bytes.length; n++;
        if (n % 10 === 0) progress(`file ভেতরে বসছে: ${n} (${MB(total)})`);
      }
    }
    return { n, total, skipped };
  }

  // ---------- একটা folder-এ সব download (PDF, chat.json, media)
  const EXTS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/aac': 'aac', 'video/mp4': 'mp4', 'video/webm': 'webm' };
  const extFor = (mime) => (EXTS[mime] || (mime && mime.split('/')[1]) || 'bin').replace(/[^a-z0-9]/gi, '');
  const safe = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'chat';
  async function dl(blob, path) {
    const url = URL.createObjectURL(blob);
    try { await chrome.downloads.download({ url, filename: path, saveAs: false, conflictAction: 'uniquify' }); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 5 * 60000); }
  }
  async function saveFiles(folder) {
    const { meta, messages, mediaMeta } = DATA;
    const logs = (await FBX_DB.getLogs(thread)).map(({ id, ...l }) => ({ ...l, time: new Date(l.at).toISOString() }));
    const json = JSON.stringify(FBX_buildExport(meta, messages.slice(), mediaMeta, logs, { thread }), null, 1);
    await dl(new Blob([json], { type: 'application/json' }), `${folder}/chat.json`);
    let n = 0;
    await FBX_DB.eachMedia(thread, async (m) => {
      if (!m.blob) return;
      const sub = m.key.startsWith('avatar_') ? 'media/avatars' : 'media';
      await dl(m.blob, `${folder}/${sub}/${m.key.replace(/[^\w.@$-]/g, '_')}.${extFor(m.mime)}`);
      if (++n % 20 === 0) progress(`media download: ${n}…`);
    });
    return n;
  }

  // test-এর জন্য (node-এ merge যাচাই)
  window.FBX_pdfInternals = { collectDests, fixLinks, buildOutline, pageNumbers, linkTargetName, numOrNull };

  window.FBX_makePdf = async function () {
    const btn = document.getElementById('makePdf');
    const day = new Date().toISOString().slice(0, 10);
    const folder = safe(`Messenger chat - ${document.getElementById('tbTitle').textContent} - ${day}`);
    btn.disabled = true;
    const tab = await chrome.tabs.getCurrent();
    const target = { tabId: tab.id };
    const sections = [...document.querySelectorAll('section.chunk')];
    let attached = false;
    const t0 = Date.now();
    try {
      await chrome.debugger.attach(target, '1.3');
      attached = true;
      const out = await PDFDocument.create();
      const destMap = new Map();
      for (let k = 0; k < sections.length; k++) {
        progress(`PDF: ভাগ ${k + 1}/${sections.length} print হচ্ছে…`);
        sections.forEach((s, i) => s.classList.toggle('off', i !== k));
        // ভাগের বাইরের reply → চেনা যায় এমন URL (জোড়ার পর আসল page-এ link বসবে)
        const swapped = [];
        for (const a of sections[k].querySelectorAll('a.rl')) {
          const el = document.getElementById('m' + a.dataset.t);
          if (el && !sections[k].contains(el)) { swapped.push([a, a.getAttribute('href')]); a.setAttribute('href', 'https://fbx.invalid/m' + a.dataset.t); }
        }
        await decodeImages(sections[k]);
        const restore = document.getElementById('optCompress').checked ? await shrinkImages(sections[k]) : () => {};
        await frame();
        const bytes = await printChunk(target);
        restore();
        for (const [a, h] of swapped) a.setAttribute('href', h);
        progress(`PDF: ভাগ ${k + 1}/${sections.length} জোড়া হচ্ছে (${MB(bytes.length)})…`);
        const src = await PDFDocument.load(bytes);
        const base = out.getPageCount();
        const refIdx = new Map(src.getPages().map((p, i) => [p.ref.toString(), i]));
        collectDests(src, (name, arr) => {
          if (!name || destMap.has(name)) return;
          const pr = arr.get(0);
          const i = pr && refIdx.get(pr.toString());
          if (i == null) return;
          destMap.set(name, { page: base + i, y: numOrNull(arr.lookup(3)) });
        });
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach((p) => out.addPage(p));
      }
      sections.forEach((s) => s.classList.remove('off'));

      progress('PDF: link, bookmark আর page নম্বর বসছে…');
      const links = fixLinks(out, destMap);
      const marks = buildOutline(out, OUTLINE, destMap);
      await pageNumbers(out);
      let att = { n: 0, total: 0, skipped: 0 };
      if (document.getElementById('optAttach').checked) {
        progress('PDF: voice/video/chat.json ভেতরে বসছে…');
        att = await attachFiles(out);
      }
      out.setTitle(document.title);
      out.setSubject('Messenger chat export');
      out.setCreator('Messenger Chat Exporter ' + chrome.runtime.getManifest().version);
      out.setProducer('pdf-lib + Chrome print engine');
      out.setCreationDate(new Date());

      progress('PDF: file তৈরি হচ্ছে…');
      const bytes = await out.save({ addDefaultPage: false });
      await dl(new Blob([bytes], { type: 'application/pdf' }), `${folder}/chat.pdf`);
      progress('chat.json আর media download হচ্ছে…');
      const nMedia = await saveFiles(folder);
      const secs = Math.round((Date.now() - t0) / 1000);
      progress(`✓ Downloads/${folder}/ — chat.pdf (${MB(bytes.length)}, ${out.getPageCount()} page, bookmark ${marks} মাস, link ${links.fixed}` +
        `${att.n ? `, ভেতরে file ${att.n}` : ''}${att.skipped ? `, সীমার কারণে বাদ ${att.skipped}` : ''}) + chat.json + media ${nMedia}টা · ${secs}s`);
    } catch (e) {
      console.error(e);
      sections.forEach((s) => s.classList.remove('off'));
      if (!attached) {
        // PDF নিজে বানানো গেল না → অন্তত chat.json আর media folder-এ, তারপর print dialog
        try { await saveFiles(folder); } catch { /* */ }
        progress(`স্বয়ংক্রিয় PDF হয়নি (${(e && e.message) || e})। chat.json আর media গেছে Downloads/${folder}/-এ। Print dialog খুলছে: Destination = "Save as PDF", More settings → Background graphics ✓, তারপর একই folder-এ save করুন।`);
        setTimeout(() => window.print(), 800);
      } else {
        progress('PDF বানাতে সমস্যা: ' + ((e && e.message) || e));
      }
    } finally {
      if (attached) { try { await chrome.debugger.detach(target); } catch { /* */ } }
      btn.disabled = false;
    }
  };
})();
