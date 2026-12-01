# Architecture

> Design document for Messenger Chat → PDF. Status: beta (v0.10): capture, media, reload guard, PDF and the interface are built; see §9. Decisions marked **(verified)** were confirmed on the live site; the rest are planned.

## 1. Requirements

1. Chrome extension, Manifest V3.
2. **One final PDF**, even when it is 150–200 MB or larger. Rendering may be chunked internally, but the output is a single file.
3. Include text, images, stickers, emoji, voice notes, videos, files, reactions and replies.
4. Exact timestamp for every message.
5. A Messenger-like visual layout that stays easy to analyze later.
6. No browser crashes on long runs, and recovery after reloads and errors.

## 2. Core decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | Read message data from the **React fiber tree**, reached through the root `__reactContainer$` key and a walk of the whole tree into a `WeakMap<Element, Fiber>` **(verified)** | Messenger's DOM nodes do not carry `__reactFiber$` keys, but the root container does. The `props.message` objects expose `messageId`, edit/unsent flags and reply fields; date breaks expose ms timestamps. |
| D2 | Fallback chain: fiber props → row `aria-label` (`"At <time>, <sender>: <text>"`) **(verified)** → date breaks plus DOM order | Survives UI changes |
| D3 | Do not remove React-managed DOM nodes. Messenger already virtualizes the list (only ~35–60 rows stay in the DOM) **(verified)**, so capture each batch before rows are recycled | Manual `removeChild` can crash React |
| D4 | Block image/media loading in the chat tab (`declarativeNetRequest` session rule scoped by `tabIds`); the extension downloads media itself | A lighter tab and faster scrolling |
| D5 | Download media immediately | CDN URLs are signed and expire |
| D6 | Persist everything in extension storage: IndexedDB for messages, OPFS for media blobs (as built: IndexedDB for both) | Nothing is lost if the tab crashes or reloads |
| D7 | Adaptive waits: `MutationObserver` plus exponential timeout, no fixed sleeps | Faster and more robust |
| D8 | Produce the PDF with Chrome's print engine (`chrome.debugger` → `Page.printToPDF`) | Correct complex-script shaping (Bengali), emoji and CSS; selectable text |
| D9 | Render in chunks of about 1–1.5k messages, then merge into one PDF | Avoids renderer out-of-memory errors |
| D10 | Stream the final file to disk with the File System Access API | Avoids holding 200 MB in RAM |
| D11 | Embed voice notes, videos, files and `chat.json` as PDF attachments | PDF cannot play audio inline; the JSON supports analysis |

## 3. Components

```
┌──────────────── Messenger Tab ────────────────────────────────────────────┐
│ MAIN-world script: fiber map → message objects                            │
│ Content script: scroll engine, batch extractor, heartbeat                 │
└──────────│────────────────────────────────────────────────────────────────┘
           │ chrome.runtime Port (batches)
┌──────────▼──────── Dashboard (long-lived extension page) ──────────────────┐
│ Orchestrator · Store (IndexedDB + OPFS) · Media queue (3–4 parallel, retry)│
│ Reload guard · Diagnostics log · Resume navigator                         │
│ PDF pipeline: chunk HTML → printToPDF → merge → outline/links/attachments │
└────────────────────────────────────────────────────────────────────────────┘
Service worker: thin router only (MV3 workers are suspended when idle)
```

Planned permissions: `storage`, `unlimitedStorage`, `scripting`, `debugger`, `declarativeNetRequest`, `tabs`, `power`; host permissions for facebook.com, messenger.com and fbcdn.net.

## 4. Data model (draft)

```
Message { id, seq, threadId, senderId, senderName, timestampMs, text, type,
          replyTo{id, senderName, snippet}, reactions[{emoji, by}],
          attachments[{kind, url, mediaKey, w, h, durationMs, filename, size, status}],
          flags{edited, unsent, forwarded}, systemEvent, captureSource }
Checkpoint { threadId, oldestId, oldestTs, count, updatedAt }
```

## 5. Algorithms

- **Scroll loop:** jump to the top → wait for new message IDs (observer + backoff) → extract the batch → de-duplicate → persist → checkpoint → jitter delay.
- **End detection:** the start-of-conversation marker is present **and** several long waits bring nothing new. If only the second condition holds, pause and ask the user.
- **Ordering:** sort by `timestampMs`, then by capture sequence. When a message is seen again, keep its latest state (edits, reactions).
- **Memory:** monitor the JS heap. Past a threshold, checkpoint, reload on purpose and fast-resume.
- **Media queue:** bounded concurrency, retry with backoff, then mark the item `missing` and show a placeholder. Images are capped at about 1600 px and saved as JPEG.
- **PDF:** chunk HTML → `printToPDF` (stream mode) → merge → bookmarks (year/month/day) → reply links. Links use invisible per-message markers that are located with pdf.js after the merge.

## 6. Reload handling

Possible causes: tab discarding or Memory Saver, a new client version deploy, heap pressure, an expired session or dropped socket, an error boundary, a renderer crash.

Why it matters: a reload sends the view back to the newest message. If rewinding takes longer than the interval between reloads, the export never finishes.

Mitigations:

1. **Prevent:** `tabs.update({autoDiscardable:false})`, `power.requestKeepAwake`, a dedicated window that stays visible, and a small heap.
2. **Intercept:** a `beforeunload` handler plus a debugger dialog handler that cancels the reload while the page is still healthy.
3. **Diagnose:** log the navigation reason, initiator stack, heap history and freeze/visibility events.
4. **Resume fast:** jump to the oldest captured message through in-chat search or a reply quote. Fall back to a fast rewind, then check for gaps by matching message IDs.

## 7. Error catalog (summary)

Missing end-to-end-encrypted history (restore the secure storage first) · timers throttled in background tabs · selector drift (layered fallbacks plus a pre-run health check) · expired media URLs · rate limits (speed cap, stop on block pages) · service worker suspension · storage quota · renderer out-of-memory · timezone/DST (store UTC ms, display local time with the offset).

## 8. Known limits

- Speed is bounded by server pagination: about 0.4 s per batch was measured. Estimates still need longer soak tests.
- Full-resolution images may not always be available.
- Embedded audio and video open in Adobe Reader or Foxit, not in Chrome's PDF viewer.
- Messenger UI changes will require maintenance.

## 9. As built (v0.10)

**Capture (verified on live chats).** A MAIN-world script walks the React tree from the root container (`__reactContainer$`) to map DOM rows to fibers, then reads `props.message` (int64 values arrive as `[high, low]` pairs). Attachments and reactions come from component props (`attachments[]` with `attachmentType` 1 sticker, 2 photo/video, 4 video, 5 voice, 7 share; `reactions[]` with `actorId`, `reaction`, timestamp). The sender name comes from the row's `aria-label`. In end-to-end encrypted chats the message text can still be the encrypted placeholder when first read, so the displayed text (`aria-label` / row text) is used instead; reply quotes are filled from the replied-to message.

**Media.** E2EE photos are inline `data:` URLs that are already full size and are decoded locally (the page's CSP blocks `fetch(data:)`). E2EE voice notes are captured by a muted play that triggers the decrypted blob (`URL.createObjectURL` is hooked at `document_start`). In other chats the original file URL from React props is fetched by the service worker. Sender profile pictures are saved once per sender for the viewer. Photo and voice collection are separate switches (`fetchPhotos`, on by default; `fetchVoice`, off by default because the silent play slows a run). When a kind is switched off, its attachments are recorded with `status: 'off'`, nothing is downloaded, they are not counted as missing, and the viewer/PDF shows "(collection was off)".

**Reload guard.** While a run is active: the tab is marked non-discardable, the display is kept awake, and (optionally) the extension attaches `chrome.debugger` to cancel Facebook's `beforeunload` reload. If a reload still happens, the run resumes on its own: it re-scrolls quickly past messages already stored (the oldest stored timestamp comes from an IndexedDB index) without refetching media. A heartbeat watchdog reloads a stalled tab (at most three times). Every event goes to a run log that is included in `chat.json`.

**PDF.** The viewer renders a Messenger-style page (cover, month/day headings, sequence numbers, exact times, reply links, reactions, avatars, media, and a list of missing media). It is split into sections of about 1,200 messages at day boundaries; each section is printed separately with `Page.printToPDF` and merged with pdf-lib. After merging, named destinations are rewritten to explicit page targets so reply links work across sections; month/day bookmarks and page numbers are added; voice notes, videos and `chat.json` are embedded as file attachments. Large photos can be downscaled to 1600 px JPEG for the PDF only (off by default, since the PDF is the only copy of the photos). The output is a single file, `Messenger chat - <name> - <date>.pdf`, saved with `chrome.downloads`; if the debugger cannot attach, the browser print dialog is used instead.

**Interface.** The popup shows progress, the last run-log events and four settings: continue where you stopped (set automatically from the last run's state), collect photos, collect voice, reload protection. Text is bilingual (`lib/i18n.js`, English / Bengali, stored in `settings.lang`); messages produced by the engine are translated in the popup. Six themes (Royal Navy, Emerald, Ocean Slate, Royal Wine, Espresso, Amethyst; since v0.12 rich and slightly deep: tinted page background, deep header gradient, filled primary and accent buttons, theme-coloured text, shared status colours) are pure CSS variables in `lib/themes.css`, selected through `<html data-theme>` and `settings.theme`; an open viewer follows changes through `storage.onChanged`, and printed PDF pages stay white.

**Settings (v0.10).** `lib/settings.js` is the single schema for every setting (type, default, range) and is loaded by the popup, the viewer and the service worker. Every read is normalized: values from v0.8 are migrated (`fetchMedia` → `fetchPhotos`), invalid values fall back to defaults, unknown keys are dropped, and the list of fixes is shown in the ⚙ panel. Writes are queued so two quick toggles can't overwrite each other (read-modify-write race). The popup sends only names (`speed: 'fast'`, `resume: true`); the service worker turns them into concrete engine arguments: `pace` from the speed table, and for resume `resumeBeforeMs` = the oldest stored timestamp, starting from the current scroll position.

**Pacing.** Each speed profile gives a delay range, a first batch timeout (doubling on misses, at most 60 s) and a miss limit. The engine wraps the delay in an AIMD controller: an empty batch doubles the multiplier (at most ×4), a good batch subtracts 0.1 (at least ×1), and batch latency is tracked as an EWMA (α = 0.3) against the mean of the first five batches. If it rises above twice that baseline, the multiplier grows by 0.25. Messages per minute (EWMA, α = 0.2, excluding the quick pass after a resume) is reported in the heartbeat and shown as a live rate.

**Popup checks.** Before Start: warn (press again to continue) on a previous Facebook block with a speed other than Safe, on voice with Fast, or on less than 1 GB of free storage. During a run the switches are locked and mirror the run's real arguments, and the reload guard reports whether the debugger is really attached. After a run, attachments skipped while collection was off are counted by a cursor over the thread's messages, and a speed suggestion is derived from the last three runs in the log. The main popup keeps only the four run switches; speed, suggestion, run summary, lock notice, validation report and reset are in the ⚙ panel. A per-chat date limit was tried in v0.10.0 and removed in v0.10.2; the old stored key is dropped on read.
