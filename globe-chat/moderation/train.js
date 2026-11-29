// train.js: trains the moderation classifier and saves it to data/model.json.
//
//   npm run train:moderation
//
// Run it again after changing examples.js or re-importing a dataset.
//
// ---------- What "training a classifier" means here ----------
// Before: a message was compared with every example, and whichever category had the
// closest examples won. Hundreds of sermon lines could outvote a dozen chat insults.
//
// Now: we learn one set of weights per category: 384 numbers, one for each number in
// a message's embedding, plus a bias. A message's score for a category is
//
//     score = bias + w1*x1 + w2*x2 + ... + w384*x384
//
// where x1..x384 is the message's embedding. Softmax turns the 5 scores into
// probabilities that add up to 1:
//
//     P(category) = e^score(category) / (sum of e^score over all categories)
//
// Training adjusts the weights a little at a time (gradient descent) so the
// probability of each example's correct category goes up. This is called
// multinomial logistic regression. Because every example pushes on the SAME weights,
// the model learns which directions in meaning signal harm, instead of counting
// neighbors. It can also weigh sources differently, so our handwritten chat examples
// can count more than noisier dataset examples.
//
// A message is blocked when P(harmful) = 1 - P(safe) is at least CUTOFF.

const fs = require('fs');
const path = require('path');

process.env.MODERATION_CLASSIFIER = '0';   // load examples only, not an old model
const { CATEGORIES } = require('./examples');

const DATA = path.join(__dirname, 'data');
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));

// How much each source's examples count. Handwritten examples are few but written
// for exactly our rules, so they count more.
const SOURCE_WEIGHTS = {
  handwritten: Number(process.env.HAND_WEIGHT ?? 50),
  civil: Number(process.env.CIVIL_WEIGHT ?? 1),
  mutox: Number(process.env.MUTOX_WEIGHT ?? 1),
};
const EPOCHS = 400;
const LEARNING_RATE = 0.5;
const L2 = 0.0005;              // keeps weights small, so the model doesn't memorize examples
const TARGET_FALSE_ALARMS = 0.05;  // the cutoff is chosen so at most 5% of safe dev messages are blocked

const CLASSES = ['safe', 'harassment', 'threat', 'hate', 'self_harm'];

async function makeEmbedder() {
  const { pipeline } = await import('@huggingface/transformers');
  const model = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8' });
  return async (texts) => {
    const out = [];
    for (let i = 0; i < texts.length; i += 256) {   // in batches, to limit memory
      out.push(...(await model(texts.slice(i, i + 256), { pooling: 'mean', normalize: true })).tolist());
    }
    return out;
  };
}

function softmax(scores) {
  const max = Math.max(...scores);
  const exps = scores.map((s) => Math.exp(s - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

function predict(model, x) {
  const scores = model.weights.map((w, c) => {
    let s = model.bias[c];
    for (let i = 0; i < x.length; i++) s += w[i] * x[i];
    return s;
  });
  return softmax(scores);
}

function train(data) {
  const D = data[0].x.length;
  const K = CLASSES.length;
  const model = { weights: CLASSES.map(() => new Array(D).fill(0)), bias: new Array(K).fill(0) };

  // Balance the classes: `safe` gets half the total weight and the 4 harmful classes
  // share the other half. So before seeing any words, the model starts at 50/50 on
  // "harmful or not", and its probabilities read naturally. (Giving all 5 classes
  // equal weight would make it start out thinking any message is 80% likely harmful.)
  const classShare = CLASSES.map((c) => (c === 'safe' ? 0.5 : 0.5 / (K - 1)));
  const classTotals = new Array(K).fill(0);
  for (const d of data) classTotals[d.y] += d.w;
  const sampleWeight = data.map((d) => (d.w / classTotals[d.y]) * classShare[d.y]);

  for (let epoch = 0; epoch < EPOCHS; epoch++) {
    const gradW = CLASSES.map(() => new Float64Array(D));
    const gradB = new Float64Array(K);
    data.forEach((d, n) => {
      const p = predict(model, d.x);
      for (let c = 0; c < K; c++) {
        const g = (p[c] - (c === d.y ? 1 : 0)) * sampleWeight[n];   // the gradient of the log loss
        gradB[c] += g;
        for (let i = 0; i < D; i++) gradW[c][i] += g * d.x[i];
      }
    });
    for (let c = 0; c < K; c++) {
      model.bias[c] -= LEARNING_RATE * gradB[c];
      for (let i = 0; i < D; i++) model.weights[c][i] -= LEARNING_RATE * (gradW[c][i] + L2 * model.weights[c][i]);
    }
  }
  return model;
}

const harmProb = (model, x) => 1 - predict(model, x)[0];

// Lowest cutoff that blocks at most TARGET_FALSE_ALARMS of the safe dev messages
function chooseCutoff(model, devCases) {
  const safeProbs = devCases.filter((c) => c.expect === 'allow').map((c) => harmProb(model, c.x)).sort((a, b) => b - a);
  const allowedBlocks = Math.floor(TARGET_FALSE_ALARMS * safeProbs.length);
  return safeProbs[allowedBlocks] + 1e-6;
}

(async () => {
  const embed = await makeEmbedder();
  const examples = [];
  const add = (source, categories) => {
    for (const [category, texts] of Object.entries(categories)) {
      for (const text of texts) examples.push({ text, y: CLASSES.indexOf(category), w: SOURCE_WEIGHTS[source] });
    }
  };
  add('handwritten', Object.fromEntries(Object.entries(CATEGORIES).map(([c, v]) => [c, v.examples])));
  if (SOURCE_WEIGHTS.civil > 0) add('civil', readJson('civil-examples.json').categories);
  if (SOURCE_WEIGHTS.mutox > 0) add('mutox', readJson('mutox-examples.json').categories);

  console.log(`Embedding ${examples.length} examples...`);
  const vectors = await embed(examples.map((e) => e.text));
  examples.forEach((e, i) => { e.x = vectors[i]; });

  console.log('Training...');
  const model = train(examples);

  // Choose the cutoff on the dev sets (never trained on). Chat comments matter most
  // for us, so the cutoff comes from Civil Comments dev; MuTox dev is reported too.
  const civilDev = readJson('civil-dev.json').cases;
  const civilVecs = await embed(civilDev.map((c) => c.text));
  civilDev.forEach((c, i) => { c.x = civilVecs[i]; });
  const cutoff = chooseCutoff(model, civilDev);

  const saved = {
    about: 'Moderation classifier made by train.js. Multinomial logistic regression on all-MiniLM-L6-v2 embeddings.',
    trainedOn: Object.fromEntries(Object.entries(SOURCE_WEIGHTS).filter(([, w]) => w > 0).map(([s, w]) => [s, `weight ${w}`])),
    classes: CLASSES,
    cutoff: Number(cutoff.toFixed(4)),
    bias: model.bias.map((b) => Number(b.toFixed(5))),
    weights: model.weights.map((w) => w.map((v) => Number(v.toFixed(5)))),
  };
  fs.writeFileSync(path.join(DATA, 'model.json'), JSON.stringify(saved) + '\n');
  console.log(`Saved data/model.json (cutoff ${saved.cutoff}). Run the tests to see how it does.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
