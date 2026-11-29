// moderation/index.js: decides whether a chat message is harmful by its MEANING.
//
// 1. EMBED. A small language model (all-MiniLM-L6-v2) turns the message into a list
//    of 384 numbers (an embedding). Sentences with similar meaning get similar
//    numbers, so "go jump off a bridge" lands near "go kill yourself" even though
//    they share no words.
//
// 2. CLASSIFY. A classifier trained by train.js (saved in data/model.json) turns
//    those 384 numbers into a probability for each category: safe, harassment,
//    threat, hate, self_harm. It learned from about 11,000 examples:
//      - our handwritten examples (examples.js), which count the most
//      - Civil Comments: news-site comments rated by several people each
//      - MuTox: speech clips labeled by people who listened to how they were said
//    See train.js for the math.
//
// 3. DECIDE. The message is blocked if P(harmful) = 1 - P(safe) is at least the
//    model's cutoff. The cutoff was chosen so that at most 5% of normal comments in
//    a separate test set get blocked.
//
// If data/model.json is missing, it falls back to the simpler method: comparing the
// message with the handwritten examples and seeing which category's examples are
// closest. The handwritten examples are also used to show the "most similar example"
// when explaining a decision.

const fs = require('fs');
const path = require('path');
const { CATEGORIES } = require('./examples');

const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
const MODEL_FILE = path.join(__dirname, 'data', 'model.json');
const USE_CLASSIFIER = process.env.MODERATION_CLASSIFIER !== '0' && fs.existsSync(MODEL_FILE);

// ---- Fallback method settings (only used without data/model.json) ----
const TOP_K = 3;          // how many nearest examples to average per category
// Chosen with test-cases.js. A lower margin (0.05) also blocked "as a Black woman this
// election worries me", so we accept missing 2 borderline insults instead.
const MIN_SCORE = 0.25;   // below this, the message isn't close to ANY harmful example
const MARGIN = 0.07;      // how much a harmful category must beat `safe` by

let embedder = null;      // the loaded embedding model
let classifier = null;    // weights from data/model.json
let exampleVectors = [];  // [{ category, text, vector }] for every handwritten example
let loading = null;       // the promise from load(), so it only runs once

// Turn sentences into vectors. `normalize: true` scales every vector to length 1,
// which makes cosine similarity a simple dot product.
async function embed(texts) {
  const output = await embedder(texts, { pooling: 'mean', normalize: true });
  return output.tolist();
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// Load everything once. The first run downloads the embedding model (~23 MB) and
// caches it, so later starts are fast and work offline.
function load() {
  if (!loading) {
    loading = (async () => {
      // transformers.js is an ES module and this server uses require(), so import it this way
      const { pipeline } = await import('@huggingface/transformers');
      embedder = await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' });

      const entries = Object.entries(CATEGORIES).flatMap(([category, { examples }]) =>
        examples.map((text) => ({ category, text })));
      const vectors = await embed(entries.map((e) => e.text));
      exampleVectors = entries.map((e, i) => ({ ...e, vector: vectors[i] }));

      if (USE_CLASSIFIER) {
        classifier = JSON.parse(fs.readFileSync(MODEL_FILE, 'utf8'));
        console.log(`Moderation ready: trained classifier (cutoff ${classifier.cutoff})`);
      } else {
        console.log(`Moderation ready: comparing with ${exampleVectors.length} handwritten examples (no trained model)`);
      }
    })();
  }
  return loading;
}

const isReady = () => exampleVectors.length > 0;

// The handwritten example closest in meaning, to help explain a decision
function nearestExample(vector) {
  let nearest = null;
  for (const ex of exampleVectors) {
    const similarity = dot(vector, ex.vector);
    if (!nearest || similarity > nearest.similarity) nearest = { text: ex.text, category: ex.category, similarity };
  }
  return { ...nearest, similarity: Number(nearest.similarity.toFixed(3)) };
}

// Classifier: one score per category (bias + weights · embedding), then softmax
// turns the scores into probabilities that add up to 1.
function classify(vector) {
  const scores = classifier.weights.map((w, c) => classifier.bias[c] + dot(w, vector));
  const max = Math.max(...scores);
  const exps = scores.map((s) => Math.exp(s - max));
  const total = exps.reduce((a, b) => a + b, 0);
  return Object.fromEntries(classifier.classes.map((c, i) => [c, exps[i] / total]));
}

// Fallback: average similarity to each category's TOP_K closest examples
function nearestScores(vector) {
  const byCategory = {};
  for (const ex of exampleVectors) (byCategory[ex.category] ??= []).push(dot(vector, ex.vector));
  const scores = {};
  for (const [category, sims] of Object.entries(byCategory)) {
    const top = sims.sort((a, b) => b - a).slice(0, TOP_K);
    scores[category] = top.reduce((a, b) => a + b, 0) / top.length;
  }
  return scores;
}

const round = (n) => Number(n.toFixed(3));

// The main function the server calls.
// Returns { allowed, category, label, ... } plus the numbers behind the decision
async function moderate(text) {
  // If the model isn't loaded yet (server just started) or failed to load, let the
  // message through and say so in the log. This keeps chat working instead of
  // blocking everyone; the tradeoff is a short window with no checks.
  if (!isReady()) return { allowed: true, category: null, reason: 'model not loaded' };

  const [vector] = await embed([text]);
  const nearest = nearestExample(vector);

  if (classifier) {
    const probs = classify(vector);
    const harmfulProb = 1 - probs.safe;
    const [category] = Object.entries(probs).filter(([c]) => c !== 'safe').sort((a, b) => b[1] - a[1])[0];
    const harmful = harmfulProb >= classifier.cutoff;
    return {
      method: 'classifier',
      allowed: !harmful,
      category: harmful ? category : null,
      label: harmful ? CATEGORIES[category].label : null,
      topHarmful: category,
      harmfulProb: round(harmfulProb),
      cutoff: classifier.cutoff,
      probs: Object.fromEntries(Object.entries(probs).map(([c, p]) => [c, round(p)])),
      nearest,
    };
  }

  const scores = nearestScores(vector);
  const [category, best] = Object.entries(scores).filter(([c]) => c !== 'safe').sort((a, b) => b[1] - a[1])[0];
  const harmful = best >= MIN_SCORE && best - scores.safe >= MARGIN;
  return {
    method: 'nearest',
    allowed: !harmful,
    category: harmful ? category : null,
    label: harmful ? CATEGORIES[category].label : null,
    topHarmful: category,
    score: round(best),
    safeScore: round(scores.safe),
    nearest,
  };
}

// A plain-English explanation of a decision, for testing (MODERATION_DEBUG=1).
function explain(v) {
  if (!v.nearest) return `Not checked (${v.reason || 'no score'})`;
  const pct = (n) => `${Math.round(n * 100)}%`;
  const verdict = v.allowed ? 'Allowed' : 'Blocked';
  const similar = `Most similar handwritten example: "${v.nearest.text}" (${v.nearest.category}, ${pct(v.nearest.similarity)} similar).`;
  if (v.method === 'classifier') {
    return `${verdict}. Chance it's harmful: ${pct(v.harmfulProb)} (blocks at ${pct(v.cutoff)}). ` +
      `Most likely harm: ${v.topHarmful} (${pct(v.probs[v.topHarmful])}). ${similar}`;
  }
  return `${verdict}. Closest harmful category: ${v.topHarmful} (${pct(v.score)} match) vs allowed messages (${pct(v.safeScore)} match). ` +
    `Needs at least ${pct(MIN_SCORE)} and a lead of ${pct(MARGIN)} to block. ${similar}`;
}

module.exports = { load, moderate, explain, isReady, USE_CLASSIFIER };
