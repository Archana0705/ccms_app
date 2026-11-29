// Client for the Python AI routing service (ai-service/, FastAPI). Predictions are ADVISORY:
// nothing here changes a case's department. Internal details of the Python service are never
// passed to the browser - only safe, readable messages.
const config = require('../config');
const { query } = require('../config/db');
const { AppError } = require('../utils/errors');

// messages: optional readable texts per failure, so callers (routing, assistant) can word them.
async function callAi(path, { method = 'GET', body, timeoutMs = config.ai.timeoutMs, messages = {} } = {}) {
  const msg = {
    timeout: 'The AI routing service did not respond in time. Please try again.',
    unavailable: 'The AI routing service is not available right now.',
    failed: 'The AI routing service could not make a prediction.',
    ...messages,
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${config.ai.url}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new AppError(504, msg.timeout);
    throw new AppError(503, msg.unavailable);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (res.status === 422) {
    // FastAPI validation errors: [{loc: ['body','respondents'], msg: '...'}] -> "respondents: ..."
    const detail = Array.isArray(data?.detail)
      ? data.detail.map((d) => `${(d.loc || []).filter((l) => l !== 'body').join('.')}: ${String(d.msg).replace(/^Value error, /, '')}`).join('; ')
      : typeof data?.detail === 'string' ? data.detail : 'Invalid e-filing';
    throw new AppError(422, detail);
  }
  if (res.status === 504) throw new AppError(504, msg.timeout);
  if (res.status === 429) throw new AppError(429, msg.rateLimited || 'The AI service is busy. Please try again in a minute.');
  if (res.status === 503 && msg.upstream503) throw new AppError(503, msg.upstream503);
  if (!res.ok) throw new AppError(502, msg.failed);
  return data;
}

let deptIds = null;
async function departmentIds() {
  if (!deptIds) deptIds = new Map((await query('SELECT id, name FROM departments')).rows.map((d) => [d.name, d.id]));
  return deptIds;
}

// department_id only when the suggestion is confident (no manual review needed)
async function withDepartmentId(p) {
  const ids = await departmentIds();
  const id = p.suggested_department && !p.manual_review ? ids.get(p.suggested_department) || null : null;
  return { ...p, department_id: id };
}

const FIELDS = ['filing_id', 'court', 'case_type', 'petitioner', 'respondents', 'prayer'];

async function predict(input) {
  const body = {};
  for (const f of FIELDS) {
    if (input[f] !== undefined && input[f] !== null && String(input[f]).trim() !== '') body[f] = String(input[f]);
  }
  if (!body.respondents || body.respondents.trim().length < 3) throw new AppError(422, 'respondents is required (at least 3 characters)');
  return withDepartmentId(await callAi('/predict', { method: 'POST', body }));
}

async function health() {
  return callAi('/health');
}

async function evaluation() {
  return callAi('/evaluation');
}

// The 500 saved unlabelled predictions, filtered and paginated here (cached for a minute).
let cache = { at: 0, data: null };
async function predictions({ page = 1, page_size = 25, review_only = false, search } = {}) {
  if (!cache.data || Date.now() - cache.at > 60000) cache = { at: Date.now(), data: await callAi('/predictions') };
  let rows = cache.data.predictions;
  if (review_only) rows = rows.filter((p) => p.manual_review || p.confidence < config.ai.lowConfidence);
  if (search) {
    const s = search.toLowerCase();
    rows = rows.filter((p) => `${p.filing_id} ${p.respondents} ${p.prayer} ${p.suggested_department || ''}`.toLowerCase().includes(s));
  }
  const items = await Promise.all(rows.slice((page - 1) * page_size, page * page_size).map(withDepartmentId));
  return { summary: { ...cache.data.summary, low_confidence_threshold: config.ai.lowConfidence }, page, page_size, total: rows.length, items };
}

module.exports = { predict, health, evaluation, predictions, callAi };
