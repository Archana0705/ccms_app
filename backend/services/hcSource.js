// High Court middleware sources. Both return the same record shape as the mock's GET /api/cases:
//   { cnr, sr_no, case_no, case_type, court, petitioner_name, respondents,
//     marked_government_case_at, first_hearing_date (dd/mm/yyyy), updated_at, ...optional extra timestamps }
//
//   mock - HTTP client for ccms-case-study/code/mock_hc_middleware.py (the realistic integration;
//          fails some calls on purpose, which exercises our retry logic). DEFAULT.
//   csv  - reads hc_middleware_cases.csv directly with the same "as of `until`" semantics as the mock.
//          Used by the tests and as an offline fallback (HC_SOURCE=csv).

const config = require('../config');
const { readCsv } = require('../utils/csv');
const { parseIst } = require('../utils/dates');

function createMockSource({ baseUrl = config.ingestion.mockUrl, timeoutMs = config.ingestion.timeoutMs } = {}) {
  return {
    name: 'mock',
    async fetchCases({ since, until, by = 'marked' }) {
      const url = `${baseUrl}/api/cases?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}${by === 'updated' ? '&by=updated' : ''}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`HC middleware HTTP ${res.status}`);
        const body = await res.json();
        if (!Array.isArray(body)) throw new Error('HC middleware returned an unexpected body');
        return body;
      } catch (err) {
        if (err.name === 'AbortError') throw new Error(`HC middleware timed out after ${timeoutMs} ms`);
        if (err.cause && err.cause.code === 'ECONNREFUSED') throw new Error(`HC middleware not reachable at ${baseUrl}`);
        throw err;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function createCsvSource({ file = config.paths.hcCsv, records } = {}) {
  const rows = (records || readCsv(file)).map((c) => ({
    ...c,
    _marked: parseIst(c.marked_government_case_at).getTime(),
    _created: parseIst(c.created_at).getTime(),
    _updated: parseIst(c.updated_at).getTime(),
  }));

  // The record as the middleware held it at time `at` (same rule as mock_hc_middleware.as_of)
  function asOf(c, at) {
    if (c._created > at) return null;
    const current = c._updated <= at;
    return {
      cnr: c.cnr,
      sr_no: c.sr_no,
      case_no: current ? c.case_no : c.sr_no,
      case_type: c.case_type,
      court: c.court,
      petitioner_name: c.petitioner_name,
      respondents: c.respondents,
      marked_government_case_at: c.marked_government_case_at,
      first_hearing_date: c.first_hearing_date,
      updated_at: current ? c.updated_at : c.created_at,
      created_at: c.created_at,
      efiled_at: c.efiled_at,
      registered_sr_at: c.registered_sr_at,
      cnr_issued_at: c.cnr_issued_at,
    };
  }

  return {
    name: 'csv',
    async fetchCases({ since, until, by = 'marked' }) {
      const s = parseIst(since).getTime();
      const u = parseIst(until).getTime();
      const field = by === 'updated' ? '_updated' : '_marked';
      const out = [];
      for (const c of rows) {
        if (c[field] > s && c[field] <= u) {
          const rec = asOf(c, u);
          if (rec) out.push(rec);
        }
      }
      return out;
    },
  };
}

function createDefaultSource() {
  return config.ingestion.source === 'csv' ? createCsvSource() : createMockSource();
}

module.exports = { createMockSource, createCsvSource, createDefaultSource };
