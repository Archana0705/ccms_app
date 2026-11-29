// Date helpers. Every time in the case-study data is IST (UTC+05:30).
// Phase 1 found the vendor parsed dd/mm/yyyy as mm/dd/yyyy - here formats are strict.

const IST_OFFSET_MS = 330 * 60 * 1000;

// '2026-11-12 16:07:11' (IST) -> '2026-11-12 16:07:11+05:30' for PostgreSQL timestamptz. '' -> null.
function istToPg(value) {
  const s = (value || '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) throw new Error(`Invalid IST timestamp: "${s}"`);
  return s.replace('T', ' ') + '+05:30';
}

// Strict dd/mm/yyyy -> 'yyyy-mm-dd'. Returns null for empty, throws for invalid.
function ddmmyyyyToIso(value) {
  const s = (value || '').trim();
  if (!s) return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (!m) throw new Error(`Invalid dd/mm/yyyy date: "${s}"`);
  const [, dd, mm, yyyy] = m;
  const d = new Date(Date.UTC(+yyyy, +mm - 1, +dd));
  if (d.getUTCMonth() !== +mm - 1 || d.getUTCDate() !== +dd) throw new Error(`Impossible date: "${s}"`);
  return `${yyyy}-${mm}-${dd}`;
}

// 'yyyy-mm-dd' (already ISO) -> same, validated. '' -> null.
function isoDate(value) {
  const s = (value || '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`Invalid ISO date: "${s}"`);
  return s;
}

// 'YYYY-MM-DDTHH:MM' or 'YYYY-MM-DD HH:MM[:SS]' in IST -> Date
function parseIst(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!m) throw new Error(`Invalid IST time: "${value}"`);
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - IST_OFFSET_MS;
  return new Date(utc);
}

// Date -> 'YYYY-MM-DDTHH:MM' in IST (the middleware's window format)
function formatIstMinute(date) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16);
}

// Date -> 'YYYY-MM-DD HH:MM:SS+05:30'
function formatIstPg(date) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ') + '+05:30';
}

function floorToMinute(date) {
  return new Date(Math.floor(date.getTime() / 60000) * 60000);
}

module.exports = { istToPg, ddmmyyyyToIso, isoDate, parseIst, formatIstMinute, formatIstPg, floorToMinute };
