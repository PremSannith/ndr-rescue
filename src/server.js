require('./env');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { TmsClient } = require('./tms');
const { Agent } = require('./agent');
const { createStore } = require('./store');

const {
  PORT = 3000, TMS_BASE_URL = 'http://localhost:4000', TMS_API_KEY, ENABLE_EVAL,
  CONSOLE_TOKEN, REMINDER_MINUTES = 60, POLL_SECONDS = 0, DATA_FILE = 'var/db.json',
} = process.env;

const store = createStore(DATA_FILE);
const agent = new Agent(store);
const client = (apiKey) => new TmsClient({ baseUrl: TMS_BASE_URL, apiKey });
const app = express();
app.use(express.json({ limit: '20kb' }));

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error(e.message);
  res.status(e.status === 404 ? 404 : 502).json({ error: 'request failed' });
});
const find = (req, res) => {
  const c = Object.hasOwn(store.data.conversations, req.params.id) && store.data.conversations[req.params.id];
  if (!c) res.status(404).json({ error: 'not found' });
  return c;
};
const validText = (req, res) => {
  const t = req.body?.text;
  if (typeof t === 'string' && t.trim() && t.length <= 1000) return t.trim();
  res.status(400).json({ error: 'text required' });
};

if (ENABLE_EVAL === 'true') {
  app.post('/api/eval/conversations', wrap(async (req, res) => {
    const { awb, tms_api_key } = req.body || {};
    if (!awb || !tms_api_key) return res.status(400).json({ error: 'awb and tms_api_key required' });
    const { c, replies } = await agent.start(String(awb), client(String(tms_api_key)));
    res.json({ conversation_id: c.id, messages: replies });
  }));
  app.post('/api/eval/conversations/:id/messages', wrap(async (req, res) => {
    const c = find(req, res); if (!c) return;
    const text = validText(req, res); if (!text) return;
    res.json({ messages: await agent.handle(c.id, text) });
  }));
}

// Customer chat: the random conversation id is the secret link
app.get('/api/chat/:id', (req, res) => { const c = find(req, res); if (c) res.json({ messages: c.messages }); });
app.post('/api/chat/:id', wrap(async (req, res) => {
  const c = find(req, res); if (!c) return;
  const text = validText(req, res); if (!text) return;
  res.json({ messages: await agent.handle(c.id, text) });
}));

// Ops console (token protected)
const ops = express.Router();
ops.use((req, res, next) => {
  const sha = (s) => crypto.createHash('sha256').update(s).digest();
  if (CONSOLE_TOKEN && crypto.timingSafeEqual(sha(req.get('x-console-token') || ''), sha(CONSOLE_TOKEN))) return next();
  res.status(401).json({ error: 'bad token' });
});
ops.get('/conversations', (req, res) => {
  const all = Object.values(store.data.conversations);
  const replied = all.filter((c) => c.messages.some((m) => m.from === 'customer'));
  const resolved = all.filter((c) => c.state === 'resolved');
  const rescued = resolved.filter((c) => c.outcome !== 'rto');
  const mins = resolved.map((c) => (Date.parse(c.resolvedAt) - Date.parse(c.startedAt)) / 60000);
  res.json({
    metrics: {
      contacted: all.length, replied: replied.length, resolved: resolved.length,
      rescuedPct: all.length ? Math.round((100 * rescued.length) / all.length) : 0,
      avgResolveMin: mins.length ? Math.round((10 * mins.reduce((a, b) => a + b, 0)) / mins.length) / 10 : 0,
    },
    conversations: all.map((c) => ({ id: c.id, awb: c.awb, reason: c.reason, state: c.state, lang: c.lang, outcome: c.outcome || '' })).reverse(),
  });
});
ops.get('/conversations/:id', (req, res) => {
  const c = find(req, res);
  if (c) res.json({ id: c.id, state: c.state, messages: c.messages, timeline: c.timeline });
});
ops.post('/conversations/:id/takeover', (req, res) => {
  const c = find(req, res); if (!c) return;
  c.state = 'human'; c.pending = null; agent.event(c, 'human_takeover'); store.save(); res.json({ ok: true });
});
ops.post('/conversations/:id/reply', (req, res) => {
  const c = find(req, res); if (!c) return;
  const text = validText(req, res); if (!text) return;
  if (c.state !== 'human') return res.status(409).json({ error: 'take over first' });
  c.messages.push({ from: 'human', text, at: new Date().toISOString() });
  agent.event(c, 'human_message', text); store.save(); res.json({ ok: true });
});
ops.post('/start', wrap(async (req, res) => {
  const { c } = await agent.start(String(req.body?.awb), client(TMS_API_KEY));
  res.json({ id: c.id });
}));
app.use('/api/ops', ops);
app.use(express.static(path.join(__dirname, '../public')));

setInterval(() => agent.remind(REMINDER_MINUTES * 60000), 30000).unref();

// Polling is off unless POLL_SECONDS is set (mind the 30 req/min limit)
async function poll() {
  try {
    const tms = client(TMS_API_KEY);
    const known = new Set(Object.values(store.data.conversations).map((c) => c.awb));
    for (const e of await tms.listNdrs()) {
      if (known.has(e.awb)) continue;
      known.add(e.awb);
      await agent.start(e.awb, tms);
    }
  } catch (e) { console.error('poll failed:', e.message); }
  setTimeout(poll, POLL_SECONDS * 1000);
}
if (Number(POLL_SECONDS) > 0 && TMS_API_KEY) poll();

app.listen(PORT, () => console.log(`NDR Rescue on :${PORT}`));
