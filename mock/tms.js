// Local fake TMS matching the real Dellivery TMS API and src/tmsMap.js.
// FAIL=0.2 gives random 500s, LOSE=0.2 drops write responses.
const express = require('express');
function createMock({ fail = 0, lose = 0 } = {}) {
  const reasons = [
    'CUSTOMER_NOT_REACHABLE',
    'ADDRESS_ISSUE',
    'FUTURE_DELIVERY_REQUESTED',
    'CUSTOMER_REFUSED',
    'COD_NOT_READY',
  ];
  const ndrs = new Map();
  const db = new Map();
  for (let i = 0; i < 12; i++) {
    const awb = `AWB${1000 + i}`;
    const reason = reasons[i % reasons.length];
    const now = new Date().toISOString();
    const address = { line1: 'Old address', city: 'Chittoor', pincode: '517001' };
    ndrs.set(awb, {
      ndr_id: `NDRMOCK${String(i + 1).padStart(5, '0')}`,
      awb,
      brand: 'TestBrand',
      reason_code: reason,
      courier_remark: 'Mock failed delivery',
      attempt_no: 1,
      attempted_at: now,
      payment_mode: 'COD',
      cod_amount: 499,
      customer: { name: 'Test Customer', phone: `98765432${10 + i}`, preferred_language: null },
      address: { ...address },
      items: [{ sku: 'SKU001', name: 'Item', qty: 1 }],
      status: 'open',
    });
    db.set(awb, {
      awb,
      brand: 'TestBrand',
      status: 'NDR',
      payment_mode: 'COD',
      cod_amount: 499,
      address: { ...address },
      next_attempt: null,
      opted_out: false,
      timeline: [{ at: now, event: 'DELIVERY_FAILED', detail: reason }],
    });
  }
  const writes = [];
  const seenKeys = new Map();
  const writeReply = (s) => ({
    awb: s.awb,
    status: s.status,
    next_attempt: s.next_attempt,
    address: s.address,
    payment_mode: s.payment_mode,
    payment_link: s.payment_link || null,
    opted_out: s.opted_out,
  });

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const auth = req.get('authorization') || '';
    if (!auth.startsWith('Bearer ') || auth.length <= 7) {
      return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bearer token required' } });
    }
    return next();
  });
  app.use((req, res, next) => (Math.random() < fail ? res.status(500).end() : next()));

  app.get('/v1/ndr', (req, res) => {
    const all = [...ndrs.values()].filter((n) => {
      if (req.query.awb && n.awb !== req.query.awb) return false;
      if (req.query.status && n.status !== req.query.status) return false;
      return true;
    });
    const page = Math.max(1, Number(req.query.page || 1));
    const perPage = Math.max(1, Math.min(50, Number(req.query.per_page || 50)));
    const start = (page - 1) * perPage;
    const data = all.slice(start, start + perPage);
    res.json({
      data,
      page,
      per_page: perPage,
      total: all.length,
      next_page: start + perPage < all.length ? page + 1 : null,
    });
  });

  app.get('/v1/shipments/:awb', (req, res) => (
    db.has(req.params.awb) ? res.json(db.get(req.params.awb)) : res.status(404).end()
  ));

  app.get('/v1/pincodes/:pincode', (req, res) => {
    const pincode = req.params.pincode;
    const valid = /^[1-9]\d{5}$/.test(pincode);
    const serviceable = valid && pincode !== '999999';
    res.json({ pincode, valid, serviceable });
  });

  app.post('/v1/shipments/:awb/:action', (req, res) => {
    const s = db.get(req.params.awb);
    if (!s) return res.status(404).end();
    const { action } = req.params;
    const b = req.body || {};
    const idem = req.get('idempotency-key');
    if (idem && seenKeys.has(idem)) return res.json(seenKeys.get(idem));
    if (s.opted_out && action !== 'opt-out') {
      return res.status(409).json({ error: { code: 'OPTED_OUT', message: 'Customer opted out of messages' } });
    }
    const at = new Date().toISOString();
    if (action === 'reattempt') {
      if (!['morning', 'afternoon', 'evening'].includes(b.slot)) {
        return res.status(422).json({ error: { code: 'BAD_SLOT', message: 'slot must be morning, afternoon or evening' } });
      }
      if (!b.date) {
        return res.status(422).json({ error: { code: 'BAD_DATE', message: 'date is required' } });
      }
      s.next_attempt = { date: b.date, slot: b.slot };
      s.status = 'REATTEMPT_SCHEDULED';
      s.timeline.push({ at, event: 'REATTEMPT_SCHEDULED', detail: `${b.date} ${b.slot}${b.note ? `: ${b.note}` : ''}` });
    } else if (action === 'address') {
      if (!b.line1) {
        return res.status(422).json({ error: { code: 'BAD_ADDRESS', message: 'line1 is required' } });
      }
      if (!/^[1-9]\d{5}$/.test(b.pincode || '')) {
        return res.status(422).json({ error: { code: 'NOT_SERVICEABLE', message: 'We do not deliver to this pincode' } });
      }
      s.address = {
        line1: b.line1,
        landmark: b.landmark ?? null,
        city: b.city ?? s.address.city,
        pincode: b.pincode,
      };
      s.timeline.push({ at, event: 'ADDRESS_UPDATED', detail: `${b.line1}, ${b.pincode}` });
    } else if (action === 'payment-mode') {
      if (b.mode !== 'prepaid') {
        return res.status(422).json({ error: { code: 'BAD_MODE', message: 'mode must be prepaid' } });
      }
      s.payment_mode = 'PREPAID_PENDING';
      s.payment_link = `https://pay.dellivery.example/${s.awb}`;
      s.timeline.push({ at, event: 'PAYMENT_LINK_SENT', detail: s.payment_link });
    } else if (action === 'rto') {
      s.status = 'RTO_CONFIRMED';
      s.timeline.push({ at, event: 'RTO_CONFIRMED', detail: b.reason || '' });
    } else if (action === 'opt-out') {
      s.opted_out = true;
      s.timeline.push({ at, event: 'CUSTOMER_OPTED_OUT', detail: '' });
    } else {
      return res.status(404).end();
    }
    const payload = writeReply(s);
    if (idem) seenKeys.set(idem, payload);
    writes.push({ awb: s.awb, action });
    if (Math.random() < lose) return req.socket.destroy();
    return res.json(payload);
  });

  return { app, db, ndrs, writes };
}
module.exports = { createMock };
if (require.main === module) {
  createMock({ fail: Number(process.env.FAIL || 0), lose: Number(process.env.LOSE || 0) })
    .app.listen(4000, () => console.log('Mock TMS on :4000'));
}
