const test = require('node:test');
const assert = require('node:assert');
const { createMock } = require('../mock/tms');
const { TmsClient } = require('../src/tms');
const { Agent } = require('../src/agent');
const { createStore } = require('../src/store');
const { mask } = require('../src/mask');
const { parseDate, parseSlot } = require('../src/nlu');

async function setup(opts) {
  const mock = createMock(opts);
  const server = mock.app.listen(0);
  const tms = new TmsClient({ baseUrl: `http://localhost:${server.address().port}`, apiKey: String(Math.random()), perMinute: 1000, backoffMs: 1 });
  return { ...mock, server, tms, agent: new Agent(createStore()) };
}
const chat = async (x, awb, msgs) => {
  const { c } = await x.agent.start(awb, x.tms);
  let out = [];
  for (const m of msgs) out = await x.agent.handle(c.id, m);
  return { c, out };
};

test('lost write response never double writes', async () => {
  const x = await setup({ lose: 1 });
  const { c } = await chat(x, 'AWB1000', ['tomorrow morning', 'yes']);
  assert.equal(c.state, 'resolved');
  assert.equal(x.writes.length, 1);
  x.server.close();
});
test('nothing is written before confirmation', async () => {
  const x = await setup();
  await chat(x, 'AWB1000', ['kal subah bhej do']);
  assert.equal(x.writes.length, 0);
  x.server.close();
});
for (const [lang, slotWord, msgs] of [
  ['en', 'morning', ['tomorrow morning', 'yes']],
  ['hinglish', 'afternoon', ['kal dopahar bhej do', 'haan']],
  ['hi', 'evening', ['कल शाम भेजिए', 'हाँ']],
  ['ta', 'morning', ['நாளை காலை அனுப்புங்கள்', 'ஆம்']],
]) {
  test(`reschedule in ${lang} includes slot in confirmation`, async () => {
    const x = await setup();
    const { c } = await x.agent.start('AWB1000', x.tms);
    const r1 = await x.agent.handle(c.id, msgs[0]);
    assert.ok(r1[0].text.includes(slotWord), `expected confirmation to include ${slotWord}: ${r1[0].text}`);
    await x.agent.handle(c.id, msgs[1]);
    assert.equal(c.lang, lang);
    assert.equal(c.outcome, 'reschedule');
    assert.equal(x.db.get('AWB1000').next_attempt.slot, slotWord);
    x.server.close();
  });
}
test('reschedule asks for slot when omitted and rejects Sunday or >3 days', () => {
  // 2026-12-27 12:00 IST is Sunday
  const sun = new Date('2026-12-27T06:30:00Z');
  assert.equal(parseDate('today', sun), null);
  assert.equal(parseDate('sunday', sun), null);
  assert.equal(parseDate('tomorrow', sun), '2026-12-28');
  assert.equal(parseDate('day after', sun), '2026-12-29');
  assert.equal(parseDate('wednesday', sun), '2026-12-30');
  assert.equal(parseDate('thursday', sun), null);
  // 2026-12-25 12:00 IST is Friday -> day after is Sunday (rejected)
  const fri = new Date('2026-12-25T06:30:00Z');
  assert.equal(parseDate('day after', fri), null);
  assert.equal(parseSlot('evening please'), 'evening');
  assert.equal(parseSlot('I am busy'), null);
  assert.equal(parseSlot('pm'), null);
  assert.equal(parseSlot('10 am'), 'morning');
  assert.equal(parseSlot('2:30pm'), 'afternoon');
});
test('agent asks for slot when date given without slot', async () => {
  const x = await setup();
  const { c } = await x.agent.start('AWB1000', x.tms);
  const ask = await x.agent.handle(c.id, 'tomorrow');
  assert.match(ask[0].text, /morning, afternoon, or evening/);
  assert.equal(x.writes.length, 0);
  const confirm = await x.agent.handle(c.id, 'evening');
  assert.match(confirm[0].text, /evening/);
  await x.agent.handle(c.id, 'yes');
  assert.equal(c.state, 'resolved');
  assert.equal(x.db.get('AWB1000').next_attempt.slot, 'evening');
  x.server.close();
});
test('address update checks pincode format and serviceability', async () => {
  const x = await setup();
  const { c } = await x.agent.start('AWB1001', x.tms);
  await x.agent.handle(c.id, 'pincode 5170');
  const unserv = await x.agent.handle(c.id, '12 Gandhi Road, Somewhere 999999');
  assert.match(unserv[0].text, /do not deliver to pincode 999999/i);
  assert.equal(x.writes.length, 0);
  await x.agent.handle(c.id, '12 Gandhi Road near temple, Chittoor 517001');
  await x.agent.handle(c.id, 'yes');
  assert.equal(c.outcome, 'update_address');
  assert.equal(x.db.get('AWB1001').address.pincode, '517001');
  x.server.close();
});
test('STOP opts out on TMS and no refund is promised', async () => {
  const x = await setup();
  const a = await chat(x, 'AWB1000', ['STOP']);
  assert.equal(a.c.state, 'opted_out');
  assert.equal(x.db.get('AWB1000').opted_out, true);
  assert.equal(x.writes.length, 1);
  assert.equal(x.writes[0].action, 'opt-out');
  assert.equal((await x.agent.start('AWB1000', x.tms)).replies.length, 0);
  const b = await chat(x, 'AWB1002', ['give me a refund']);
  assert.equal(b.c.state, 'human');
  assert.equal(x.writes.length, 1);
  x.server.close();
});
test('COD_NOT_READY offers prepaid or later day and FUTURE_DELIVERY_REQUESTED asks for day', async () => {
  const x = await setup();
  const codStart = await x.agent.start('AWB1004', x.tms);
  assert.equal(codStart.c.reason, 'cod_not_ready');
  assert.match(codStart.replies[0].text, /prepaid/i);
  await x.agent.handle(codStart.c.id, 'pay online');
  await x.agent.handle(codStart.c.id, 'yes');
  assert.equal(codStart.c.outcome, 'switch_prepaid');

  const futStart = await x.agent.start('AWB1002', x.tms);
  assert.equal(futStart.c.reason, 'future_delivery');
  assert.match(futStart.replies[0].text, /later delivery/i);
  await x.agent.handle(futStart.c.id, 'tomorrow evening');
  await x.agent.handle(futStart.c.id, 'yes');
  assert.equal(futStart.c.outcome, 'reschedule');
  x.server.close();
});
test('after one reminder with no reply, hand off to human', async () => {
  const x = await setup();
  const { c } = await x.agent.start('AWB1000', x.tms);
  c.messages.at(-1).at = new Date(Date.now() - 120000).toISOString();
  x.agent.remind(60000);
  assert.equal(c.reminded, true);
  assert.equal(c.state, 'open');

  c.messages.at(-1).at = new Date(Date.now() - 120000).toISOString();
  x.agent.remind(60000);
  assert.equal(c.state, 'human');
  assert.equal(c.timeline.at(-2).type, 'human_handoff');
  x.server.close();
});
test('random 500s and pagination', async () => {
  const x = await setup({ fail: 0.2 });
  x.tms.retries = 10;
  assert.equal((await x.tms.listNdrs()).length, 12);
  x.server.close();
});
test('PII is masked', () => {
  assert.ok(!/9876543210|517001/.test(mask('call 9876543210, pin 517001')));
});
