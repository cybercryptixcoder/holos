# Holos

![Holos on a phone: the week ahead, a card to confirm, and your cards by category](docs/screenshot.png)

**Small cards about your life that every AI can read.** Every AI you use starts out knowing nothing about you, and the ones that remember keep it to themselves. Holos keeps one short, true set of cards about you that you can hand to any of them. Share an invite, a deadline, a screenshot or a link; Holos reads it and asks one question ("Going?"), and the answer becomes a card. Claude, ChatGPT, Gemini, Cursor and others can read your cards through a live connection, or you can paste a brief written for the task in front of you.

Live: **https://holos.apparentlyworks.com**

## What it does

Holos is a web app you install on your phone from the browser (Chrome: menu, then Install app; Safari: Share, then Add to Home Screen). Installed, it opens like an app, works offline, and on Android shows up in the share sheet.

- **Add anything, confirm in one tap.** Type, paste, drop a screenshot, share from your phone, or use the bookmark on a computer. The AI proposes the card (with the date and time worked out) and you pick from two or three answers. Updates change the existing card instead of making a duplicate, and the old version is kept.
- **Now.** What's coming up this week and next, what you're in the middle of, and what you've been into lately.
- **Start with what you already have.** Paste what ChatGPT, Claude or Gemini has saved about you, or drop a WhatsApp chat with yourself, Telegram Saved Messages, Google Keep, Apple Notes, or a ChatGPT or Claude export. You review every card before anything is kept.
- **Brief.** Say what you're about to do ("plan my weekend") and get a short brief with only the cards that help, ready to paste into any AI. There's also a standing profile for custom-instructions boxes.
- **Live connections (MCP).** Each AI gets its own private address that can read only the categories you allow, never private cards. An AI can suggest a new card, but it only reaches your inbox until you confirm it. Works with the current MCP protocol and the 2026-07-28 stateless one.
- **Keeps itself true.** Past dates move to history, a recently due plan gets a "Done?" check-in, and stale interests get asked about once in a while.
- **Private by default where it matters.** Health and money cards are private: never sent to any AI.

## How your data is handled

Cards live in your browser (IndexedDB). There are no accounts. When you add something, that one item goes to the AI model to be read and the answer comes back; nothing is stored on the server. Sync is optional: it keeps an end-to-end encrypted copy so your devices stay in step and your connected AIs can read the cards that each connection allows. Keys stay on your devices; the server only ever sees ciphertext. You can delete the synced copy at any time.

## Run it locally

You need Node 20 or newer.

```sh
npm install
cp .dev.vars.example .dev.vars   # add your own LUMINAL_API_KEY
npm run dev                      # http://localhost:8788
```

`npm test` runs the unit tests. The end-to-end tests drive Chrome with Playwright and use live AI calls:

```sh
pip install playwright mcp requests
python3 tests/e2e/test_app.py            # capture, cards, brief, onboarding, backup (add --phone for a phone screen)
python3 tests/e2e/test_sync.py           # sync, pairing, MCP connections, capture link
python3 tests/e2e/test_device.py         # share sheet, bookmark, offline
python3 tests/e2e/test_caps.py           # rate limits and the daily spending cap
```

## How it's built

Plain JavaScript, no framework. Cloudflare Pages serves the app; Pages Functions handle AI reading (DeepSeek V4.1 Flash via Luminal, behind a per-visitor rate limit and a hard daily spending cap), the encrypted sync store (D1) and the MCP endpoint. See `DEPLOY.md` for the settings it needs.

---

Holos is a personal project by Shreyas Naik. Questions: hello@apparentlyworks.com
