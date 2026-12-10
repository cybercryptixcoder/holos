# Holos

![Holos on a phone: a check-in to confirm, your context as pastel cards by category, editing a card, and settings](docs/screenshot.png)

**Your context, for the AI you already use.** Holos is the context layer, not another assistant: it holds a short, true set of cards about your life and hands them to Claude (or ChatGPT, Gemini, Cursor and others) through a live connection. Share a photo, a link, an invite or a screenshot to it; Holos reads it and asks one question ("Going?"), and your answer becomes a card. Next time you talk to Claude, it already knows. You rarely open Holos itself: you share things in, answer the odd notification ("Still going on Friday?"), and look everything over in one place when you want to.

Live: **https://holos.apparentlyworks.com**

## What it does

Holos is a web app you install on your phone from the browser (Chrome: menu, then Install app; Safari: Share, then Add to Home Screen). Installed, it opens like an app, works offline, and on Android shows up in the share sheet.

- **Share in, confirm in one tap.** Share from any app on Android, type or dictate into the box at the bottom, take a photo, or use the bookmark on a computer. The AI proposes the card (with the date and time worked out) and you pick from two or three answers. Updates change the existing card instead of making a duplicate, and the old version is kept.
- **One screen.** Cards waiting for a yes at the top, then everything Holos knows about you as a stack of colour-coded cards, one per category, with search. Settings, Connect Claude, import and backups sit behind the menu.
- **Connect Claude in one tap.** Holos makes Claude its own private address (MCP) that reads only the categories you allow, never private cards; the page walks you through adding it as a custom connector and gives you one line for Claude's instructions so it uses Holos like memory. Claude can suggest a card, which waits for your yes. Other AIs connect the same way. Works with the current MCP protocol and the 2026-07-28 stateless one.
- **Keeps itself true.** A plan later this week that you wrote down a while ago gets a "Still going?"; a plan that has passed gets a "Did it happen?"; interests you haven't mentioned in months get a "Still true?". With notifications on, these arrive as notifications with answer buttons (installed on Android, Holos checks about once a day, 9 am to 9 pm).
- **Start with what you already have.** Paste what ChatGPT, Claude or Gemini has saved about you, or drop a WhatsApp chat with yourself, Telegram Saved Messages, Google Keep, Apple Notes, or a ChatGPT or Claude export. You review every card before anything is kept.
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
python3 tests/e2e/test_app.py            # capture, check-ins, editing, onboarding, backup (add --phone for a phone screen)
python3 tests/e2e/test_sync.py           # sync, pairing, MCP connections, capture link
python3 tests/e2e/test_device.py         # share sheet, bookmark, offline, notifications
python3 tests/e2e/test_caps.py           # rate limits and the daily spending cap
```

## How it's built

Plain JavaScript, no framework. Cloudflare Pages serves the app; Pages Functions handle AI reading (DeepSeek V4.1 Flash via Luminal, behind a per-visitor rate limit and a hard daily spending cap), the encrypted sync store (D1) and the MCP endpoint. See `DEPLOY.md` for the settings it needs.

---

Holos is a personal project by Shreyas Naik. Questions: hello@apparentlyworks.com
