// chat.json বানানো — popup (Export) আর viewer (PDF-এর ভেতরে attachment) দুজনেই ব্যবহার করে।
// ctx = { thread, last } (last = engine-এর শেষ status, captureComplete বোঝার জন্য)
// E2EE-র decrypt-হওয়ার-আগের লেখা ("<id>##<id><base64><id>##<id>") → aria-label-এর লেখা
const FBX_CIPHER_RE = /^\d{5,}##\d{5,}[A-Za-z0-9+/=]{16,}\d{5,}##\d{5,}$/;
function FBX_fixText(m) {
  if (!m || typeof m.text !== 'string' || !FBX_CIPHER_RE.test(m.text)) return m;
  const a = /^At .+?, [^,:\n]{1,100}?: ([\s\S]*)$/.exec(m.aria || '');
  return { ...m, text: a && !FBX_CIPHER_RE.test(a[1]) ? a[1] : null, textWasEncrypted: true };
}

// আগে জমানো data-ও ঠিক করা: FB-এর notice (E2EE "New messages and calls are secured…", sender "a participant")
// message হিসেবে জমা থাকলে → system row (cover-এ তৃতীয় মানুষ নয়, bubble নয়)। শর্ত engine-এর isFbNotice-এর মতো।
const FBX_NOTICE_RE = /^(new )?messages and calls are secured with end-to-end encryption|^only people in this chat can read|এন্ড-টু-এন্ড এনক্রিপশন/i;
function FBX_fixNotice(m) {
  if (!m || m.type === 'system') return m;
  const txt = String(m.text || '').trim();
  const generic = /^a participant$/i.test(String(m.senderName || '').trim());
  const noAtt = !(m.attachments && m.attachments.length);
  if (!((generic && noAtt) || (!m.isSelf && FBX_NOTICE_RE.test(txt)))) return m;
  return { ...m, type: 'system', fbNotice: true, noticeSender: m.senderName || null, senderId: null, senderName: null, isSelf: false, reactions: [], reply: null };
}

// সব message ঠিক করা: notice, নিজের লেখা, তারপর reply-র quote (FB-এর replyMessageText-ও cipher হতে পারে)
// → যার reply, সেই message export-এ থাকলে তার আসল লেখা।
function FBX_fixAll(messages) {
  const fixed = messages.map((m) => FBX_fixNotice(FBX_fixText(m)));
  const textById = new Map(fixed.map((m) => [m.id, m.text]));
  return fixed.map((m) => {
    if (!m.reply || typeof m.reply.text !== 'string' || !FBX_CIPHER_RE.test(m.reply.text)) return m;
    const t = textById.get(m.reply.messageId);
    return { ...m, reply: { ...m.reply, text: t && !FBX_CIPHER_RE.test(t) ? t : null, textWasEncrypted: true } };
  });
}

function FBX_buildExport(meta, messages, mediaMeta, runLog = [], ctx = {}) {
  messages = FBX_fixAll(messages);
  const thread = ctx.thread || (meta && meta.thread) || null;
  const last = ctx.last || null;
  const names = (meta && meta.names) || {};
  const selfId = meta && meta.selfId;
  messages.sort((a, b) =>
    (a.timestampMs ?? 0) - (b.timestampMs ?? 0) ||
    String(a.sortKey?.[0] ?? '').localeCompare(String(b.sortKey?.[0] ?? ''), undefined, { numeric: true }) ||
    String(a.sortKey?.[1] ?? '').localeCompare(String(b.sortKey?.[1] ?? ''), undefined, { numeric: true }));

  const ids = new Set(messages.map((m) => m.id));
  const people = new Map();
  let unsent = 0, edited = 0, replies = 0, forwarded = 0, attachments = 0, reacted = 0, system = 0;
  let mediaSaved = 0, mediaMissing = 0;
  const kinds = {};
  const types = {};
  const nameOf = (id) => (id && selfId && id === selfId ? 'You' : names[id] || null);
  const out = messages.map((m, idx) => {
    types[m.type || 'text'] = (types[m.type || 'text'] || 0) + 1;
    if (m.type === 'system') { system++; const { thread: _t, ...r } = m; return { seq: idx + 1, ...r }; }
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
    const atts = (m.attachments || []).map((a) => {
      attachments++; kinds[a.kind] = (kinds[a.kind] || 0) + 1;
      if (!a.mediaKey) return a;
      const mm = mediaMeta[a.mediaKey];
      const status = mm && mm.ok ? 'saved' : mm ? 'failed' : 'missing';
      if (status === 'saved') mediaSaved++; else mediaMissing++;
      return { ...a, status, savedMime: mm && mm.mime, savedSize: mm && mm.size, error: (mm && mm.error) || undefined };
    });
    if ((m.reactions || []).length) reacted++;
    const { thread: _t, fiberHints: _h, ...rest } = m;
    return {
      seq: idx + 1,
      ...rest,
      isSelf,
      senderName,
      attachments: atts,
      reactions: (m.reactions || []).map((r) => ({ ...r, byName: nameOf(r.byId) })),
      reply: m.reply ? { ...m.reply, toName: nameOf(m.reply.toUserId), inExport: ids.has(m.reply.messageId) } : null,
    };
  });

  return {
    format: 'fbx-chat',
    formatVersion: 1,
    exporter: 'ChatKeep ' + chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    thread,
    selfId: selfId || null,
    participants: [...people.values()].filter((p) => p.id).sort((a, b) => b.messageCount - a.messageCount),
    stats: {
      messages: out.length,
      first: out[0]?.time ?? null,
      last: out[out.length - 1]?.time ?? null,
      types, unsent, edited, replies, forwarded, system,
      attachments, attachmentKinds: kinds, mediaSaved, mediaMissing, messagesWithReactions: reacted,
      captureComplete: !!(last && last.thread === thread && last.status === 'done'),
      lastRunStatus: last && last.thread === thread ? last.status : null,
    },
    notes: [
      'time = UTC ISO; timestampMs = epoch ms (FB-এর নিজের মান)।',
      'seq = ক্রমিক নম্বর। type = text | image | video | voice | sticker | gif | share | link | file | unsent | system।',
      'attachments[].mediaKey = Export media-র file-এর নাম (<mediaKey>.<ext>); status = saved | failed | missing। fb = FB-এর attachment-এর সব field।',
      'reactions = [{emoji, byId, byName, time}]। system = call log/nickname ইত্যাদি (সময় আনুমানিক, কাছের message থেকে)।',
      'raw = FB message object-এর সব primitive field (int64 decode করা)।',
      'runLog = run-এর ঘটনা (start, reload, reload-blocked, resume, stall, end) — reload-এর কারণ বোঝার জন্য।',
    ],
    runLog,
    messages: out,
  };
}
