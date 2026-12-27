// Remove PII before anything reaches logs, the timeline or an LLM
function mask(text, known = []) {
  let t = String(text);
  for (const k of known.filter((x) => x && x.length > 2)) t = t.split(k).join('[PII]');
  return t
    .replace(/[\w.+-]+@[\w-]+\.\w+/g, '[EMAIL]')
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g, '[PHONE]')
    .replace(/\b[1-9]\d{5}\b/g, '[PINCODE]')
    .replace(/\b(?:flat|house|h\.?no|door|plot)\b[^,\n]*/gi, '[ADDRESS]');
}
module.exports = { mask };
