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

Messages are checked by **meaning**, not by a list of banned words.

1. A small language model (all-MiniLM-L6-v2, run locally with `@huggingface/transformers`) turns each message into an embedding: 384 numbers that capture its meaning.
2. A classifier turns those numbers into a probability for each category: safe, harassment, threat, hate, or encouraging self-harm.
3. The message is blocked if the chance it's harmful is above a cutoff. The sender is told why and keeps their text, so nothing is silently removed.

The classifier (multinomial logistic regression, explained in `train.js`) learned from about 11,000 examples:

| Source | What it adds | License |
|---|---|---|
| `examples.js` (handwritten) | Our exact rules. Each counts 50 times as much as a dataset example. | ours |
| [Civil Comments](https://huggingface.co/datasets/google/civil_comments) | News-site comments, each rated by several people. Insults only count as harassment if aimed at "you", since criticizing politicians is allowed. Half the safe examples mention an identity ("as a gay man…") so the model doesn't learn that naming a group is harmful. | CC0 |
| [MuTox](https://github.com/facebookresearch/seamless_communication/tree/main/src/seamless_communication/cli/toxicity/mutox) | Speech clips labeled by people who **listened** to them, including tone of voice: clips said aggressively or as veiled threats, and clips that look harsh as text but were heard as fine. | MIT |

### Results

Measured on messages the model never trained on (`npm run test:datasets`):

| | Before (closest handwritten examples) | Now (trained classifier) |
|---|---|---|
| Harmful news comments caught, at about the same false-alarm rate | 25% | **50%** |
| Normal news comments wrongly blocked | 5.3% | 5.9% |
| Normal comments mentioning an identity wrongly blocked | 5.5% | 5.9% |
| Our 22 handwritten test cases (`npm run test:moderation`) | 20/22 | 21/22 |

The MuTox test set is mostly sermons and audiobooks, so the model wrongly blocks about 30% of those clips. That's fine for a chat about news, but it shows the model is tuned for chat-style text.

### Commands

| Command | What it does |
|---|---|
| `npm run test:moderation` | Runs the 22 handwritten test cases |
| `npm run test:datasets` | Runs about 3,800 dataset messages the model never trained on |
| `npm run train:moderation` | Retrains the classifier (about 2 minutes). Run this after editing `examples.js`. |
| `npm run import:civil` / `npm run import:mutox` | Rebuilds the dataset files in `moderation/data/` from the original datasets |

Start the server with `MODERATION_DEBUG=1` (PowerShell: `$env:MODERATION_DEBUG=1; npm start`) to see the reason for every decision in the terminal and under the chat box. If `moderation/data/model.json` is missing, it falls back to comparing messages with the handwritten examples.
