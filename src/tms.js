const crypto = require('crypto');
const map = require('./tmsMap');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const buckets = new Map(); // apiKey -> timestamps of recent requests
const locks = new Map();

class TmsClient {
  constructor({ baseUrl, apiKey, perMinute = 30, retries = 5, backoffMs = 500 }) {
    Object.assign(this, { baseUrl, apiKey, perMinute, retries, backoffMs });
  }

  // Sliding window limiter, shared by all clients using the same key
  async slot() {
    const hits = buckets.get(this.apiKey) || [];
    buckets.set(this.apiKey, hits);
    for (;;) {
      const now = Date.now();
      while (hits.length && now - hits[0] >= 60000) hits.shift();
      if (hits.length < this.perMinute) { hits.push(now); return; }
      await sleep(60000 - (now - hits[0]) + 10);
    }
  }

  async once(method, path, body, headers = {}) {
    await this.slot();
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { 'content-type': 'application/json', ...map.authHeaders(this.apiKey), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const err = new Error(`TMS ${res.status} on ${method} ${path.split('?')[0]}`);
      err.status = res.status;
      err.retryAfter = Number(res.headers.get('retry-after')) || 0;
      throw err;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  }

  retryable(e) { return !e.status || e.status >= 500 || e.status === 429; }

  wait(attempt, e) {
    return sleep(e.retryAfter ? e.retryAfter * 1000 : this.backoffMs * 2 ** attempt * (1 + Math.random() / 2));
  }

  async get(path) {
    for (let i = 0; ; i++) {
      try { return await this.once('GET', path); }
      catch (e) {
        if (!this.retryable(e) || i >= this.retries) throw e;
        await this.wait(i, e);
      }
    }
  }

  async shipment(awb) { return map.parseShipment(await this.get(map.getShipment(awb))); }

  async ndr(awb) {
    if (!map.getNdr) return null;
    const page = map.parsePage(await this.get(map.getNdr(awb)));
    return page.items[0] || null;
  }

  async checkPincode(pincode) {
    return this.get(map.getPincode(pincode));
  }

  async listNdrs() {
    const out = [];
    let cursor = null;
    do {
      const page = map.parsePage(await this.get(map.listNdrs(cursor)));
      out.push(...page.items);
      cursor = page.next;
    } while (cursor);
    return out;
  }

  // Idempotent write: read first, and re-read after any failure before trying again,
  // because the write may have succeeded even though the response was lost.
  async write(awb, action, params) {
    const lockKey = `${this.apiKey}:${awb}`;
    const run = (locks.get(lockKey) || Promise.resolve()).catch(() => {}).then(async () => {
      const spec = map.actions[action];
      if (spec.applied(await this.shipment(awb), params)) return { alreadyApplied: true };
      const idem = crypto.createHash('sha256').update(JSON.stringify([awb, action, params])).digest('hex');
      for (let i = 0; ; i++) {
        try {
          await this.once('POST', spec.path(encodeURIComponent(awb)), spec.body(params), { [map.idempotencyHeader]: idem });
          return { alreadyApplied: false };
        } catch (e) {
          if (!this.retryable(e)) throw e;
          await this.wait(i, e);
          if (spec.applied(await this.shipment(awb), params)) return { alreadyApplied: false, recovered: true };
          if (i >= this.retries) throw e;
        }
      }
    });
    locks.set(lockKey, run);
    return run;
  }
}

module.exports = { TmsClient };
