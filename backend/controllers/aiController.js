const aiService = require('../services/aiService');
const assistantService = require('../services/assistantService');
const { pagination, positiveInt, text } = require('../utils/validate');

async function health(req, res) {
  res.json(await aiService.health());
}

async function predict(req, res) {
  const b = req.body || {};
  res.json(await aiService.predict({
    filing_id: text(b.filing_id, 'filing_id', { max: 40 }),
    court: text(b.court, 'court', { max: 30 }),
    case_type: text(b.case_type, 'case_type', { max: 10 }),
    petitioner: text(b.petitioner, 'petitioner', { max: 200 }),
    respondents: text(b.respondents, 'respondents', { required: true, max: 4000 }),
    prayer: text(b.prayer, 'prayer', { max: 4000 }),
  }));
}

async function evaluation(req, res) {
  res.json(await aiService.evaluation());
}

async function predictions(req, res) {
  const { page, page_size } = pagination(req.query);
  res.json(await aiService.predictions({
    page, page_size,
    review_only: req.query.review_only === 'true',
    search: text(req.query.search, 'search', { max: 100 }),
  }));
}

// POST /api/assistant/ask  { case_id, question }
async function ask(req, res) {
  const b = req.body || {};
  const caseId = positiveInt(b.case_id, 'case_id', { required: true });
  const question = text(b.question, 'question', { required: true, max: 500 });
  res.json(await assistantService.ask(req.user, caseId, question));
}

async function assistantHealth(req, res) {
  res.json(await assistantService.health());
}

module.exports = { health, predict, evaluation, predictions, ask, assistantHealth };
