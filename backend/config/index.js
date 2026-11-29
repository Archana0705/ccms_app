// Central configuration. All values come from environment variables (backend/.env).
const path = require('path');
const crypto = require('crypto');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const env = process.env;
const ROOT = path.join(__dirname, '..', '..');

function int(name, fallback) {
  const v = parseInt(env[name], 10);
  return Number.isFinite(v) ? v : fallback;
}

let authSecret = env.AUTH_SECRET;
if (!authSecret) {
  // Development fallback: tokens stop working after a restart. Set AUTH_SECRET in .env.
  authSecret = crypto.randomBytes(32).toString('hex');
  if (env.NODE_ENV !== 'test') console.warn('[config] AUTH_SECRET not set - using a random secret for this process');
}

module.exports = {
  env: env.NODE_ENV || 'development',
  port: int('PORT', 4000),

  db: {
    url: env.DATABASE_URL || null, // Railway / hosted Postgres; overrides the PG* values below
    ssl: env.DATABASE_SSL === 'true',
    host: env.PGHOST || 'localhost',
    port: int('PGPORT', 5432),
    user: env.PGUSER,
    password: env.PGPASSWORD,
    database: env.PGDATABASE || 'ccms_db',
    schema: env.PGSCHEMA || 'public',
  },

  auth: {
    secret: authSecret,
    tokenHours: int('TOKEN_HOURS', 12),
    // CCMS logs in with a WhatsApp OTP. This MVP simulates it with one demo code.
    demoOtp: env.DEMO_OTP || '123456',
  },

  paths: {
    root: ROOT,
    pack: path.join(ROOT, 'ccms-case-study'),
    data: path.join(ROOT, 'ccms-case-study', 'data'),
    hcCsv: path.join(ROOT, 'ccms-case-study', 'data', 'hc_middleware_cases.csv'),
  },

  ingestion: {
    source: env.HC_SOURCE || 'mock', // 'mock' = HTTP mock middleware, 'csv' = read the snapshot directly
    mockUrl: env.HC_MOCK_URL || 'http://localhost:8025',
    timeoutMs: int('HC_TIMEOUT_MS', 30000),
    maxAttempts: int('FETCH_MAX_ATTEMPTS', 3),
    retryDelayMs: int('FETCH_RETRY_DELAY_MS', 5000),
    lookbackHours: int('FETCH_LOOKBACK_HOURS', 24),
    initialSince: env.FETCH_INITIAL_SINCE || '2026-01-01T00:00',
    cronEnabled: env.CRON_ENABLED !== 'false',
    fetchCron: env.FETCH_CRON || '0 */2 * * *', // every 2 hours, IST
    reconcileCron: env.RECONCILE_CRON || '30 2 * * *', // nightly full reconciliation, IST
    autoRouteFuzzy: env.ROUTING_AUTO_FUZZY !== 'false',
  },

  // Python AI routing service (ai-service/). Advisory only.
  ai: {
    url: (env.AI_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/$/, ''),
    timeoutMs: int('AI_SERVICE_TIMEOUT_MS', 10000),
    lowConfidence: Number(env.AI_LOW_CONFIDENCE || 0.8),
    assistantTimeoutMs: int('ASSISTANT_TIMEOUT_MS', 200000), // CPU LLM inference can take a minute or more
  },

  // Cases the Deputy Secretary wants to see by name on the dashboard.
  watchCases: (env.WATCH_CASES || 'WP/47321/2026').split(',').map((s) => s.trim()).filter(Boolean),
};
