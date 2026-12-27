// Verified against Dellivery TMS sandbox API (https://d2fx6o52qv8n2b.cloudfront.net).
module.exports = {
  authHeaders: (key) => ({ Authorization: `Bearer ${key}` }),
  idempotencyHeader: 'Idempotency-Key',
  listNdrs: (page) => `/v1/ndr?status=open&page=${encodeURIComponent(page || 1)}&per_page=50`,
  getNdr: (awb) => `/v1/ndr?awb=${encodeURIComponent(awb)}`,
  parsePage: (body) => ({ items: body.data || [], next: body.next_page ?? null }),
  getShipment: (awb) => `/v1/shipments/${encodeURIComponent(awb)}`,
  getPincode: (pincode) => `/v1/pincodes/${encodeURIComponent(pincode)}`,
  parseShipment: (b) => {
    const s = b.data || b;
    const addr = s.address && typeof s.address === 'object' ? s.address : null;
    const timeline = Array.isArray(s.timeline) ? s.timeline : [];
    const failedEvent = [...timeline].reverse().find((e) => e.event === 'DELIVERY_FAILED');
    return {
      awb: s.awb,
      brand: s.brand || '',
      reason: failedEvent?.detail || s.reason_code || s.ndr_reason || '',
      name: s.customer?.name || s.customer_name || '',
      phone: s.customer?.phone || s.customer_phone || '',
      pincode: addr ? (addr.pincode || '') : (s.pincode || ''),
      address: addr ? (addr.line1 || '') : (s.address || ''),
      landmark: addr ? (addr.landmark || '') : (s.landmark || ''),
      city: addr ? (addr.city || '') : (s.city || ''),
      rescheduleDate: s.next_attempt?.date || s.reattempt_date || null,
      rescheduleSlot: s.next_attempt?.slot || null,
      paymentMode: s.payment_mode || 'COD',
      paymentLink: s.payment_link || null,
      optedOut: Boolean(s.opted_out),
      status: s.status || '',
      timeline,
    };
  },
  normaliseReason: (r = '') => {
    const t = String(r).toLowerCase();
    if (/address|pincode/.test(t)) return 'wrong_address';
    if (/not.?order|fake/.test(t)) return 'not_ordered';
    if (/refus|reject/.test(t)) return 'refused';
    if (/cod/.test(t)) return 'cod_not_ready';
    if (/future/.test(t)) return 'future_delivery';
    return 'unreachable';
  },
  actions: {
    reschedule: {
      path: (awb) => `/v1/shipments/${awb}/reattempt`,
      body: (p) => ({
        date: p.date,
        slot: p.slot,
        ...(p.note ? { note: p.note } : {}),
      }),
      applied: (s, p) => s.rescheduleDate === p.date && (!p.slot || s.rescheduleSlot === p.slot),
    },
    update_address: {
      path: (awb) => `/v1/shipments/${awb}/address`,
      body: (p) => ({
        line1: p.line1 || p.address,
        ...(p.landmark ? { landmark: p.landmark } : {}),
        ...(p.city ? { city: p.city } : {}),
        pincode: p.pincode,
      }),
      applied: (s, p) => s.address === (p.line1 || p.address) && s.pincode === p.pincode,
    },
    switch_prepaid: {
      path: (awb) => `/v1/shipments/${awb}/payment-mode`,
      body: () => ({ mode: 'prepaid' }),
      applied: (s) => /^prepaid/i.test(s.paymentMode),
    },
    rto: {
      path: (awb) => `/v1/shipments/${awb}/rto`,
      body: (p = {}) => ({ reason: p.reason || 'customer requested' }),
      applied: (s) => /rto/i.test(s.status),
    },
    opt_out: {
      path: (awb) => `/v1/shipments/${awb}/opt-out`,
      body: () => ({}),
      applied: (s) => Boolean(s.optedOut),
    },
  },
};
