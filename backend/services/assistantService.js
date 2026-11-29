// Case Assistant: checks the officer may see the case (same rules as the case screens),
// then sends the question + that case's own CCMS record to the Python RAG endpoint.
const config = require('../config');
const caseService = require('./caseService');
const { callAi } = require('./aiService');

const MESSAGES = {
  timeout: 'The case assistant took too long to answer. Please try again.',
  unavailable: 'The case assistant service is not available right now.',
  upstream503: 'The case assistant is not ready (language model or document index unavailable).',
  failed: 'The case assistant could not answer this question.',
  rateLimited: 'The case assistant has reached its free-tier rate limit. Please try again in a minute.',
};

async function ask(user, caseId, question) {
  // getCase/getHistory throw 403/404 when this officer has no access - nothing is sent to Python then.
  const c = await caseService.getCase(user, caseId);
  const { history } = await caseService.getHistory(user, caseId);
  const record = {
    case_no: c.case_no,
    sr_no: c.sr_no,
    status: c.status,
    department: c.department,
    current_aso_id: c.current_aso_id,
    first_hearing_date: c.first_hearing_date,
    ca_due_date: c.ca_due_date,
    received_at: c.received_at,
    received_via: c.received_via,
    routing_note: c.routing_note,
    history: history.slice(-40).map((h) => ({ occurred_at: h.occurred_at, event: h.event, note: h.note ? String(h.note).slice(0, 300) : null })),
  };
  const result = await callAi('/assistant/ask', {
    method: 'POST',
    body: { case_number: c.case_no, question, case_record: record },
    timeoutMs: config.ai.assistantTimeoutMs,
    messages: MESSAGES,
  });
  return { case_id: c.id, ...result };
}

function health() {
  return callAi('/assistant/health', { messages: MESSAGES });
}

module.exports = { ask, health };
