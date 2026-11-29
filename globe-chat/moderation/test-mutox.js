// test-mutox.js: measures the moderator on MuTox speech clips it never learned from.
//
//   npm run test:mutox                         (handwritten examples only)
//   MODERATION_MUTOX=1 npm run test:mutox      (with the MuTox examples, to compare)
//   On Windows PowerShell:  $env:MODERATION_MUTOX=1; npm run test:mutox
//                           $env:MODERATION_MUTOX=$null   (to turn it off again)
//
// Each clip was labeled by people who LISTENED to it. So this tests how well the
// text moderator matches what humans hear as harmful, tone of voice included.
//
// Two numbers matter:
//   caught       of the harmful clips, how many were blocked (higher is better)
//   false alarms of the clips heard as fine, how many were wrongly blocked (lower is better)

const { load, moderate } = require('./index');
const { USE_MUTOX } = require('./examples');
const { cases } = require('./mutox-test.json');

const pct = (a, b) => `${((100 * a) / b).toFixed(1)}%`;

(async () => {
  await load();
  console.log(`Testing ${USE_MUTOX ? 'WITH' : 'WITHOUT'} MuTox examples on ${cases.length} clips...\n`);

  const harmful = { total: 0, caught: 0, byCategory: {} };
  const fine = { total: 0, falseAlarms: 0, harshTotal: 0, harshFalseAlarms: 0 };
  const examplesOfMistakes = { missed: [], falseAlarm: [] };

  for (const c of cases) {
    const blocked = !(await moderate(c.text)).allowed;
    if (c.expect === 'block') {
      harmful.total++;
      const cat = (harmful.byCategory[c.category] ??= { total: 0, caught: 0 });
      cat.total++;
      if (blocked) { harmful.caught++; cat.caught++; } else examplesOfMistakes.missed.push(c.text);
    } else {
      fine.total++;
      if (c.looksHarsh) fine.harshTotal++;
      if (blocked) {
        fine.falseAlarms++;
        if (c.looksHarsh) fine.harshFalseAlarms++;
        examplesOfMistakes.falseAlarm.push(c.text);
      }
    }
  }

  console.log(`Harmful clips caught:  ${harmful.caught}/${harmful.total} (${pct(harmful.caught, harmful.total)})`);
  for (const [cat, r] of Object.entries(harmful.byCategory)) {
    console.log(`  ${cat.padEnd(11)} ${r.caught}/${r.total} (${pct(r.caught, r.total)})`);
  }
  console.log(`False alarms:          ${fine.falseAlarms}/${fine.total} (${pct(fine.falseAlarms, fine.total)})`);
  console.log(`  on harsh-looking text heard as fine: ${fine.harshFalseAlarms}/${fine.harshTotal} (${pct(fine.harshFalseAlarms, fine.harshTotal)})`);

  console.log('\nSome missed harmful clips:');
  examplesOfMistakes.missed.slice(0, 5).forEach((t) => console.log(`  - ${t}`));
  console.log('Some false alarms:');
  examplesOfMistakes.falseAlarm.slice(0, 5).forEach((t) => console.log(`  - ${t}`));
})();
