const crypto = require('crypto');
const map = require('./tmsMap');
const { understand, detectLang } = require('./nlu');
const { say } = require('./templates');
const { mask } = require('./mask');

const phoneHash = (p) => crypto.createHash('sha256').update(String(p)).digest('hex');
const FINAL = ['resolved', 'closed', 'opted_out'];

class Agent {
  constructor(store) { this.store = store; this.clients = new Map(); this.queues = new Map(); }

  event(c, type, detail = '') {
    c.timeline.push({ at: new Date().toISOString(), type, detail: mask(detail, [c.name, c.phone, c.address]) });
  }

  send(c, key, vars = {}) {
    const text = say(c.lang, key, { awb: c.awb, ...vars });
    c.messages.push({ from: 'agent', text, at: new Date().toISOString() });
    this.event(c, 'agent_message', key);
    return { text };
  }

  async start(awb, tms) {
    const s = await tms.shipment(awb);
    let { name, phone, reason } = s;
    if ((!phone || !name) && typeof tms.ndr === 'function') {
      const n = await tms.ndr(awb);
      if (n) {
        name = name || n.customer?.name || n.customer_name || '';
        phone = phone || n.customer?.phone || n.customer_phone || '';
        reason = reason || n.reason_code || n.ndr_reason || '';
      }
    }
    const c = {
      id: crypto.randomUUID(), awb, name, phone, address: s.address,
      reason: map.normaliseReason(reason), lang: 'en', state: 'open', slots: {}, pending: null,
      messages: [], timeline: [], startedAt: new Date().toISOString(),
    };
    this.clients.set(c.id, tms); // API keys stay in memory only
    this.store.data.conversations[c.id] = c;
    this.event(c, 'ndr_received', c.reason);
    const optedOut = s.optedOut || (c.phone && this.store.data.optOut[phoneHash(c.phone)]);
    const replies = optedOut
      ? (c.state = 'opted_out', [])
      : [this.send(c, `start_${c.reason}`)];
    this.store.save();
    return { c, replies };
  }

  // One message at a time per conversation
  handle(id, text) {
    const run = (this.queues.get(id) || Promise.resolve()).catch(() => {}).then(() => this.process(id, text));
    this.queues.set(id, run);
    return run;
  }

  async process(id, text) {
    const c = this.store.data.conversations[id];
    c.messages.push({ from: 'customer', text, at: new Date().toISOString() });
    this.event(c, 'customer_message', text);
    c.lang = detectLang(text, c.lang);
    const u = await understand(text, { known: [c.name, c.phone, c.address] });
    const out = [];
    const reply = (k, v) => out.push(this.send(c, k, v));
    const done = () => { this.store.save(); return out; };

    if (u.intent === 'stop') {
      if (c.phone) this.store.data.optOut[phoneHash(c.phone)] = true;
      c.state = 'opted_out'; c.pending = null;
      const tms = this.clients.get(c.id);
      if (tms) {
        try {
          await tms.write(c.awb, 'opt_out', {});
          this.event(c, 'tms_write', 'opt_out ok');
        } catch (e) {
          this.event(c, 'tms_write_failed', `opt_out: ${e.message}`);
        }
      }
      reply('stopped'); return done();
    }
    if (c.state === 'opted_out' || c.state === 'human') return done();
    if (u.intent === 'abuse') { c.state = 'closed'; c.pending = null; reply('closed'); return done(); }
    if (FINAL.includes(c.state)) { reply('handoff'); c.state = 'human'; return done(); }
    if (u.intent === 'human') { c.state = 'human'; reply('handoff'); return done(); }
    if (u.intent === 'refund') { c.state = 'human'; reply('no_promise'); return done(); }

    if (c.pending) {
      const corrected = u.date || u.slot || u.pincode || u.badPincode;
      if (u.intent === 'yes' && !corrected) { await this.commit(c, reply); return done(); }
      if (u.intent === 'no' && !corrected) {
        const a = c.pending.action; c.pending = null; c.slots = {};
        reply(a === 'update_address' ? 'ask_address' : 'ask_date'); return done();
      }
    }

    const propose = (action, params) => {
      c.pending = { action, params };
      reply(`confirm_${action}`, params);
    };
    if (u.date) c.slots.date = u.date;
    if (u.slot) c.slots.slot = u.slot;

    if (u.intent === 'prepaid') propose('switch_prepaid', {});
    else if (u.intent === 'cancel') propose('rto', {});
    else if (u.badPincode) { c.pending = null; reply('bad_pincode'); }
    else if (u.pincode) {
      if (!/^[1-9]\d{5}$/.test(u.pincode)) { c.pending = null; reply('bad_pincode'); }
      else {
        const tms = this.clients.get(c.id);
        const pinInfo = tms && typeof tms.checkPincode === 'function' ? await tms.checkPincode(u.pincode) : { valid: true, serviceable: true };
        if (!pinInfo.valid || !pinInfo.serviceable) {
          c.pending = null; c.slots.partial = ''; reply('unserviceable_pincode', { pincode: u.pincode });
        } else {
          const prev = c.slots.partial || '';
          const address = `${prev} ${text}`.trim();
          if (address.replace(/\d{6}/, '').trim().length < 10) reply('ask_address');
          else { c.slots.partial = ''; propose('update_address', { address, pincode: u.pincode }); }
        }
      }
    } else if (u.date || (u.slot && c.slots.date)) {
      if (c.slots.date && c.slots.slot) {
        const { date, slot } = c.slots;
        c.slots.date = null; c.slots.slot = null;
        propose('reschedule', { date, slot });
      } else {
        c.pending = null;
        reply('ask_slot', { date: c.slots.date });
      }
    } else if (c.reason === 'wrong_address') {
      if (text.length >= 10) c.slots.partial = text;
      reply('ask_address');
    } else reply('ask_date');
    return done();
  }

  async commit(c, reply) {
    const { action, params } = c.pending;
    c.pending = null;
    try {
      const tms = this.clients.get(c.id);
      if (!tms) throw new Error('No TMS client (server restarted)');
      const r = await tms.write(c.awb, action, params);
      this.event(c, 'tms_write', `${action} ${r.recovered ? '(verified after lost response)' : r.alreadyApplied ? '(already applied)' : 'ok'}`);
      c.state = 'resolved';
      c.outcome = action;
      c.resolvedAt = new Date().toISOString();
      reply(`done_${action}`, params);
    } catch (e) {
      this.event(c, 'tms_write_failed', `${action}: ${e.message}`);
      c.state = 'human';
      reply('failed');
    }
  }

  // One reminder only, then hand off to a human if still no reply
  remind(afterMs) {
    for (const c of Object.values(this.store.data.conversations)) {
      const last = c.messages.at(-1);
      if (c.state !== 'open' || last?.from !== 'agent') continue;
      if (Date.now() - Date.parse(last.at) <= afterMs) continue;
      if (!c.reminded) {
        c.reminded = true;
        this.send(c, 'reminder');
      } else {
        c.state = 'human';
        c.pending = null;
        this.event(c, 'human_handoff', 'no_reply');
        this.send(c, 'handoff');
      }
      this.store.save();
    }
  }
}
module.exports = { Agent };
