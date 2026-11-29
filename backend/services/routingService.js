// Respondent-based department routing.
//
// Phase 1 showed the vendor regex only understood "Government, <Exact Name> Department," and failed on
// 19% of cases: aliases ("Home", "Revenue"), "&", case, typos ("Pbulic"), "Dept.", "Department of X",
// sub-sections ("Public (Services.B)") and field offices (Collector, Tahsildar, Police ...).
//
// Order of checks for each respondent (R-1 first):
//   1. Skip clearly non-State parties (Union of India, private firms) and look at the next respondent.
//   2. Secretariat department named in the text -> exact name, verified alias, or close typo (fuzzy).
//   3. Field-office rule (verified against the CCMS cell's own hand-routing in the historical data).
//   4. Otherwise -> manual review queue with a reason. Nothing is discarded.

const { query } = require('../config/db');

// Field-office rules. Each one agreed 100% with the CCMS cell's manual routing in ccms_cases.csv
// and with the labelled e-filings (see tests/routing.test.js).
const FIELD_RULES = [
  { re: /\b(district collector|collector|tahsildar|revenue divisional officer|district revenue officer|village administrative officer)\b/i, dept: 'Revenue and Disaster Management', label: 'Revenue field office' },
  { re: /\bpolice\b/i, dept: 'Home, Prohibition and Excise', label: 'Police' },
  { re: /\b(municipality|municipal corporation)\b|commissioner,\s*[a-z .]+\bcorporation\b/i, dept: 'Municipal Administration and Water Supply', label: 'Municipality / Corporation' },
  { re: /\b(block development officer|panchayat)\b/i, dept: 'Rural Development and Panchayat Raj', label: 'Panchayat / BDO' },
  { re: /\bdean\b.*medical college|joint director of health services|director of public health/i, dept: 'Health and Family Welfare', label: 'Health field office' },
  { re: /principal,\s*government arts college|director of collegiate education|registrar,\s*[a-z .]*university/i, dept: 'Higher Education', label: 'College / University' },
  { re: /chief educational officer|district educational officer|director of school education/i, dept: 'School Education', label: 'School education office' },
  { re: /member secretary.*planning authority|\btnuhdb\b/i, dept: 'Housing and Urban Development', label: 'Planning authority / TNUHDB' },
  { re: /\btangedco\b/i, dept: 'Energy', label: 'TANGEDCO' },
  { re: /regional transport officer|\btnstc\b/i, dept: 'Transport', label: 'RTO / TNSTC' },
  { re: /joint registrar of co-?operative societies/i, dept: 'Co-operation, Food and Consumer Protection', label: 'Co-operative societies' },
  { re: /\bsub registrar\b|assistant commissioner \(st\)/i, dept: 'Commercial Taxes and Registration', label: 'Registration / Commercial tax' },
  { re: /executive engineer,\s*pwd\b/i, dept: 'Public Works', label: 'PWD' },
  { re: /executive engineer,\s*wrd\b/i, dept: 'Water Resources', label: 'WRD' },
  { re: /\bhr\s*&\s*ce\b|arulmigu/i, dept: 'Tourism, Culture and Religious Endowments', label: 'HR&CE / temple' },
];

// Respondents that are not the State Government; routing moves on to the next respondent.
const NON_STATE = /union of india|ministry of|\bm\/s\.|private respondent|kendriya|central university/i;

function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ') // "Public (Services.B)" -> "Public"
    .replace(/&/g, ' and ')
    .replace(/-/g, '') // "Co-operation" -> "cooperation"
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

function levenshtein(a, b) {
  const prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

// Pull the department name out of "... Secretary to Government, X Department, ..." style text.
function extractSecretariatName(text) {
  // "Department of Micro, Small and Medium Enterprises, Secretariat, Chennai" -> stop at ", Secretariat"/";"
  let m = /to\s+(?:the\s+)?Government,\s*(?:the\s+)?Department\s+of\s+(.+?)(?=,\s*(?:Secretariat|Chennai|Fort)|;|$)/i.exec(text);
  if (m) return m[1].trim();
  m = /to\s+(?:the\s+)?Government,\s*([^;]+?)\s+(?:Department|Dept\.?)(?=[\s,;.]|$)/i.exec(text);
  if (m) return m[1].trim();
  return null;
}

// departments: [{id, name}], aliases: [{alias, department_name}]
function buildRouter(departments, aliases = [], options = {}) {
  const autoRouteFuzzy = options.autoRouteFuzzy !== false;
  const byName = new Map(departments.map((d) => [d.name, d]));
  const exact = new Map(departments.map((d) => [normalizeName(d.name), d]));
  const alias = new Map();
  for (const a of aliases) {
    const d = byName.get(a.department_name);
    if (d) alias.set(normalizeName(a.alias), d);
  }
  const candidates = [...exact.entries(), ...alias.entries()];

  function matchName(raw) {
    const n = normalizeName(raw);
    if (exact.has(n)) return { dept: exact.get(n), method: 'EXACT', confidence: 'HIGH' };
    if (alias.has(n)) return { dept: alias.get(n), method: 'ALIAS', confidence: 'HIGH' };
    // Typos: accept the single closest name within edit distance 2 (names of 5+ letters only).
    if (n.length >= 5) {
      const scored = candidates.map(([k, d]) => ({ d, dist: levenshtein(n, k) })).sort((x, y) => x.dist - y.dist);
      const best = scored[0];
      const runnerUp = scored.find((s) => s.d.id !== best.d.id);
      if (best && best.dist <= 2 && (!runnerUp || runnerUp.dist > best.dist)) {
        return { dept: best.d, method: 'FUZZY', confidence: 'MEDIUM', distance: best.dist };
      }
    }
    return null;
  }

  function route(respondents) {
    const parts = String(respondents || '').split(';').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return { routed: false, method: 'NONE', confidence: 'NONE', reason: 'No respondents' };

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const label = (/^R-\d+/.exec(part) || [`R-${i + 1}`])[0];
      if (NON_STATE.test(part)) continue; // e.g. "R-1 Union of India" -> look at R-2

      const secName = extractSecretariatName(part);
      if (secName) {
        const hit = matchName(secName);
        if (hit && (hit.method !== 'FUZZY' || autoRouteFuzzy)) {
          return {
            routed: true,
            departmentId: hit.dept.id,
            departmentName: hit.dept.name,
            method: hit.method,
            confidence: i === 0 ? hit.confidence : 'MEDIUM',
            matched: `${label}: "${secName}"`,
            reason: i === 0 ? null : 'R-1 is not a State party; routed by the first State respondent',
          };
        }
        return {
          routed: false, method: 'NONE', confidence: 'NONE', matched: `${label}: "${secName}"`,
          reason: hit ? `Possible typo of "${hit.dept.name}" - needs confirmation` : `"${secName}" is not a known department name or alias`,
        };
      }

      const rule = FIELD_RULES.find((r) => r.re.test(part));
      if (rule && byName.has(rule.dept)) {
        const d = byName.get(rule.dept);
        return {
          routed: true, departmentId: d.id, departmentName: d.name, method: 'RULE',
          confidence: i === 0 ? 'HIGH' : 'MEDIUM', matched: `${label}: ${rule.label}`,
          reason: i === 0 ? null : 'R-1 is not a State party; routed by the first State respondent',
        };
      }

      // A respondent we do not recognise: stop here rather than guess from a later respondent.
      return { routed: false, method: 'NONE', confidence: 'NONE', matched: `${label}`, reason: `${label} not recognised: "${part.slice(0, 120)}"` };
    }
    return { routed: false, method: 'NONE', confidence: 'NONE', reason: 'No State Government respondent found' };
  }

  return { route, matchName };
}

// Router built from the database (departments + department_aliases). Cached; call reloadRouter() after changes.
let cached = null;
async function getRouter() {
  if (cached) return cached;
  const deps = await query('SELECT id, name FROM departments ORDER BY id');
  const als = await query('SELECT a.alias, d.name AS department_name FROM department_aliases a JOIN departments d ON d.id = a.department_id');
  const config = require('../config');
  cached = buildRouter(deps.rows, als.rows, { autoRouteFuzzy: config.ingestion.autoRouteFuzzy });
  return cached;
}
function reloadRouter() {
  cached = null;
}

module.exports = { buildRouter, getRouter, reloadRouter, normalizeName, extractSecretariatName, levenshtein, FIELD_RULES };
