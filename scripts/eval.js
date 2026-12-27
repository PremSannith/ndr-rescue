// Outcome accuracy. Expects JSON [{ "messages": ["..."], "expected": "reschedule" }]; adapt to the pilot pack.
const fs = require('fs');
const { rules } = require('../src/nlu');
const file = process.argv[2];
if (!file) { console.log('usage: npm run eval -- data/conversations.json'); process.exit(1); }
const toOutcome = (r) => r.intent === 'prepaid' ? 'switch_prepaid' : r.intent === 'cancel' ? 'rto' : r.intent === 'stop' ? 'opted_out' : r.pincode ? 'update_address' : r.date ? 'reschedule' : null;
let ok = 0;
const cases = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const c of cases) {
  const got = c.messages.map((m) => toOutcome(rules(m))).filter(Boolean).at(-1) || 'none';
  if (got === c.expected) ok++;
}
console.log(`${ok}/${cases.length} correct (${((100 * ok) / cases.length).toFixed(1)}%)`);
