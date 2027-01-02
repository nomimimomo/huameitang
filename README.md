# Huameitang (话梅糖)

[简体中文](README_zh.md)

A lightweight companion watch-and-phone extension for SillyTavern (minimum client `1.13.4`, compatible with `1.20.1+`). Collapsed, it sits in the corner as a watch face showing playback status or a digital clock, date and next Editor event, popping up incoming message previews without stealing `#send_textarea` focus or pausing audio.

Current version: **1.4**.

## Installation

Install through SillyTavern (**do not manually unpack a ZIP**):

1. Open **Extensions → Install extension**.
2. Paste `https://github.com/nomimimomo/huameitang` and install.
3. Refresh SillyTavern and open a character or group chat.

## Calendar and Todo

Tap the time or use the Huameitang entry in the extensions menu. The three shortcuts open messages, calendar and music. Choose a dial background in Settings.

**Editor** follows your device clock. Todo is private to Editor. A deadline puts the item on the calendar. Tap a title to edit or delete it, or tap the circle to mark it complete. The month heading returns to today.

**Story** uses a clock you set manually for this chat and persona. User represents your in-story persona. Char represents the selected active character. Check User ↔ Char only for one shared event. Editing or deleting it affects both columns. No story reminders fire while the story time is unknown.

Plans stay in browser IndexedDB and are excluded from model requests, chat, world books and mailbox backups. Clearing site data removes them. Browser reminders can be delayed or missed when the tab is suspended or closed.

## Key Features

- **Watch Face & Adaptive UI**: Theme-adaptive colors from `--SmartTheme*` with offscreen Canvas sRGB normalization and a 4.6:1 contrast guard (`>=0.92` opacity clamp, no `@layer` / `rem` pollution, mobile `backdrop-filter` disabled), 24/16/8/4px spacing, mobile gesture sheets (half/full/collapsed) and 16px edge snapping, bilingual `zh-CN` / `en` interface, `prefers-reduced-motion` support, and safe-area insets.
- **Non-Destructive Message Sync**: Automatically parses incoming character messages with recipient whitelisting and group chat isolation (`original_avatar` + `groupId`), never writing to `chat[i].mes` or `chat[i].extra`. Includes auto-yield for third-party phone/iframe extensions (including JS-Slash-Runner v4.13.2 `.TH-streaming`), expanded community exclusion tags, and optional zero-ReDoS declarative custom format packs.
- **Storage & Multi-Tab Coordination**: Native IndexedDB storage with capped lightweight `localStorage` mirror, optional manual `/api/files` server snapshot backup, two-step offline `.json` backup/restore (excludes local audio blobs, prototype-pollution & depth guard, idempotent batched merge), `BroadcastChannel` + `storage` fallback bus (`hmt_sync_v1`), audio mutual exclusion across tabs, and safe `visibilitychange` flushing (no `readwrite` IDB transactions in `pagehide`).
- **Independent Character Chat & AU Worldbooks**: Streaming responses with isolated stop controls via `ConnectionManagerRequestService` (never switches your main connection), plus safe 39-field AU worldbook drafting (`constant` / `vectorized` mutual exclusion).
- **Single-`<audio>` Listen Together / Podcast / BGM**:
  - **Listen Together**: Same-origin Rainday music integration with optional character song reactions.
  - **Podcast**: Public Apple iTunes Search & Lookup (no key, no RSS fetching during search, rate-limited with session cache), HTTPS direct-link validation (private/`::ffff:`/credentials blocked, signed URLs session-only), platform & short-link safe external open (Apple Podcasts, Xiaoyuzhou, Ximalaya, Spotify), `0.75–2x` playback speed with pitch preservation, VOD capability probing, event-driven resume bookmarks, dual-track sleep timer (time/end-of-episode with safe volume fade fallback), OPML 2.0 import/export with XML safety gates and 3-tier proxy-free fallback, and Podcasting 2.0 JSON / Podlove `<psc:chapters>` chapters with click-to-seek and opt-in cover reveal.
  - **BGM**: Multi-file local audio import (pure extension `accept`, isolated session-only `mintedBlobUrls` registry), scene playlists, loop/single/shuffle modes, and progress seeking.
- **Reading Helpers & Diagnostics**: `#tts_audio` audio ducking (pause-and-resume for podcasts and read-only volumes), offline message search/highlight/pin/Markdown export, configurable toggle shortcuts (`Alt+Shift+H` default preset to avoid `Alt+Shift+P` conflicts) + trusted-only `Esc` arbitration with CJK IME send guard, streaming `<think>` stripping + cross-version `AbortError` handling + local token estimation, zero-side-effect regex preview sandbox (12 write macros blocked + classic Blob Worker timeout), persistent ARIA status announcer + `forced-colors: active` high-contrast survival + roving tabindex + SC 2.5.8 target sizing, SillyTavern Slash commands (`/hmt-open`, `/hmt-unread`, `/hmt-bgm`), native `manifest.hooks.clean` cleanup with `/api/files/delete` and manual fallback button, mobile audio interruption guard + standalone PWA server snapshot recovery, opt-in background title/desktop unread notifications, and a redacted diagnostic report dialog.

## Privacy & Network Disclosure

This extension sends no telemetry and makes no external requests on startup. When explicitly enabled or triggered by the user: (1) optional AI features send chat context to your configured LLM provider via SillyTavern; (2) optional podcast search sends query terms to the public Apple iTunes Search API; (3) optional server backup stores/deletes snapshots in your SillyTavern user directory via `/api/files` (otherwise data stays in browser IndexedDB).

iOS Safari note: non-PWA browser tabs inactive for 7 days may have browser storage cleared by ITP. Enable server backup or add SillyTavern to your Home Screen for durability.

## License

Licensed under the [GNU AGPLv3](LICENSE).

## Issues & Feedback

Report bugs or suggestions at [GitHub Issues](https://github.com/nomimimomo/huameitang/issues). Please include the extension version, SillyTavern version, screen size, and reproduction steps (or a redacted diagnostic report). Do not post API keys or private chat content.
