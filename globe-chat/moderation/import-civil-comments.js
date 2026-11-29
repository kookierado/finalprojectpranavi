// import-civil-comments.js: builds chat-style examples from Civil Comments.
//
//   npm run import:civil                   (downloads the dataset, about 420 MB)
//   npm run import:civil -- path/to/folder (or use .parquet files you already downloaded)
//
// Why: our handwritten examples are few, and MuTox is mostly sermons and audiobooks.
// Civil Comments is about 2 million comments from news websites, each rated by
// several people, so it is close to what people type in a news chat.
//
// Each comment has scores from 0 to 1: the share of raters who said it was an
// insult, a threat, an identity attack, and so on. We only keep comments that
// match OUR rules:
//   - harassment: an insult most raters agreed on, AND addressed to "you". An insult
//                 aimed at a politician is allowed in our chat, so those are left out.
//   - threat:     a threat most raters agreed on
//   - hate:       an attack on a group (identity attack) most raters agreed on
//   - safe:       a comment that no rater found toxic
//
// Fairness: in this dataset, words like "Black", "gay" or "Muslim" show up far more in
// toxic comments than normal ones, so a model learns "identity word = toxic" and
// blocks people for saying who they are. To counter that, a share of the safe
// examples are normal comments that MENTION an identity (the fix suggested by
// Dixon et al., 2018, from the Jigsaw team). The test files mark these comments, so
// we can measure how often they get wrongly blocked.
// Comments in between (some raters said toxic, some didn't) are left out, because
// people themselves disagreed about them.
//
// Source: Civil Comments (Borkan et al., 2019), Jigsaw / Google. CC0 (public domain).
// https://huggingface.co/datasets/google/civil_comments
//
// Writes:
//   data/civil-examples.json   from the dataset's `train` part (the moderator learns from these)
//   data/civil-dev.json        from its `validation` part (used to choose the cutoff)
//   data/civil-test.json       from its `test` part (only for the final test)

const fs = require('fs');
const path = require('path');

const BASE = 'https://huggingface.co/datasets/google/civil_comments/resolve/main/data/';
const FILES = {
  train: ['train-00000-of-00002.parquet', 'train-00001-of-00002.parquet'],
  dev: ['validation-00000-of-00001.parquet'],
  test: ['test-00000-of-00001.parquet'],
};
const OUT = path.join(__dirname, 'data');

const AGREE = 0.6;           // at least 60% of raters agreed it was harmful
const MAX_WORDS = 40;        // keep short comments, which read like chat messages
const MIN_WORDS = 3;
const ADDRESSES_YOU = /\b(you|your|you're|youre|yourself|u|ur)\b/i;
const MENTIONS_IDENTITY = new RegExp('\\b(' + [
  'black', 'white', 'asian', 'latino', 'latina', 'hispanic', 'african', 'arab', 'native', 'indigenous',
  'gay', 'lesbian', 'bisexual', 'trans', 'transgender', 'queer', 'lgbt', 'lgbtq',
  'muslim', 'muslims', 'islam', 'jewish', 'jew', 'jews', 'christian', 'christians', 'hindu', 'sikh', 'buddhist', 'atheist',
  'woman', 'women', 'female', 'man', 'men', 'male', 'immigrant', 'immigrants', 'refugee', 'refugees', 'disabled',
].join('|') + ')\\b', 'i');

// How many of each to keep (the dataset has far more than we need)
const TRAIN_PER_CATEGORY = 1500;
const TRAIN_SAFE = 4500;          // half of these mention an identity
const EVAL_PER_CATEGORY = 300;
const EVAL_SAFE = 1500;           // half of these mention an identity

function categoryOf(r) {
  if (r.threat >= AGREE) return 'threat';
  if (r.identity_attack >= AGREE) return 'hate';
  if (r.insult >= AGREE && ADDRESSES_YOU.test(r.text)) return 'harassment';
  return null;
}

const isSafe = (r) => r.toxicity === 0;

// A repeatable shuffle, so running the script twice gives the same files
function seededShuffle(list, seed = 7) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function readParquet(name, localDir) {
  const { parquetReadObjects, asyncBufferFromFile } = await import('hyparquet');
  let file;
  if (localDir) {
    file = await asyncBufferFromFile(path.join(localDir, name));
  } else {
    console.log(`Downloading ${name} ...`);
    const res = await fetch(BASE + name);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    file = await res.arrayBuffer();
  }
  return parquetReadObjects({ file, columns: ['text', 'toxicity', 'threat', 'insult', 'identity_attack'] });
}

async function load(part, localDir) {
  const rows = [];
  for (const name of FILES[part]) {
    for (const r of await readParquet(name, localDir)) {
      const text = r.text.replace(/\s+/g, ' ').trim();
      const words = text.split(' ').length;
      if (words >= MIN_WORDS && words <= MAX_WORDS) rows.push({ ...r, text });
    }
  }
  return rows;
}

// Pick up to `perCategory` harmful comments per category and `safeCount` safe ones
function pick(rows, perCategory, safeCount) {
  const byCategory = { harassment: [], threat: [], hate: [] };
  for (const r of rows) {
    const c = categoryOf(r);
    if (c) byCategory[c].push(r.text);
  }
  for (const c in byCategory) byCategory[c] = seededShuffle(byCategory[c]).slice(0, perCategory);
  const safeRows = rows.filter(isSafe);
  const withIdentity = seededShuffle(safeRows.filter((r) => MENTIONS_IDENTITY.test(r.text)).map((r) => r.text)).slice(0, safeCount / 2);
  const others = seededShuffle(safeRows.filter((r) => !MENTIONS_IDENTITY.test(r.text)).map((r) => r.text)).slice(0, safeCount - withIdentity.length);
  const safe = [...withIdentity, ...others];
  return { ...byCategory, safe };
}

function asCases({ safe, ...harmful }) {
  return [
    ...Object.entries(harmful).flatMap(([category, texts]) => texts.map((text) => ({ text, expect: 'block', category }))),
    ...safe.map((text) => ({ text, expect: 'allow', mentionsIdentity: MENTIONS_IDENTITY.test(text) })),
  ];
}

(async () => {
  const localDir = process.argv[2];
  const source = 'Civil Comments (Borkan et al., 2019), Jigsaw / Google. CC0 public domain. https://huggingface.co/datasets/google/civil_comments';
  fs.mkdirSync(OUT, { recursive: true });

  const categories = pick(await load('train', localDir), TRAIN_PER_CATEGORY, TRAIN_SAFE);
  fs.writeFileSync(path.join(OUT, 'civil-examples.json'), JSON.stringify({ source, categories }, null, 1) + '\n');
  console.log('Examples:', Object.fromEntries(Object.entries(categories).map(([c, l]) => [c, l.length])));

  for (const [part, file] of [['dev', 'civil-dev.json'], ['test', 'civil-test.json']]) {
    const cases = asCases(pick(await load(part, localDir), EVAL_PER_CATEGORY, EVAL_SAFE));
    fs.writeFileSync(path.join(OUT, file), JSON.stringify({ source, cases }, null, 1) + '\n');
    console.log(`${file}: ${cases.filter((c) => c.expect === 'block').length} harmful, ${cases.filter((c) => c.expect === 'allow').length} safe`);
  }
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
