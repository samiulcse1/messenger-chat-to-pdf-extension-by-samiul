// দুই ভাষা (English / বাংলা) — popup আর viewer দুজনেই ব্যবহার করে। ভাষা মনে থাকে storage.local settings.lang-এ।
const FBX_I18N = {
  bn: {
    appName: 'ChatKeep',
    tagline: 'পুরো conversation, একটা সুন্দর PDF-এ',
    st_idle: 'প্রস্তুত', st_nochat: 'chat খোলা নেই', st_running: 'চলছে…', st_done: 'শেষ ✓', st_stalled: 'থেমে আছে', st_stopped: 'থামানো', st_error: 'সমস্যা',
    s_stored: 'জমা message', s_batches: 'batch', s_oldest: 'সবচেয়ে পুরোনো', s_newest: 'সবচেয়ে নতুন',
    s_elapsed: 'সময় লেগেছে', s_media: 'media (save / ব্যর্থ)', s_missing: 'media পাওয়া যায়নি', s_heap: 'memory (FB tab)', s_resumed: 'reload-এর পর resume',
    o_resume: 'যেখানে থেমেছিলেন সেখান থেকে চালান', o_resume_sub: 'নিজে থেকে ঠিক হয়: আগের run থামানো থাকলে চালু, নতুন হলে বন্ধ (তখন সবচেয়ে নতুন message থেকে শুরু)',
    o_resume_from: 'চলবে {date}-এর আগের message থেকে (তার পরেরগুলো আগেই জমা, দ্রুত পার হবে)', o_resume_none: 'এই chat-এর কোনো data জমা নেই, তাই নতুন run সবচেয়ে নতুন message থেকে শুরু হবে',
    o_locked: '🔒 Run চলছে: এই run-এর setting দেখানো হচ্ছে; বদলাতে Stop করুন',
    o_speed: 'গতি', sp_safe: 'নিরাপদ', sp_balanced: 'স্বাভাবিক', sp_fast: 'দ্রুত',
    sp_safe_sub: 'ধীরে (batch-এর মাঝে ০.৬–১.২s): খুব বড় chat বা আগে block হলে', sp_balanced_sub: 'বেশিরভাগ chat-এর জন্য ঠিক (batch-এর মাঝে ০.২–০.৫s)', sp_fast_sub: 'সবচেয়ে দ্রুত (০.০৬–০.১৮s); FB "too fast" বললে নিরাপদ',
    sp_live: 'চলছে: FB গড়ে {ms}ms-এ উত্তর দিচ্ছে, গতি স্বাভাবিক', sp_live_slow: 'FB ধীর বা খালি উত্তর দিচ্ছে, তাই নিজে থেকে বিরতি ×{m} করা হয়েছে (ঠিক হলে আবার কমবে)',
    eta_left: 'আনুমানিক {d} বাকি', eta_rate: '{n} msg/মিনিট', eta_min: '{m} মিনিট', eta_hr: '{h} ঘণ্টা {m} মিনিট', eta_lt1: '১ মিনিটের কম',
    o_off_voice: 'আগের run-এ {n}টা voice তোলা হয়নি (তখন বন্ধ ছিল)। চালু করে নতুন run দিলে যোগ হবে', o_off_photo: 'আগের run-এ {n}টা ছবি/video তোলা হয়নি (তখন বন্ধ ছিল)। চালু করে নতুন run দিলে যোগ হবে',
    o_off_resume: '⚠ চালু থাকলে আগে তোলা অংশ দ্রুত পার হয়, তাই বাদ পড়া voice/ছবি আসবে না। ওগুলো চাইলে এটা বন্ধ করুন',
    g_noperm: '⚠ অনুমতি নেই', p_noperm: 'স্বয়ংক্রিয় PDF-এর জন্য Chrome-এর অনুমতি দেওয়া হয়নি, তাই print dialog খুলছে: Destination = "Save as PDF", More settings → Background graphics ✓।', o_guard_perm: 'চালু করলে Chrome একবারের জন্য অনুমতি চাইবে (page debugger) — শুধু এই tab-এ reload আটকাতে লাগে',
    g_canceled_t: 'উপরের হলুদ bar-এ Cancel চাপায় সুরক্ষা বন্ধ হয়ে গেছে; Stop → আবার Start দিলে ফিরবে', g_on: '✓ চালু', g_fail: '⚠ চালু হয়নি', g_canceled: '⚠ bar বন্ধ',
    pf_title: 'শুরু করবেন?', pf_cancel: 'বাতিল', pf_go: 'তবু শুরু করুন', pf_blocked: 'আগের run-এ FB বাধা দিয়েছিল — "নিরাপদ" গতি ভালো।', pf_voiceFast: '"দ্রুত" গতিতে কিছু voice ফসকাতে পারে — "স্বাভাবিক" ভালো।', pf_disk: 'Disk-এ মাত্র {gb} GB খালি — ছবি/voice-এর জায়গা কম পড়তে পারে।',
    pl_new: 'নতুন থেকে', pl_resume: 'থামার জায়গা থেকে', pl_guard: 'সুরক্ষা',
    set_run: 'Run-এর গতি', set_reset: 'Default-এ ফেরান', set_ok: '✓ সব setting ঠিক আছে', set_fixed: '⚠ {n}টা ভুল মান ঠিক করা হয়েছে', set_done: '✓ Default-এ ফেরানো হলো (ছবি চালু, voice বন্ধ, সুরক্ষা চালু, স্বাভাবিক গতি)',
    rc_use: 'পরামর্শ নিন', rc_block: 'পরামর্শ: "{s}" — আগের run-এ FB বাধা দিয়েছিল', rc_stall: 'পরামর্শ: "{s}" — আগের run-এ {n} বার আটকে গিয়েছিল', rc_clean: 'পরামর্শ: "{s}" — আগের run নিরাপদ গতিতে ঝামেলা ছাড়া শেষ হয়েছে, একটু দ্রুত চালানো যায়',
    v_attach_none: 'এই chat-এ কোনো voice/video জমা নেই; শুধু chat.json ভেতরে যাবে', v_compress_off: 'ছবি দেখানো বন্ধ, তাই হালকা করার কিছু নেই',
    o_fetchPhotos: 'ছবি সংগ্রহ করুন', o_fetchPhotos_sub: 'chat-এর সব ছবি PDF-এ রাখে (চালু রাখা ভালো)',
    o_fetchVoice: 'Voice message সংগ্রহ করুন', o_fetchVoice_sub: 'ঐচ্ছিক। voice শব্দ ছাড়া চালিয়ে নামায়, তাই run ধীর হয়। বন্ধ থাকলে PDF-এ শুধু দৈর্ঘ্য দেখাবে',
    v_voiceOff: 'voice (সংগ্রহ বন্ধ ছিল)', v_photoOff: 'ছবি (সংগ্রহ বন্ধ ছিল)',
    o_guard: 'Reload থেকে সুরক্ষা', o_guard_sub: 'Facebook নিজে page reload করলে কাজ থামে না। চলার সময় উপরে হলুদ bar দেখাবে — বন্ধ করবেন না',
    b_starting: 'শুরু হচ্ছে…', b_stopping: 'থামছে…', sec_options: 'সেটিংস', sec_progress: 'অগ্রগতি',
    set_title: 'সেটিংস', set_theme: 'থিম', set_lang: 'ভাষা', set_btn: 'সেটিংস',
    th_midnight: 'Royal Navy', th_emerald: 'Emerald', th_graphite: 'Ocean Slate', th_royal: 'Royal Wine', th_taupe: 'Espresso', th_iris: 'Amethyst',
    b_start: 'Start', b_stop: 'Stop', b_viewer: 'Chat দেখুন / PDF download', b_clear: 'এই chat-এর data মুছুন', b_reload: '↻ Page reload করুন',
    reload_hint: 'Chat page একবার reload করলে extension সবচেয়ে ভালো কাজ করে।',
    log_title: 'Run log (শেষ ৮টা ঘটনা)', log_empty: 'এখনো কিছু নেই',
    hint: 'চলার সময় FB tab দেখা যায় এমনভাবে রাখুন (minimize নয়), নিজে scroll বা click করবেন না। Popup বন্ধ করলেও কাজ চলবে। FB reload হলে extension নিজেই আবার শুরু করবে।',
    w_notFb: 'facebook.com/messages (বা messenger.com)-এ একটা chat খুলে তারপর এই popup খুলুন।',
    wt_notFb: 'আগে একটা chat খুলুন', wt_noChat: 'কোনো chat খোলা নেই', wt_injected: 'একবার reload করুন', wt_cantRun: 'এই tab-এ চালু হচ্ছে না', wt_startFail: 'শুরু করা যায়নি',
    w_noChat: 'বাঁ দিক থেকে একটা chat বেছে নিন, তারপর আবার ChatKeep খুলুন।',
    w_injected: 'Extension এই tab-এ এইমাত্র চালু হলো। সব ছবি আর voice ঠিকমতো পেতে একবার page reload করে নিন।',
    w_cantRun: 'Page reload করে দেখুন। তবু না হলে chrome://extensions-এ extension চালু আছে কিনা আর Site access = "On all sites" কিনা দেখুন। ({err})',
    w_startFail: 'Page reload করে আবার Start দিন।',
    confirm_clear: 'এই chat-এর জমানো সব message আর media মুছে যাবে। আগে PDF download করে রেখেছেন তো?',
    left: 'বাকি', returning: 'ফিরছে…',
    lg_start: 'শুরু', lg_end: 'শেষ', lg_reload: 'FB reload', 'lg_reload-blocked': 'reload আটকানো হলো', 'lg_reload-allowed': 'reload হতে দেওয়া হলো', lg_resume: 'আবার শুরু', lg_stall: 'সাড়া নেই', 'lg_stall-reload': 'আটকে যাওয়ায় reload', lg_beforeunload: 'page ছাড়ার চেষ্টা', lg_pageload: 'page load', 'lg_debugger-detached': 'guard বন্ধ (debugger)', 'lg_guard-failed': 'guard চালু হয়নি', 'lg_resume-failed': 'আবার শুরু হয়নি', 'lg_navigation-requested': 'navigation',
    // viewer
    v_search: 'খুঁজুন… (Enter = পরেরটা)', v_notFound: 'পাওয়া যায়নি', v_images: 'ছবি দেখাও', v_images_t: 'টিক তুললে chat-এ আর PDF-এ ছবি থাকবে না (শুধু লেখা)',
    v_attach: 'voice/video PDF-এর ভেতরে', v_attach_t: 'voice, video আর chat.json PDF-এর ভেতরে attachment হিসেবে (Adobe Reader/Foxit-এ খোলে; Chrome-এর PDF viewer দেখায় না)',
    v_compress: 'PDF হালকা করো', v_compress_t: 'বড় ছবি PDF-এ ১৬০০px JPEG হিসেবে বসে — PDF অনেক হালকা হয়, ছবির মান সামান্য কমে',
    v_pdf: 'PDF download', v_loading: 'লোড হচ্ছে…', v_loadingMedia: 'media লোড হচ্ছে…',
    c_sub: 'Chat history', c_people: 'অংশগ্রহণকারী', c_period: 'সময়কাল', c_total: 'মোট message', c_media: 'ছবি / voice / video', c_missing: 'পাওয়া যায়নি', c_export: 'তৈরি',
    c_search: 'এই PDF-এ খুঁজতে Ctrl+F চাপুন (phone-এ PDF app-এর search)।',
    pr_title: 'Premium', pr_buy: 'Email-এ Premium নিন', pr_mail: 'Email:', pr_copy: 'Copy', pr_copied: 'Copy হয়েছে ✓', pr_activate: 'চালু করুন', pr_remove: 'Token সরান', pr_key_ph: 'Premium token paste করুন (CK1-…)',
    pr_free: 'Free: প্রতিটা chat-এর সবচেয়ে নতুন {n}টা message viewer আর PDF-এ আসে। Premium-এ পুরো chat: email করুন, token পাঠানো হবে।', pr_on: 'Premium চালু ✓ — {x} পর্যন্ত ({who})', pr_plans: '১ মাস $5 · ৩ মাস $10 · ১ বছর $20', pr_expired: 'Premium-এর মেয়াদ {x}-এ শেষ হয়েছে। নতুন token নিন।', pr_ok_until: 'Premium চালু হয়েছে ✓ ({x} পর্যন্ত)',
    pr_ok: 'Premium চালু হয়েছে ✓', pr_bad: 'Token ঠিক নয়। পুরো token copy করে আবার দিন।', pr_note: 'Free: PDF-এ {total}টার মধ্যে নতুন {n}টা · Premium →',
    pr_bar: 'Free version: সবচেয়ে নতুন {n}টা message দেখাচ্ছে (মোট {total})।', pr_bar2: 'Premium নিলে পুরো chat viewer আর PDF-এ খুলে যাবে, আবার capture করতে হবে না।',
    pr_cover: 'Free version — মোট {total}টার মধ্যে সবচেয়ে নতুন {n}টা message। পুরো chat ChatKeep Premium-এ।', c_messages: 'Message', c_photos: 'ছবি', c_voice: 'Voice', c_video: 'Video', c_days: '{n} দিন', c_from: 'শুরু', c_to: 'শেষ', c_made: '{time}-এ তৈরি · ChatKeep {v}',
    m_missingTitle: 'পাওয়া যায়নি এমন media', m_missingSub: 'এগুলো capture-এর সময় নামানো যায়নি। Chat-এ ওই জায়গায় আবার run দিলে যোগ হতে পারে।', m_time: 'সময়', m_who: 'কে', m_kind: 'ধরন',
    p_print: 'PDF: ভাগ {k}/{n} print হচ্ছে…', p_merge: 'PDF: ভাগ {k}/{n} জোড়া হচ্ছে ({mb})…', p_links: 'PDF: link, bookmark আর page নম্বর বসছে…',
    p_attach: 'PDF: voice/video/chat.json ভেতরে বসছে…', p_attachN: 'file ভেতরে বসছে: {n} ({mb})', p_save: 'PDF: file তৈরি হচ্ছে…',
    p_done: '✓ Downloads/{name} — {mb}, {pages} page, bookmark {marks} মাস, link {links}{att} · {secs}s', p_doneAtt: ', ভেতরে voice/video {n}টা + chat.json',
    p_fallback: 'স্বয়ংক্রিয় PDF হয়নি ({err})। Print dialog খুলছে: Destination = "Save as PDF", More settings → Background graphics ✓।', p_error: 'PDF বানাতে সমস্যা: {err}',
  },
  en: {
    appName: 'ChatKeep',
    tagline: 'Your entire conversation, in one beautiful PDF',
    st_idle: 'Ready', st_nochat: 'No chat open', st_running: 'Running…', st_done: 'Done ✓', st_stalled: 'Stalled', st_stopped: 'Stopped', st_error: 'Error',
    s_stored: 'Messages saved', s_batches: 'Batches', s_oldest: 'Oldest', s_newest: 'Newest',
    s_elapsed: 'Elapsed', s_media: 'Media (saved / failed)', s_missing: 'Media not found', s_heap: 'Memory (FB tab)', s_resumed: 'Resumed after reload',
    o_resume: 'Continue where you stopped', o_resume_sub: 'Set automatically: on if your last run was stopped, off for a new run (starts from the newest message)',
    o_resume_from: 'Continues from messages before {date} (newer ones are already saved and are passed quickly)', o_resume_none: 'Nothing saved for this chat yet, so a new run starts from the newest message',
    o_locked: '🔒 Running: showing this run\'s settings; press Stop to change them',
    o_speed: 'Speed', sp_safe: 'Safe', sp_balanced: 'Balanced', sp_fast: 'Fast',
    sp_safe_sub: 'Slow (0.6–1.2 s between batches): very large chats or after a block', sp_balanced_sub: 'Right for most chats (0.2–0.5 s between batches)', sp_fast_sub: 'Fastest (0.06–0.18 s); if Facebook says "too fast", use Safe',
    sp_live: 'Running: Facebook answers in {ms} ms on average, normal pace', sp_live_slow: 'Facebook is slow or returning nothing, so pauses were stretched ×{m} automatically (they shrink again when it recovers)',
    eta_left: 'about {d} left', eta_rate: '{n} msg/min', eta_min: '{m} min', eta_hr: '{h} h {m} min', eta_lt1: 'under a minute',
    o_off_voice: '{n} voice notes were skipped last time (it was off). Turn on and start a new run to add them', o_off_photo: '{n} photos/videos were skipped last time (it was off). Turn on and start a new run to add them',
    o_off_resume: '⚠ When on, the part already captured is passed quickly, so skipped voice/photos won\'t be added. Turn this off to get them',
    g_noperm: '⚠ no permission', p_noperm: 'Chrome permission for the automatic PDF was not given, so the print dialog is opening: Destination = "Save as PDF", More settings → Background graphics ✓.', o_guard_perm: 'Turning it on asks Chrome once for permission (page debugger) — only used to stop reloads in this tab',
    g_canceled_t: 'The yellow bar was cancelled, so protection is off; Stop → Start again to restore it', g_on: '✓ active', g_fail: '⚠ not active', g_canceled: '⚠ bar closed',
    pf_title: 'Start anyway?', pf_cancel: 'Cancel', pf_go: 'Start anyway', pf_blocked: 'Facebook blocked the last run — "Safe" speed is safer.', pf_voiceFast: '"Fast" can miss some voice notes — "Balanced" is better.', pf_disk: 'Only {gb} GB free on disk — photos/voice may run out of space.',
    pl_new: 'From newest', pl_resume: 'From where it stopped', pl_guard: 'Guard',
    set_run: 'Run speed', set_reset: 'Reset to defaults', set_ok: '✓ All settings valid', set_fixed: '⚠ Fixed {n} invalid value(s)', set_done: '✓ Back to defaults (photos on, voice off, guard on, Balanced)',
    rc_use: 'Use suggestion', rc_block: 'Suggested: "{s}" — Facebook blocked the last run', rc_stall: 'Suggested: "{s}" — the last run got stuck {n} times', rc_clean: 'Suggested: "{s}" — the last run finished cleanly at Safe, so it can go a bit faster',
    v_attach_none: 'No voice/video saved for this chat; only chat.json will be embedded', v_compress_off: 'Photos are hidden, so there is nothing to make lighter',
    o_fetchPhotos: 'Collect photos', o_fetchPhotos_sub: 'Keeps every photo from the chat in the PDF (recommended)',
    o_fetchVoice: 'Collect voice messages', o_fetchVoice_sub: 'Optional. Plays each voice note silently to save it, so runs are slower. When off, the PDF shows only the length',
    v_voiceOff: 'voice (collection was off)', v_photoOff: 'photo (collection was off)',
    o_guard: 'Reload protection', o_guard_sub: 'Keeps going even if Facebook reloads the page. A yellow bar shows while running — don\'t close it',
    b_starting: 'Starting…', b_stopping: 'Stopping…', sec_options: 'Settings', sec_progress: 'Progress',
    set_title: 'Settings', set_theme: 'Theme', set_lang: 'Language', set_btn: 'Settings',
    th_midnight: 'Royal Navy', th_emerald: 'Emerald', th_graphite: 'Ocean Slate', th_royal: 'Royal Wine', th_taupe: 'Espresso', th_iris: 'Amethyst',
    b_start: 'Start', b_stop: 'Stop', b_viewer: 'View chat / Download PDF', b_clear: 'Delete this chat\'s data', b_reload: '↻ Reload page',
    reload_hint: 'Reload the chat page once for best results.',
    log_title: 'Run log (last 8 events)', log_empty: 'Nothing yet',
    hint: 'Keep the Facebook tab visible while it runs (not minimized) and don\'t scroll or click in it. Closing the popup is fine. If Facebook reloads, the extension resumes on its own.',
    w_notFb: 'Open a chat on facebook.com/messages (or messenger.com), then open this popup.',
    wt_notFb: 'Open a chat first', wt_noChat: 'No chat is open', wt_injected: 'Reload once', wt_cantRun: 'Can\'t run in this tab', wt_startFail: 'Couldn\'t start',
    w_noChat: 'Pick a chat on the left, then open ChatKeep again.',
    w_injected: 'The extension just started in this tab. Reload the page once so every photo and voice message is captured.',
    w_cantRun: 'Reload the page. If it still fails, check chrome://extensions that it is on and Site access is "On all sites". ({err})',
    w_startFail: 'Reload the page and press Start again.',
    confirm_clear: 'All saved messages and media for this chat will be deleted. Did you download the PDF first?',
    left: 'left', returning: 'returning…',
    lg_start: 'start', lg_end: 'end', lg_reload: 'Facebook reload', 'lg_reload-blocked': 'reload blocked', 'lg_reload-allowed': 'reload allowed', lg_resume: 'resumed', lg_stall: 'no response', 'lg_stall-reload': 'reloaded (stalled)', lg_beforeunload: 'page tried to leave', lg_pageload: 'page loaded', 'lg_debugger-detached': 'guard off (debugger)', 'lg_guard-failed': 'guard failed', 'lg_resume-failed': 'resume failed', 'lg_navigation-requested': 'navigation',
    v_search: 'Search… (Enter = next)', v_notFound: 'Not found', v_images: 'Show photos', v_images_t: 'Untick to leave photos out of the page and the PDF (text only)',
    v_attach: 'Voice/video inside PDF', v_attach_t: 'Embed voice notes, videos and chat.json as PDF attachments (open in Adobe Reader/Foxit; Chrome\'s viewer doesn\'t show them)',
    v_compress: 'Lighter PDF', v_compress_t: 'Large photos go into the PDF as 1600px JPEG — much smaller file, slightly lower quality',
    v_pdf: 'Download PDF', v_loading: 'Loading…', v_loadingMedia: 'Loading media…',
    c_sub: 'Chat history', c_people: 'Participants', c_period: 'Period', c_total: 'Messages', c_media: 'Photos / voice / video', c_missing: 'missing', c_export: 'Created',
    c_messages: 'Messages', c_photos: 'Photos', c_voice: 'Voice', c_video: 'Video', c_days: '{n} days', c_from: 'From', c_to: 'To', c_made: 'Created {time} · ChatKeep {v}', c_search: 'To search this PDF, press Ctrl+F (on a phone, use the PDF app\'s search).',
    pr_title: 'Premium', pr_buy: 'Get Premium by email', pr_mail: 'Email:', pr_copy: 'Copy', pr_copied: 'Copied ✓', pr_activate: 'Activate', pr_remove: 'Remove token', pr_key_ph: 'Paste your Premium token (CK1-…)',
    pr_free: 'Free: the viewer and PDF include the newest {n} messages of each chat. For whole chats, email us and you will get a Premium token.', pr_on: 'Premium active ✓ — until {x} ({who})', pr_plans: '1 month $5 · 3 months $10 · 1 year $20', pr_expired: 'Your Premium expired on {x}. Get a new token to continue.', pr_ok_until: 'Premium activated ✓ (until {x})',
    pr_ok: 'Premium activated ✓', pr_bad: 'This token is not valid. Copy the whole token and try again.', pr_note: 'Free: PDF has the newest {n} of {total} · Premium →',
    pr_bar: 'Free version: showing the newest {n} of {total} messages.', pr_bar2: 'Premium unlocks the whole chat in the viewer and PDF — no need to capture again.',
    pr_cover: 'Free version — newest {n} of {total} messages. The whole chat is available with ChatKeep Premium.',
    m_missingTitle: 'Media that could not be saved', m_missingSub: 'These could not be downloaded during capture. Running again over that part of the chat may add them.', m_time: 'Time', m_who: 'From', m_kind: 'Type',
    p_print: 'PDF: printing part {k}/{n}…', p_merge: 'PDF: merging part {k}/{n} ({mb})…', p_links: 'PDF: adding links, bookmarks and page numbers…',
    p_attach: 'PDF: embedding voice/video/chat.json…', p_attachN: 'Embedding files: {n} ({mb})', p_save: 'PDF: writing file…',
    p_done: '✓ Downloads/{name} — {mb}, {pages} pages, {marks} month bookmarks, {links} links{att} · {secs}s', p_doneAtt: ', {n} voice/video + chat.json inside',
    p_fallback: 'Automatic PDF failed ({err}). Opening the print dialog: Destination = "Save as PDF", More settings → Background graphics ✓.', p_error: 'PDF failed: {err}',
  },
};

// engine-এর বার্তা (বাংলায় আসে) → English
const FBX_NOTE_EN = [
  [/^FB বাধা দিয়েছে, থামানো হলো: (.*)$/, 'Facebook blocked it, stopped: $1'],
  [/^chat-এর একদম শুরুতে পৌঁছেছে ✓$/, 'Reached the very beginning of the chat ✓'],
  [/^message pane পাওয়া যায়নি.*$/, 'Message pane not found — is the chat fully loaded?'],
  [/^reload-এর আগের জায়গায় পৌঁছেছে.*$/, 'Back where it was before the reload; capturing again'],
  [/^scroller হারিয়ে গেছে.*$/, 'Lost the scroll area (chat changed?)'],
  [/^অনেকক্ষণ নতুন কিছু আসেনি.*$/, 'Nothing new for a while, but the start of the chat wasn\'t seen. Check the top yourself: if it\'s the start, make the PDF; if not, press Start again (it continues where it stopped).'],
  [/^অন্য chat-এ চলে যাওয়ায় থেমেছে$/, 'Stopped because another chat was opened'],
  [/^কোনো chat খোলা নেই.*$/, 'No chat is open'],
  [/^ব্যবহারকারী থামিয়েছে$/, 'Stopped by you'],
  [/^নতুন কিছু আসেনি \((\d+)\/(\d+)\), আবার চেষ্টা…$/, 'Nothing new ($1/$2), trying again…'],
  [/^সতর্কতা: (\d+)টা row-এর মধ্যে মাত্র (\d+)টা.*$/, 'Warning: data found in only $2 of $1 rows (did Facebook change?)'],
  [/^reload-এর পর আগের জায়গায় ফিরছে… \((.*)\)$/, 'Returning to where it was before the reload… ($1)'],
  [/^tab background-এ আছে.*$/, 'Tab is in the background — Facebook may slow down; keep it visible'],
  [/^memory বেশি \((\d+)MB\).*$/, 'High memory ($1MB): if it slows down, Stop → reload the page → Start (no data is lost)'],
  [/^voice ধরা যাচ্ছে না.*$/, 'Voice notes aren\'t being captured; will retry shortly (everything else continues)'],
];

let FBX_LANG = 'bn';
const FBX_THEMES = FBX_SETTINGS_SCHEMA.theme.values;
// থিম: শুধু <html data-theme> বদলায় (lib/themes.css-এর variable); অজানা মান হলে Midnight (lib/settings.js)
async function FBX_loadTheme() {
  const th = (await FBX_getSettings()).theme;
  document.documentElement.dataset.theme = th;
  return th;
}
async function FBX_setTheme(th) {
  const st = await FBX_patchSettings({ theme: th });
  document.documentElement.dataset.theme = st.theme;
}
// অন্য page-এ (popup ↔ viewer) থিম বদলালে এখানেও সঙ্গে সঙ্গে
try {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.settings && ch.settings.newValue) {
      const th = ch.settings.newValue.theme;
      if (FBX_THEMES.includes(th)) document.documentElement.dataset.theme = th;
    }
  });
} catch { /* */ }
async function FBX_loadLang() {
  FBX_LANG = (await FBX_getSettings()).lang;
  document.documentElement.lang = FBX_LANG;
  return FBX_LANG;
}
async function FBX_setLang(lang) {
  const st = await FBX_patchSettings({ lang });
  FBX_LANG = st.lang;
  document.documentElement.lang = FBX_LANG;
}
function t(key, vars) {
  let s = (FBX_I18N[FBX_LANG] || {})[key];
  if (s == null) s = FBX_I18N.bn[key];
  if (s == null) return key;
  return vars ? s.replace(/\{(\w+)\}/g, (_, v) => (vars[v] != null ? vars[v] : '')) : s;
}
function FBX_note(note) {
  if (!note || FBX_LANG !== 'en') return note || '';
  for (const [re, en] of FBX_NOTE_EN) if (re.test(note)) return note.replace(re, en);
  return note;
}
// data-i18n="key" → textContent; data-i18n-title / data-i18n-ph → title / placeholder
function FBX_applyI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
  root.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
  root.querySelectorAll('.lang button').forEach((b) => b.classList.toggle('on', b.dataset.lang === FBX_LANG));
}
