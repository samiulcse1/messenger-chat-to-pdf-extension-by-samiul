# ChatKeep – Messenger Chat Export to PDF

A Chrome extension (Manifest V3) that exports an entire Facebook Messenger conversation, including text, photos, stickers, emoji, voice notes, videos, replies, reactions and exact timestamps, into **one** searchable, Messenger-styled PDF.

> **Status:** ✅ **Live on the Chrome Web Store** (v0.13.3) as **ChatKeep**, published Dec 2, 2026. Capture and media are verified on live chats, including end-to-end encrypted ones.

## 🏆 Milestone: published on the Chrome Web Store

My first Chrome extension passed Google's review and went **public on December 2, 2026**.

| | |
|---|---|
| ✅ **Status** | Published, public |
| ⭐ **Rating** | 5.0 |
| 🌍 **First installs** | Within **2 days** of launch, from 🇷🇴 Romania (53%), 🇺🇸 United States (21%), 🇩🇪 Germany (11%) and other countries (16%) |
| 🛠️ **Built** | From scratch: capture engine, reload guard, chunked PDF pipeline, EN/বাংলা UI |

A small win, after many late nights, and the first of many. ✨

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
- Six rich premium themes: Royal Navy (default), Emerald, Ocean Slate, Royal Wine, Espresso, Amethyst, chosen from the ⚙ panel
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
  lib/                 pdf-lib 1.17.1 (MIT, unmodified), export code, settings.js (schema, validation, pacing),
                       i18n.js (EN/বাংলা), themes.css
```

## Using the extension

1. Install **ChatKeep** from the Chrome Web Store (search "ChatKeep Messenger Chat Export to PDF"). For development: open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the `extension/` folder.
2. Open a conversation at `facebook.com/messages/t/<id>` (or `/messages/e2ee/t/<id>`). If the popup asks, click **Reload page**.
3. Click the extension icon, check the settings, then **Start**. Keep the tab visible and don't scroll in it; closing the popup is fine.
4. When it finishes (or after **Stop**), click **View chat / Download PDF**, then **Download PDF**. One file goes to Downloads.

Settings in the popup:

| Setting | Default | What it does |
|---|---|---|
| Continue where you stopped | automatic | On if the last run was stopped or stalled. Starts from the oldest saved message (the newer part is passed quickly, without downloading media again) and shows the exact resume point |
| Collect photos | on | Keeps every photo in the PDF |
| Collect voice messages | off | Optional; plays each voice note silently to save it, so runs are slower |
| Reload protection | on | Keeps going even if Facebook reloads the page; shows whether protection is really active |
| Speed (in ⚙) | Balanced | Safe / Balanced / Fast pause between batches (0.6–1.2 s, 0.2–0.5 s, 0.06–0.18 s), adjusted automatically while running |

The main popup keeps the four switches; speed, the run summary, the suggestion, the validation report and reset live in the ⚙ panel (a dot on ⚙ means something there needs a look).

How the settings work together:

- **Adaptive pacing.** Pauses grow ×2 on every empty batch (up to ×4) and shrink by 0.1 after each good one. Facebook's response time is tracked as a moving average; if it doubles against the first five batches, pauses grow too. The popup shows the live factor.
- **Live rate.** While running, the progress card shows messages per minute.
- **Checks before Start.** A warning (press Start again to continue) appears when Facebook blocked the last run and Speed isn't Safe, when voice is on with Fast, or when less than 1 GB of disk is free.
- **Suggestions from history.** The last three runs of the chat are read from the run log: a block suggests Safe, repeated stalls suggest one step slower, a clean Safe run suggests Balanced.
- **Skipped media.** Photos or voice notes skipped while collection was off are counted, with a note when "Continue where you stopped" would pass over them.
- Settings are locked during a run and show what the run actually uses. They are validated on every read (wrong values fall back to defaults and are listed in the ⚙ panel), and the panel can reset them.

On the chat page you can also turn off photos, leave out the embedded voice/video files, or choose **Lighter PDF** (large photos as 1600 px JPEG). These choices are remembered.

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
| 4.5 | Settings: schema and validation, speed profiles, adaptive pacing, preflight checks, suggestions | ✅ built (v0.10) · ⏳ live-run test pending |
| 5 | Jump-to-position resume via search (only if needed) | 💤 not planned yet |
| 6 | Chrome Web Store release | ✅ published Dec 2, 2026 (v0.13.3) |

## Privacy & disclaimer

- Built for **personal backup of your own conversations**. Respect the privacy of the people you talk to.
- Everything runs locally in your browser. No analytics, no remote servers.
- This is an independent project. It is **not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc.** "Facebook" and "Messenger" are trademarks of their respective owners.
- Automated interaction may conflict with the platform's terms. Use it responsibly, at a moderate speed, and at your own risk.

## License

[MIT](LICENSE)
