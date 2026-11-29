# Architecture

> Design document for Messenger Chat → PDF. Status: Phase 1.5–3 (alpha, v0.4: capture, reload guard, PDF). Decisions marked **(verified)** were confirmed on the live site; the rest are planned.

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
| D6 | Persist everything in extension storage: IndexedDB for messages, OPFS for media blobs | Nothing is lost if the tab crashes or reloads |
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
