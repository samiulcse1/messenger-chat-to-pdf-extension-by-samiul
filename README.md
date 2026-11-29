# Messenger Chat → PDF

A Chrome extension (Manifest V3) that exports an entire Facebook Messenger conversation, including text, photos, stickers, emoji, voice notes, videos, replies, reactions and exact timestamps, into **one** searchable, Messenger-styled PDF.

> **Status:** 🚧 Alpha (v0.6). Captures a full conversation (text, exact timestamps, senders, replies, edits/unsends, reactions, photos, videos, voice notes), guards against Facebook's auto-reload and resumes on its own, and builds one PDF: Messenger-style pages printed in chunks and merged, with month/day bookmarks, clickable replies across the whole file, page numbers, and voice notes, videos and `chat.json` embedded as attachments.

---

## Why

Existing tools fall short for long conversations:

| Approach | Problem |
|---|---|
| Official data export | Messages can be missing; the output is hard to read |
| Public extensions | Poor formatting; media and timestamps get lost |
| Console scripts that scroll and copy | The browser crashes after a few thousand messages |

This project focuses on four things: **completeness**, **stability over long runs**, **accurate metadata**, and **a single, readable PDF** that stays useful for later analysis.

## Planned features

- Full history capture by scrolling upward, with de-duplication by message ID
- Exact per-message timestamps, sender, reply target, reactions, edited/unsent flags
- Media: images (resized), stickers, GIF first frame, voice notes and videos as embedded PDF attachments
- One final PDF with:
  - Messenger-like bubble layout
  - Bookmarks by year → month → day
  - Clickable reply links
  - Correct Bengali/Unicode text and emoji (rendered by Chrome's own print engine)
- `chat.json` embedded inside the PDF for programmatic analysis
- Crash-safe: data is stored in extension storage (IndexedDB/OPFS) and can be resumed after a reload or crash
- **100% local**: nothing is sent to any server

## How it works (short)

```
Messenger tab ──(MAIN-world reader: React fiber tree → message objects)──┐
                                                                          ▼
                     Dashboard (extension page): store, media queue, reload guard,
                     resume navigator, PDF pipeline (chunked render → merge → one file)
```

Full design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Repository layout

```
docs/ARCHITECTURE.md   Design, algorithms, error handling, roadmap
tools/probe/probe.js   Phase 0 DevTools probe (inspects page structure; prints no message text)
extension/             the Chrome extension (MV3)
  content/engine.js    capture engine (page context: reads React data, scrolls, collects)
  content/bridge.js    relay between the page and the extension
  background.js        service worker: stores batches, fetches media
  db.js                IndexedDB store (messages, threads, media)
  popup/               Start / Stop / Export UI
  viewer/              Messenger-style chat page and PDF pipeline (chunked print → merge)
  lib/                 pdf-lib 1.17.1 (MIT, unmodified) and shared export code
```

## Using the extension (alpha)

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the `extension/` folder.
2. Open a conversation at `facebook.com/messages/t/<id>` (or `/messages/e2ee/t/<id>`) and reload the tab once.
3. Click the extension icon → **Start**. Keep the tab in front and don't scroll while it runs.
4. When it finishes (or after **Stop**), click **Export chat.json** and **Export media**. Files go to your Downloads folder.
5. Click **View chat / make PDF** to open the Messenger-style page, then **Make PDF**.

Everything stays on your computer. Captured data is kept in the extension's own storage, so a page reload doesn't lose it. Press **Start** again to continue; duplicates are merged by message id.

## Running the probe (developers)

1. Open a conversation at `facebook.com/messages/t/<id>`.
2. Open DevTools (F12) → Console, paste `tools/probe/probe.js` and press Enter.
3. Run one of the commands: `FBX.inspect()`, `FBX.msgShape()` or `FBX.scrollTest(20)`.

The probe outputs only structure: key names, value types, lengths, timestamps and URL hostnames. **Message text is never printed.** Its result files stay on your computer, and `.gitignore` keeps them out of the repository.

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0 | Probe the DOM and React data, measure scroll speed, diagnose reloads | ✅ done |
| 1 | MV3 skeleton, capture engine, IndexedDB, resume, `chat.json` export | 🚧 mostly done (v0.3) |
| 1.5 | Reload guard, diagnostics, fast resume | 🚧 v0.4 (block reload, auto-resume, watchdog, run log) |
| 2 | Media download queue (OPFS) | 🚧 started (photos/videos; voice pending) |
| 3 | PDF pipeline (chunked render → merge → bookmarks) | 🚧 v0.5 (chunked print, merge, bookmarks, cross-chunk reply links) |
| 4 | Reply links, attachments, cover page, settings | 🚧 v0.5 (attachments, cover page, page numbers) |

## Privacy & disclaimer

- Built for **personal backup of your own conversations**. Respect the privacy of the people you talk to.
- Everything runs locally in your browser. No analytics, no remote servers.
- This is an independent project. It is **not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc.** "Facebook" and "Messenger" are trademarks of their respective owners.
- Automated interaction may conflict with the platform's terms. Use it responsibly, at a moderate speed, and at your own risk.

## License

[MIT](LICENSE)
