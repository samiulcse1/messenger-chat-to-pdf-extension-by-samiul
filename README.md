# Messenger Chat → PDF

A Chrome extension (Manifest V3) that exports an entire Facebook Messenger conversation, including text, photos, stickers, emoji, voice notes, videos, replies, reactions and exact timestamps, into **one** searchable, Messenger-styled PDF.

> **Status:** 🚧 Beta (v0.9). All planned features are built. Capture and media have been verified on live chats (including end-to-end encrypted ones); the reload guard and the full PDF pipeline still need a long real-world run.

---

## Why

Existing tools fall short for long conversations:

| Approach | Problem |
|---|---|
| Official data export | Messages can be missing; the output is hard to read |
| Public extensions | Poor formatting; media and timestamps get lost |
| Console scripts that scroll and copy | The browser crashes after a few thousand messages |

This project focuses on four things: **completeness**, **stability over long runs**, **accurate metadata**, and **a single, readable PDF** that stays useful for later analysis.

## Features

**Capture**
- Full history by scrolling upward, de-duplicated by message ID
- Exact per-message timestamp, sender, reply target, reactions (who and when), edited / forwarded / unsent flags, system rows
- Works in end-to-end encrypted chats (reads the decrypted text the page shows)
- Photos at full size, stickers, videos, and (optionally) voice notes; a profile picture for each participant
- Data is saved to the extension's IndexedDB as it arrives, so a crash or reload loses nothing

**Reload guard**
- Keeps the tab awake and non-discardable while running
- Optionally blocks Facebook's automatic reload; if a reload still happens, the run resumes on its own and skips quickly past what is already saved
- A watchdog reloads a stalled tab (at most three times); every event goes to a run log

**One PDF**
- Cover page with participants, message / photo / voice / video counts and the date range
- Messenger-like bubbles with avatars, month / day headings, sequence numbers and exact times (`YYYY-MM-DD (Ddd) HH:mm:ss GMT±h`)
- Clickable reply links across the whole file, month → day bookmarks, page numbers
- Voice notes, videos and `chat.json` (all data, for analysis) embedded as PDF attachments
- A list of media that could not be saved, at the end
- Correct Bengali/Unicode text and emoji (rendered by Chrome's own print engine)

**Interface**
- English / বাংলা, switchable
- Four themes: Midnight Gold (default), Emerald, Graphite, Royal Wine, chosen from a small ⚙ panel
- **100% local**: nothing is sent to any server

## How it works (short)

```
Messenger tab ──(page-context reader: React fiber tree → message objects)──┐
                                                                            ▼
        Service worker: stores batches (IndexedDB), fetches media, reload guard, resume
                                                                            ▼
        Viewer page: Messenger-style chat → printed in chunks → merged into one PDF
```

Full design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Repository layout

```
docs/ARCHITECTURE.md   Design, algorithms, error handling, roadmap
tools/probe/probe.js   Phase 0 DevTools probe (inspects page structure; prints no message text)
extension/             the Chrome extension (MV3)
  content/engine.js    capture engine (page context: reads React data, scrolls, collects)
  content/bridge.js    relay between the page and the extension
  background.js        service worker: stores batches, fetches media, reload guard
  db.js                IndexedDB store (messages, threads, media, logs)
  popup/               progress, settings, Start / Stop, run log
  viewer/              Messenger-style chat page and PDF pipeline (chunked print → merge)
  lib/                 pdf-lib 1.17.1 (MIT, unmodified), export code, i18n.js (EN/বাংলা), themes.css
```

## Using the extension

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the `extension/` folder.
2. Open a conversation at `facebook.com/messages/t/<id>` (or `/messages/e2ee/t/<id>`). If the popup asks, click **Reload page**.
3. Click the extension icon, check the settings, then **Start**. Keep the tab visible and don't scroll in it; closing the popup is fine.
4. When it finishes (or after **Stop**), click **View chat / Download PDF**, then **Download PDF**. One file goes to Downloads.

Settings in the popup:

| Setting | Default | What it does |
|---|---|---|
| Continue where you stopped | automatic | On if the last run was stopped or stalled; off for a new run |
| Collect photos | on | Keeps every photo in the PDF |
| Collect voice messages | off | Optional; plays each voice note silently to save it, so runs are slower |
| Reload protection | on | Keeps going even if Facebook reloads the page |

On the chat page you can also turn off photos, leave out the embedded voice/video files, or choose **Lighter PDF** (large photos as 1600 px JPEG).

Embedded voice notes and videos open in Adobe Reader or Foxit; Chrome's PDF viewer doesn't show attachments.

## Running the probe (developers)

1. Open a conversation at `facebook.com/messages/t/<id>`.
2. Open DevTools (F12) → Console, paste `tools/probe/probe.js` and press Enter.
3. Run one of the commands: `FBX.inspect()`, `FBX.msgShape()` or `FBX.scrollTest(20)`.

The probe outputs only structure: key names, value types, lengths, timestamps and URL hostnames. **Message text is never printed.** Its result files stay on your computer, and `.gitignore` keeps them out of the repository.

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0 | Probe the DOM and React data, measure scroll speed, diagnose reloads | ✅ done |
| 1 | MV3 skeleton, capture engine, IndexedDB, resume | ✅ done (verified on live chats) |
| 1.5 | Reload guard, watchdog, run log, fast resume | ✅ built · ⏳ long-run test pending |
| 2 | Media: photos, stickers, videos, voice notes, avatars | ✅ done (verified, incl. E2EE) |
| 3 | PDF pipeline (chunked print → merge → bookmarks, cross-chunk links) | ✅ built · ⏳ full-size test pending |
| 4 | Cover, attachments, page numbers, themes, EN/বাংলা | ✅ done |
| 5 | Jump-to-position resume via search (only if needed) | 💤 not planned yet |

## Privacy & disclaimer

- Built for **personal backup of your own conversations**. Respect the privacy of the people you talk to.
- Everything runs locally in your browser. No analytics, no remote servers.
- This is an independent project. It is **not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc.** "Facebook" and "Messenger" are trademarks of their respective owners.
- Automated interaction may conflict with the platform's terms. Use it responsibly, at a moderate speed, and at your own risk.

## License

[MIT](LICENSE)
