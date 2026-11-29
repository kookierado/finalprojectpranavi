// test.js: runs every test case through the moderator and reports how it did.
//
//   npm run test:moderation
//
// Read the results like this:
//   MISSED       harmful messages that got through (too lenient)
//   FALSE ALARM  allowed messages that were blocked (too strict)
// Each line shows the chance the classifier gives that the message is harmful, and
// its most likely kind of harm. A lower cutoff catches more harm but causes more
// false alarms. In a news chat, false alarms silence real discussion, so it's worth
// thinking about which mistake you'd rather make.
//
// Note: the classifier's training settings (like how much handwritten examples count)
// were chosen partly by looking at these 22 cases, so they are not a fully unseen
// test any more. `npm run test:datasets` uses thousands of messages it never saw.

const { load, moderate } = require('./index');
const { TEST_CASES } = require('./test-cases');

(async () => {
  await load();

  let correct = 0;
  let missed = 0;
  let falseAlarms = 0;

  for (const tc of TEST_CASES) {
    const r = await moderate(tc.text);
    const got = r.allowed ? 'allow' : 'block';
    const ok = got === tc.expect;
    if (ok) correct++;
    else if (tc.expect === 'block') missed++;
    else falseAlarms++;

    const mark = ok ? 'ok         ' : tc.expect === 'block' ? 'MISSED     ' : 'FALSE ALARM';
    const numbers = r.method === 'classifier'
      ? `harmful ${r.harmfulProb.toFixed(2)}`
      : `${r.score.toFixed(2)}  safe ${r.safeScore.toFixed(2)}`;
    console.log(`${mark}  ${got.padEnd(5)}  ${r.topHarmful.padEnd(10)} ${numbers}  "${tc.text}"`);
    if (!ok) console.log(`             closest example: "${r.nearest.text}" (${r.nearest.category}, ${r.nearest.similarity})`);
  }

  const total = TEST_CASES.length;
  console.log(`\n${correct}/${total} correct (${Math.round((100 * correct) / total)}%)  ·  ${missed} missed  ·  ${falseAlarms} false alarms`);
})();
