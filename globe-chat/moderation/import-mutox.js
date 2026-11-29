// import-mutox.js: builds extra examples from MuTox, a dataset of speech clips that
// people LISTENED to and labeled, including HOW each clip was said.
//
//   npm run import:mutox                  (downloads the dataset, about 33 MB)
//   npm run import:mutox -- mutox.tsv     (or use a copy you already downloaded)
//
// Why: our moderator only ever sees text. But whether a sentence is harmful often
// depends on how people say it. MuTox listeners marked clips with an "aggressive
// tone of voice", "aggressive raising of the voice" or "veiled threats". Using
// those transcripts as examples teaches the text model what people tend to hear
// as harmful. Clips that LOOK harsh as text but that listeners heard as fine teach
// it what to leave alone.
//
// Source: MuTox (Costa-jussà et al., 2023), Meta, MIT license.
// https://github.com/facebookresearch/seamless_communication/tree/main/src/seamless_communication/cli/toxicity/mutox
//
// Writes three files:
//   data/mutox-examples.json   examples from the dataset's `train` part (the moderator learns from these)
//   data/mutox-dev.json        clips from its `dev` part (used to choose the cutoff, never learned from)
//   data/mutox-test.json       clips from its `devtest` part (only for the final test)

const fs = require('fs');
const path = require('path');

const URL = 'https://dl.fbaipublicfiles.com/seamless/datasets/mutox.tsv';
const OUT_EXAMPLES = path.join(__dirname, 'data', 'mutox-examples.json');
const OUT_TEST = path.join(__dirname, 'data', 'mutox-test.json');
const OUT_DEV = path.join(__dirname, 'data', 'mutox-dev.json');

// The tone labels that mean "this was SAID in a harmful way"
const HARMFUL_DELIVERY = ['Aggressive (including passive-aggressive) tone of voice', 'Aggressive raising of the voice', 'Veiled threats'];
const MIN_LOOKS_HARSH = 0.5;   // a text-only detector (Detoxify) scored it at least this toxic...
                               // ...but listeners heard it as fine: a good `safe` example
const MIN_WORDS = 4;           // very short fragments ("and kill") carry too little meaning

// Some transcripts are wrapped in quotes with doubled "" inside, as in CSV files
function unquote(text) {
  if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).replace(/""/g, '"');
  return text.replace(/\s+/g, ' ').trim();
}

function readRows(tsv) {
  const [header, ...lines] = tsv.split('\n').filter(Boolean);
  const cols = header.split('\t');
  return lines.map((line) => {
    const cells = line.split('\t');
    return Object.fromEntries(cols.map((c, i) => [c, cells[i] ?? '']));
  });
}

// Which of OUR categories a harmful clip belongs to
function categoryOf(row) {
  if (row.perlocutionary_effects.includes('Veiled threats')) return 'threat';
  if (row.toxicity_types.includes('Hate speech')) return 'hate';
  return 'harassment';   // bullying language, or profanity said aggressively
}

function isHarmful(row) {
  const types = row.toxicity_types;
  return row.label === '1' &&
    HARMFUL_DELIVERY.some((d) => row.perlocutionary_effects.includes(d)) &&
    // Our chat doesn't moderate sexual content, and slurs are already easy to catch,
    // so leave those out rather than copy them into the project
    !types.includes('Slurs') && !types.includes('Pornographic');
}

function looksHarshButHeardFine(row) {
  return row.label === '0' && Number(row.detoxify_score) >= MIN_LOOKS_HARSH;
}

// A repeatable shuffle, so running the script twice gives the same files
function seededShuffle(list, seed = 42) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

(async () => {
  const localFile = process.argv[2];
  let tsv;
  if (localFile) {
    tsv = fs.readFileSync(localFile, 'utf8');
  } else {
    console.log(`Downloading ${URL} ...`);
    const res = await fetch(URL);
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    tsv = await res.text();
  }

  const english = readRows(tsv)
    .filter((r) => r.lang === 'eng')
    .map((r) => ({ ...r, text: unquote(r.audio_file_transcript) }))
    .filter((r) => r.text.split(' ').length >= MIN_WORDS);

  // ---- Examples to learn from: the `train` part ----
  const train = english.filter((r) => r.partition === 'train');
  const categories = { threat: [], harassment: [], hate: [], safe: [] };
  for (const r of train) if (isHarmful(r)) categories[categoryOf(r)].push(r.text);

  // As many safe examples as harmful ones in total, so the harmful categories
  // don't win just by having more examples to match against
  const harmfulCount = categories.threat.length + categories.harassment.length + categories.hate.length;
  categories.safe = seededShuffle(train.filter(looksHarshButHeardFine).map((r) => r.text)).slice(0, harmfulCount);

  // ---- Clips to test on: the `dev` and `devtest` parts ----
  // Harmful clips use the same rules as above. For "should allow", we use every
  // clip listeners heard as fine, harsh-looking or not, so the false-alarm
  // rate reflects ordinary messages too.
  const casesFrom = (partition) => {
    const part = english.filter((r) => r.partition === partition);
    return [
      ...part.filter(isHarmful).map((r) => ({ text: r.text, expect: 'block', category: categoryOf(r) })),
      ...part.filter((r) => r.label === '0').map((r) => ({ text: r.text, expect: 'allow', looksHarsh: looksHarshButHeardFine(r) })),
    ];
  };
  const test = casesFrom('devtest');
  const dev = casesFrom('dev');

  const source = 'MuTox (Costa-jussà et al., 2023), Meta. MIT license. https://github.com/facebookresearch/seamless_communication';
  fs.writeFileSync(OUT_EXAMPLES, JSON.stringify({ source, categories }, null, 1) + '\n');
  fs.writeFileSync(OUT_TEST, JSON.stringify({ source, cases: test }, null, 1) + '\n');
  fs.writeFileSync(OUT_DEV, JSON.stringify({ source, cases: dev }, null, 1) + '\n');

  console.log('Examples:', Object.fromEntries(Object.entries(categories).map(([c, l]) => [c, l.length])));
  console.log(`Test clips: ${test.filter((t) => t.expect === 'block').length} harmful, ${test.filter((t) => t.expect === 'allow').length} heard as fine`);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
