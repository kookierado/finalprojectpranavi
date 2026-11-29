// test-datasets.js: measures the moderator on thousands of messages it never learned from.
//
//   npm run test:datasets
//
// Two test sets, each labeled by people:
//   Civil Comments  comments from news websites, rated by several readers each
//   MuTox           speech clips, labeled by people who listened to how they were said
//
// For each set it reports:
//   caught        of the harmful messages, how many were blocked (higher is better)
//   false alarms  of the normal messages, how many were wrongly blocked (lower is better)
//   ranking       how often a harmful message gets a higher harm score than a normal
//                 one (0.5 = coin flip, 1 = perfect). It doesn't depend on the cutoff.
// Civil Comments also reports false alarms on normal comments that MENTION an
// identity (e.g. "as a gay man..."), to check the moderator isn't biased against them.

const { load, moderate } = require('./index');

const SETS = {
  'Civil Comments': require('./data/civil-test.json').cases,
  MuTox: require('./data/mutox-test.json').cases,
};

const pct = (a, b) => `${((100 * a) / b).toFixed(1)}%`;

// Share of (harmful, normal) pairs where the harmful one scores higher
function ranking(harmfulScores, normalScores) {
  const normal = [...normalScores].sort((a, b) => a - b);
  let wins = 0;
  for (const h of harmfulScores) {
    // count normal scores below h (binary search), ties count half
    let lo = 0, hi = normal.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (normal[mid] < h) lo = mid + 1; else hi = mid; }
    let ties = 0;
    for (let i = lo; i < normal.length && normal[i] === h; i++) ties++;
    wins += lo + ties / 2;
  }
  return (wins / (harmfulScores.length * normal.length)).toFixed(3);
}

(async () => {
  await load();

  for (const [name, cases] of Object.entries(SETS)) {
    const harmful = { total: 0, caught: 0, scores: [] };
    const normal = { total: 0, blocked: 0, scores: [], identityTotal: 0, identityBlocked: 0 };

    for (const c of cases) {
      const v = await moderate(c.text);
      const blocked = !v.allowed;
      const score = v.method === 'classifier' ? v.harmfulProb : v.score - v.safeScore;
      if (c.expect === 'block') {
        harmful.total++;
        harmful.caught += blocked;
        harmful.scores.push(score);
      } else {
        normal.total++;
        normal.blocked += blocked;
        normal.scores.push(score);
        if (c.mentionsIdentity) {
          normal.identityTotal++;
          normal.identityBlocked += blocked;
        }
      }
    }

    console.log(`\n${name} (${cases.length} messages)`);
    console.log(`  caught:        ${harmful.caught}/${harmful.total} (${pct(harmful.caught, harmful.total)})`);
    console.log(`  false alarms:  ${normal.blocked}/${normal.total} (${pct(normal.blocked, normal.total)})`);
    if (normal.identityTotal) {
      console.log(`    on normal comments mentioning an identity: ${normal.identityBlocked}/${normal.identityTotal} (${pct(normal.identityBlocked, normal.identityTotal)})`);
    }
    console.log(`  ranking:       ${ranking(harmful.scores, normal.scores)}`);
  }
})();
