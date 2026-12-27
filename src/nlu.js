const { mask } = require('./mask');

function detectLang(t, prev = 'en') {
  if (/[\u0B80-\u0BFF]/.test(t)) return 'ta';
  if (/[\u0900-\u097F]/.test(t)) return 'hi';
  if (/\b(naalai|naalaiku|venam|vendam|illa|irukku|anuppunga|pannunga|seri|aama)\b/i.test(t)) return 'ta';
  if (/\b(hai|nahi|nahin|kal|parso|karo|kar do|bhejo|mujhe|chahiye|haan|ji|mera|bhej)\b/i.test(t)) return 'hinglish';
  if (/^[\d\s.,!?-]*$|^\s*(ok|okay|yes|no)\s*[.!]*$/i.test(t)) return prev;
  return 'en';
}

const RULES = [
  ['stop', /^\s*(stop|unsubscribe|band karo|बंद करो|நிறுத்து)\s*[.!]*\s*$|don'?t (message|text|contact) me/i],
  ['abuse', /\b(fuck\w*|idiot|bastard|bloody|stupid|scam|chutiya|bakwas|pagal|harami)\b|बेवकूफ|முட்டாள்/i],
  ['human', /\b(human|agent|customer care|real person|insaan)\b|इंसान/i],
  ['refund', /refund|discount|cashback|offer|पैसे वापस|தள்ளுபடி/i],
  ['prepaid', /prepaid|pay (now|online)|online pay|upi|gpay|phonepe|ऑनलाइन|ஆன்லைன்/i],
  ['cancel', /cancel|don'?t (want|send|deliver)|not interested|nahi chahiye|mat bhej|return it|did ?n'?t order|not ordered|order nahi|नहीं चाहिए|ऑर्डर नहीं|வேண்டாம்|\b(venam|vendam)\b/i],
  ['no', /^\s*(no|nope|nahi|nahin|illa|wrong|galat|नहीं|இல்லை)\b/i],
  ['yes', /^\s*(yes|yeah|yep|y|ok|okay|sure|correct|confirm|haan|ha|ji|sahi|seri|aama|हाँ|हां|சரி|ஆம்)(?![a-z])/i],
];

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const istDate = (now) => new Date(now.getTime() + 5.5 * 3600e3);

// Returns YYYY-MM-DD in IST, only today to 3 days ahead, never Sunday
function parseDate(t, now = new Date()) {
  const today = istDate(now);
  const plus = (n) => new Date(today.getTime() + n * 86400e3);
  const iso = (n) => plus(n).toISOString().slice(0, 10);
  const ok = (n) => n >= 0 && n <= 3 && plus(n).getUTCDay() !== 0;
  const s = t.toLowerCase();
  if (/day after|parso|परसों|நாளை மறுநாள்/.test(s)) return ok(2) ? iso(2) : null;
  if (/tomorrow|\bkal\b|कल|\bnaalai(ku)?\b|நாளை/.test(s)) return ok(1) ? iso(1) : null;
  if (/\b(today|aaj)\b|आज|இன்று/.test(s)) return ok(0) ? iso(0) : null;
  const day = DAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(s));
  if (day >= 0) {
    const n = (day - today.getUTCDay() + 7) % 7;
    return ok(n) ? iso(n) : null;
  }
  const isoMatch = s.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    for (let n = 0; n <= 3; n++) if (ok(n) && iso(n) === isoMatch[1]) return iso(n);
    return null;
  }
  const m = s.match(/\b(\d{1,2})(?:st|nd|rd|th|\s*(?:tarikh|तारीख))\b/);
  if (m) for (let n = 0; n <= 3; n++) if (ok(n) && Number(iso(n).slice(8)) === Number(m[1])) return iso(n);
  return null;
}

function parseSlot(t) {
  const s = t.toLowerCase();
  if (/\b(morning|subah|mrng)\b|\b\d{1,2}(?::\d{2})?\s*am\b|सुबह|सवेरे|காலை/.test(s)) return 'morning';
  if (/\b(afternoon|dopahar|noon)\b|\b\d{1,2}(?::\d{2})?\s*pm\b|दोपहर|மதியம்/.test(s)) return 'afternoon';
  if (/\b(evening|shaam|sham|night)\b|शाम|மாலை/.test(s)) return 'evening';
  return null;
}

function rules(text, now) {
  const intent = (RULES.find(([, re]) => re.test(text)) || ['other'])[0];
  const pin = text.match(/(?<!\d)\d{6}(?!\d)/);
  const bad = !pin && /pin\s*(code)?\D{0,8}\d+/i.test(text);
  return { intent, date: parseDate(text, now), slot: parseSlot(text), pincode: pin ? pin[0] : null, badPincode: bad };
}

// LLM is only a fallback classifier. It sees masked text and can never write or reply.
async function llmIntent(text, known) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const prompt = `Classify a delivery customer's message (English, Hindi, Hinglish or Tamil). Reply with exactly one word from: stop, abuse, human, refund, prepaid, cancel, no, yes, reschedule, other.\nMessage: ${JSON.stringify(mask(text, known))}`;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      signal: AbortSignal.timeout(8000),
    });
    const word = (await res.json()).candidates[0].content.parts[0].text.trim().toLowerCase();
    return ['stop', 'abuse', 'human', 'refund', 'prepaid', 'cancel', 'no', 'yes'].includes(word) ? word : null;
  } catch { return null; }
}

async function understand(text, { known = [], now } = {}) {
  const r = rules(text, now);
  if (r.intent === 'other' && !r.date && !r.slot && !r.pincode && process.env.GEMINI_MODEL) {
    r.intent = (await llmIntent(text, known)) || 'other';
  }
  return r;
}
module.exports = { understand, detectLang, parseDate, parseSlot, rules };
