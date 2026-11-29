# Globe Chat

A news globe with live chat for each country. Spin the globe, click a country, and talk about that country's news with everyone else viewing it. The chat stays off until a country is selected.

This is a standalone prototype. It doesn't use the React frontend, the Express backend, or Supabase in this repo. It has its own small server.

## Run it

You need Node.js 18 or newer.

```bash
cd globe-chat
npm install
npm start            # then open http://localhost:3000
```

Open two browser tabs and click the same country in both to see messages arrive live.

If you get `EADDRINUSE`, something else is already using port 3000. Stop it, or run `PORT=3001 npm start`.

## How it works

| File | What it does |
|---|---|
| `server.js` | Serves the site and runs the chat. Each country is its own Socket.IO room, so messages only reach people viewing that country. It also checks and cleans messages and saves chats to `data/chat-history.json`. |
| `public/index.html` | Page layout: the globe view and the chat panel. |
| `public/app.js` | Browser code: draws the globe, the starfield, and the chat panel, and talks to the server. |
| `public/style.css` | All styling. The colors are named variables at the top. |
| `public/countries.geojson` | Country outlines, names, and 3 letter codes (used as chat room names). |
| `public/fonts/` | Chakra Petch and IBM Plex Sans, stored locally so they work offline (license files included). |
| `backups/classic-ui/` | The earlier, simpler look. It isn't used by the app. |

## Chat rules (set at the top of `server.js`)

- You can only send a message after selecting a country.
- Messages are limited to 500 characters and one per second per person.
- Invisible and text-flipping characters are removed, and anything over 10 KB is refused.
- The newest 50 messages per country are kept. Saved chats live in `data/`, which is in `.gitignore`.

## Moderation (`moderation/`)

Messages are checked by **meaning**, not by a list of banned words. A small language model (all-MiniLM-L6-v2, run locally with `@huggingface/transformers`) turns each message into an embedding, a list of 384 numbers. That embedding is compared with labeled example sentences for harassment, threats, encouraging self-harm, hate, and allowed messages (`safe`). A message is blocked only when it is clearly closer to a harmful category than to the allowed examples. The sender is told why and keeps their text, so nothing is silently removed.

| File | What it does |
|---|---|
| `moderation/examples.js` | The example sentences the moderator learns from. Add sentences here to teach it. |
| `moderation/index.js` | Embeds messages, scores them by cosine similarity, and makes the decision. The thresholds are at the top. |
| `moderation/test-cases.js` | Separate messages with the expected answer, used to measure accuracy. |
| `moderation/test.js` | Run `npm run test:moderation` to see what's caught, missed, and wrongly blocked. |

The first start downloads the model (about 23 MB) and caches it. Until it's loaded, messages are let through.

### Learning from how people say things (MuTox, optional)

Whether a sentence is harmful often depends on tone of voice. [MuTox](https://github.com/facebookresearch/seamless_communication/tree/main/src/seamless_communication/cli/toxicity/mutox) (Meta, MIT license) is a dataset of speech clips that people **listened** to and labeled, including whether a clip was said with an aggressive tone or as a veiled threat. `npm run import:mutox` turns its English transcripts into examples:

- **Harmful:** clips listeners heard as aggressive or threatening (no slurs or sexual content).
- **Safe:** clips that look harsh as text (a text-only detector scored them toxic) but that listeners heard as fine.

The examples are saved in `moderation/mutox-examples.json` and are **off by default**. Turn them on with `MODERATION_MUTOX=1` (PowerShell: `$env:MODERATION_MUTOX=1; npm start`).

Results, using thresholds tuned on MuTox's `dev` clips and measured on its separate `devtest` clips (`npm run test:mutox`):

| | Handwritten only | With MuTox |
|---|---|---|
| Ranking quality on unseen MuTox clips (0.5 = coin flip, 1 = perfect) | 0.575 | **0.708** |
| Clips heard as fine that were wrongly blocked | 24.8% | **7.5%** |
| Harmful clips caught | **41.6%** | 29.6% |
| Our 22 chat test cases | **20/22** | 18/22 |

Most of the gain comes from the "looks harsh, heard as fine" examples. MuTox is mostly sermons and audiobooks rather than chat, which is why it does a little worse on chat-style insults.
