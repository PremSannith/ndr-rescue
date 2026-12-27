const test = require('node:test');
const assert = require('node:assert');
const { createMock } = require('../mock/tms');
const { TmsClient } = require('../src/tms');
const { Agent } = require('../src/agent');
const { createStore } = require('../src/store');
const { mask } = require('../src/mask');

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
  const { c } = await chat(x, 'AWB1000', ['tomorrow', 'yes']);
  assert.equal(c.state, 'resolved');
  assert.equal(x.writes.length, 1);
  x.server.close();
});
test('nothing is written before confirmation', async () => {
  const x = await setup();
  await chat(x, 'AWB1000', ['kal bhej do']);
  assert.equal(x.writes.length, 0);
  x.server.close();
});
for (const [lang, msgs] of [['en', ['tomorrow', 'yes']], ['hinglish', ['kal bhej do', 'haan']], ['hi', ['कल भेजिए', 'हाँ']], ['ta', ['நாளை அனுப்புங்கள்', 'ஆம்']]]) {
  test(`reschedule in ${lang}`, async () => {
    const x = await setup();
    const { c } = await chat(x, 'AWB1000', msgs);
    assert.equal(c.lang, lang);
    assert.equal(c.outcome, 'reschedule');
    x.server.close();
  });
}
test('address update checks pincode', async () => {
  const x = await setup();
  const { c } = await chat(x, 'AWB1001', ['pincode 5170', '12 Gandhi Road near temple, Chittoor 517001', 'yes']);
  assert.equal(c.outcome, 'update_address');
  x.server.close();
});
test('STOP opts out and no refund is promised', async () => {
  const x = await setup();
  const a = await chat(x, 'AWB1000', ['STOP']);
  assert.equal(a.c.state, 'opted_out');
  assert.equal((await x.agent.start('AWB1000', x.tms)).replies.length, 0);
  const b = await chat(x, 'AWB1002', ['give me a refund']);
  assert.equal(b.c.state, 'human');
  assert.equal(x.writes.length, 0);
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
