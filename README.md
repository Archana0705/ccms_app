# CCMS: Court Case Monitoring System

A rebuild of CCMS that gets every High Court case filed against the Tamil Nadu Government to the right officer before
the hearing. It uses only the synthetic case-study pack. No real court or government system is contacted.

**Live app:** _(Railway URL)_ · **Source:** _(GitHub URL)_

## Architecture
```
Browser ──► web (Railway)            Node 20 + Express: REST API, serves the React build, 2-hourly ingestion (node-cron)
              │  DATABASE_URL ──► PostgreSQL (Railway)
              │  AI_SERVICE_URL (private network) ──► ai-service (Railway)  Python FastAPI
              │                                          ├─ routing model (TF-IDF + LogisticRegression + verified rules)
              │                                          └─ Case Assistant (MiniLM embeddings + FAISS) ──► Groq (open-weight LLM)
```

| Layer | Stack |
|---|---|
| Frontend | React 18, Vite, Bootstrap 5 + custom CSS, React Router, Axios, Lucide icons |
| Backend | Node.js, Express, pg, node-cron, node:test |
| Database | PostgreSQL |
| AI | Python 3.12, FastAPI, scikit-learn, sentence-transformers (all-MiniLM-L6-v2), FAISS, Groq `openai/gpt-oss-120b` (Ollama optional locally) |

## Features
- **Phase 1 analysis** (`analysis/`): root causes of missed cases, metrics, and the WP/47321/2026 evidence timeline.
- **Reliable ingestion:**
  - `UNIQUE(sr_no)` with upsert;
  - checkpoint advanced only in the same transaction as the records;
  - 24 h look-back by mark time and by `updated_at`;
  - retries, an advisory lock, and nightly reconciliation;
  - recovers the 19 cases legacy CCMS never received.
- **Routing:** department names, verified aliases, typo matching, and field-office rules. On the historical data it routes
  100 % of respondents with 0 disagreements against 6,463 past routing decisions. Unmatched cases go to a manual review queue.
- **Workflow:** RECEIVED → WITH_DEPARTMENT → WITH_ASO → COUNTER_FILED, with role and department checks on the server,
  append-only assignment and status history, and real "Opened by ASO" events.
- **Screens:**
  - executive dashboard (historical vs current, stage-wise delays, WP/47321/2026 featured);
  - case list and case details;
  - routing review, ingestion monitor, AI routing, Case Assistant, hearing alerts.
- **AI routing** (advisory): held-out State-respondent recall 100 % with 0 missed. A stress test on unseen respondent offices
  also gives recall 100 %, with false alarms flagged for review.
- **Case Assistant (RAG):** retrieval is limited to the selected case. Verified findings are pinned, answers cite sources,
  dates are grounding-checked, and "insufficient information" is returned when the sources do not answer.
- **Additional feature, Hearing Alerts:** critical, high, overdue and unassigned alerts in IST (rules below).

## Demo logins (synthetic; OTP `123456`, set by `DEMO_OTP`)
| Role | User ID |
|---|---|
| Deputy Secretary (demo account, read-only) | `DEMO_DS` |
| Administrator / CCMS cell | `U0001` |
| Nodal officer, Public Department | `U1133` |
| Section ASO, Public Department | `U1134` |

## Tests
- Backend `npm test` (node:test, schema `ccms_test`): **33/33**, including historical-data import, a replay of
  November with the real outages from `ccms_fetch.log`, routing against all past decisions, and delays recomputed from the CSVs.
- AI service `pytest`: **35/35**, including evaluation on held-out labelled data and a live LLM test.
- Browser end-to-end checks (headless Edge, kept outside the repository): login, roles, dashboard, workflow,
  AI routing, assistant and alerts.

## Deployment (Railway)
Both services build from the **repository root** (they need `ccms-case-study/` and `analysis/`).

| Service | Dockerfile | Key variables |
|---|---|---|
| `web` | `Dockerfile` | `DATABASE_URL`, `AUTH_SECRET`, `DEMO_OTP`, `HC_SOURCE=csv`, `AI_SERVICE_URL=http://ai-service.railway.internal:8001`, `ASSISTANT_TIMEOUT_MS` |
| `ai-service` | `ai-service/Dockerfile` | `PORT=8001`, `LLM_PROVIDER=openai`, `LLM_BASE_URL=https://api.groq.com/openai`, `LLM_MODEL=openai/gpt-oss-120b`, `LLM_REASONING_EFFORT=low`, `LLM_API_KEY` (secret) |
| `Postgres` | Railway plugin | provides `DATABASE_URL` |

The web container runs `migrate → seed → import → one ingestion pass → server` on every start. All of these steps are
idempotent, so redeploys never duplicate records or overwrite workflow changes. The AI service is reachable only over
the private network.

## Known limitations
- Login uses one demo OTP instead of a real WhatsApp OTP.
- In production the High Court feed is the CSV snapshot (`HC_SOURCE=csv`). The mock HTTP middleware is used locally.
- The Case Assistant depends on Groq free-tier rate limits. A rate-limited request is retried once, then reported.
- Paper steps (Under Secretary, Law Department) and real case-open times in the legacy data are not measurable.
- Hearing alerts are in-app only (no SMS, email or WhatsApp).

---

A rebuild of CCMS that gets every High Court case filed against the Tamil Nadu Government to the right officer, on time.
All data here is the synthetic case-study pack; no real court or government system is ever contacted.

```
ccms_app/
├── analysis/          Phase 1: data investigation (findings.md, metrics.json, analyze_data.py ...)
├── ccms-case-study/   the original pack, unchanged
├── backend/           Phase 2: Node.js + Express + PostgreSQL API, ingestion job, tests
├── frontend/          (Phase 3: React + Vite + Bootstrap)
└── ai-service/        Phase 4: Python (FastAPI + scikit-learn) department routing suggestions
```

## Backend quick start

Requirements: Node 20+, PostgreSQL 14+ (developed on 18), Python 3.9+ only to run the mock middleware.

```bash
cd backend
cp .env.example .env          # set PGUSER / PGPASSWORD / AUTH_SECRET
npm install
npm run db:setup              # create ccms_db, migrate, seed, import historical data
# terminal 1: the mock High Court middleware (local only)
cd ../ccms-case-study/code && python mock_hc_middleware.py
# terminal 2
cd backend && npm start       # API on http://localhost:4000/api, 2-hourly job scheduled
npm test                      # automated tests (use schema ccms_test inside ccms_db)
```

Without Python, set `HC_SOURCE=csv` in `.env`; the job then reads the snapshot CSV with the same rules as the mock.

Useful commands:

| command | what it does |
|---|---|
| `npm run ingest` | one incremental ingestion run now |
| `npm run ingest -- --report` | read-only reconciliation report (HC vs CCMS) |
| `npm run ingest -- --reconcile` | full reconciliation run; recovers anything missing |
| `npm run db:import` | re-run the historical import (idempotent) |

## AI routing service (Python)
See [ai-service/README.md](ai-service/README.md). Start it with `uvicorn app:app --port 8001` from `ai-service/`; the backend reaches it via `AI_SERVICE_URL`. If it is down, only the AI screens are affected (the API returns 503). The Case Assistant uses a Groq-hosted open-source LLM (`ai-service/.env`, see `ai-service/.env.example`); Ollama is optional for local use.

## Login (demo)
CCMS logs in with a WhatsApp OTP. The MVP simulates this: `POST /api/auth/login {"user_id":"U0001","otp":"<DEMO_OTP>"}`.
`U0001` = CCMS cell (all departments); `U1133` = Public dept nodal officer; `U1134` = a Public dept ASO.
Use the returned token as `Authorization: Bearer <token>`.

## API

| method | path | who |
|---|---|---|
| GET | /api/health | public |
| POST | /api/auth/login | public |
| GET | /api/auth/me | any |
| GET | /api/departments | any |
| GET | /api/users?role=&department_id=&search=&page= | cell: all, nodal officer: own dept, ASO: self |
| GET | /api/cases?search=&status=&department_id=&queue=manual_review\|rejected\|unassigned\|conflicts&hearing_within_days=&sort=received\|hearing&page=&page_size= | scoped by role |
| GET | /api/cases/:id | scoped |
| GET | /api/cases/:id/history | scoped |
| PATCH | /api/cases/:id/route `{department_id, note}` | CCMS cell |
| PATCH | /api/cases/:id/assign `{aso_user_id, note}` | nodal officer of the case's dept, CCMS cell |
| PATCH | /api/cases/:id/status `{status, note}` | see workflow |
| POST | /api/ingestion/run | CCMS cell |
| GET | /api/ingestion/history | CCMS cell |
| GET | /api/ingestion/reconciliation | CCMS cell (read-only report) |
| POST | /api/ingestion/reconciliation | CCMS cell (recover missing) |
| GET | /api/dashboard/summary | any |

### Workflow
`RECEIVED → WITH_DEPARTMENT → WITH_ASO → COUNTER_FILED`

| change | endpoint | allowed for |
|---|---|---|
| RECEIVED → WITH_DEPARTMENT | `/route` | router (automatic) or CCMS cell |
| WITH_DEPARTMENT → WITH_ASO (and reassign) | `/assign` | nodal officer of that dept, CCMS cell |
| WITH_ASO → COUNTER_FILED | `/status` | assigned ASO, nodal officer, CCMS cell |
| WITH_ASO → WITH_DEPARTMENT ("not our subject", note required) | `/status` | assigned ASO, nodal officer |
| WITH_DEPARTMENT → RECEIVED (wrong department, note required) | `/status` | nodal officer, CCMS cell |

Assignments are never overwritten; the old one is ended with a reason. Every change is written to `case_status_history`.

## Ingestion design (and the Phase 1 bug each part fixes)

The job talks to the **mock High Court middleware over HTTP** by default. That is the real integration contract, and the mock's random 503s and timeouts exercise the retry logic. A CSV adapter with identical "as of" semantics is used by the tests and as an offline fallback.

| Phase 1 finding | fix |
|---|---|
| cursor saved before the fetch, failures never retried: 482 cases lost | 3 attempts with backoff; checkpoint written **in the same transaction** as the records, only on success |
| watermark on a back-dated mark time: 154 cases invisible (incl. WP/47321/2026) | every run re-reads a 24 h look-back window, by mark time **and** by `updated_at` |
| plain INSERT: 341 duplicate groups | `UNIQUE (sr_no)`; select-then-insert/update in one transaction |
| updates ignored: 209 stale SR numbers | HC fields updated on change; old numbers kept in `previous_case_nos` |
| manual sync and job raced | PostgreSQL advisory lock; overlapping run recorded as `SKIPPED` |
| dd/mm parsed as mm/dd (1,140), names cut at 30 bytes (1,593) | strict `dd/mm/yyyy`; full Unicode names |
| only a monthly manual sync | nightly reconciliation run (02:30 IST) |
| router missed 19% of cases | names + verified aliases + typo matching + verified field-office rules; unmatched cases go to a manual queue |

Re-ingestion never changes workflow columns (status, department, ASO, workflow timestamps).

### Case identity
One court case = one High Court **SR number** (`sr_no`, unique, never changes). CNR is shared by a WP and its WMPs; `case_no` changes from `SR/…` to a regular number. The 6,528 legacy CCMS rows (with 349 duplicates and 259 conflicting ASO assignments) are kept unchanged in `legacy_ccms_records` and linked to their case.

## Executive dashboard: what each number means

Every number is computed live from PostgreSQL (`GET /api/dashboard/summary`). Nothing is hard-coded.
Historical figures (the old CCMS) and current figures (the rebuilt CCMS) are shown in separate sections.

| Section | Metric | How it is calculated |
|---|---|---|
| Current | High Court cases | `count(court_cases)`: one row per High Court SR number (all 6,198 after reconciliation) |
| Current | Received / With department / With ASO / Counter filed | `court_cases.status` |
| Current | Unassigned | status `RECEIVED` or `WITH_DEPARTMENT` (no ASO holds the case) |
| Current | Recovered cases | cases whose `received_via` is `AUTO_FETCH` or `RECONCILIATION`, i.e. never received by the old CCMS |
| Current | Failed fetch runs (new) | `fetch_runs.status = 'FAILED'` (each was retried, and the checkpoint was not moved) |
| Historical | Legacy CCMS records / unique cases | `legacy_ccms_records` (all 6,528 rows of `ccms_cases.csv`) / distinct cases |
| Historical | Missing in legacy | High Court cases with no legacy row (same set as "Recovered") |
| Historical | Duplicate records | legacy rows that are not the earliest row of their case; cases with two different ASOs |
| Historical | Failed fetch runs (old job) | `ERROR fetch failed` lines in `logs/ccms_fetch.log` (the vendor job never retried them) |
| Historical | Received after first hearing | primary legacy row received after the High Court first-hearing date |
| Historical | Wrong hearing dates / truncated names | legacy values that differ from the High Court data (corrected in the rebuilt CCMS) |

### Stage-wise delays (historical only)
Computed from the **primary legacy row of each case** (never edited by the new app), joined to High Court timestamps.
New workflow events created in the rebuilt app are not mixed in. Each stage shows average days, median days, the number
of cases measured (both timestamps present), and the cases that never reached the stage. A missing timestamp is
**never counted as zero**. Negative durations would be excluded and reported; there are none in the data.

| Stage | From → to |
|---|---|
| Filing → Registry marking | `efiled_at` → `marked_government_case_at` |
| Middleware availability → CCMS ingestion | `created_at` (middleware) → legacy `received_at` |
| Ingestion → department routing | legacy `received_at` → `routed_at` |
| Routing → ASO assignment | legacy `routed_at` → `admin_actioned_at` |
| ASO assignment → counter filed | legacy `admin_actioned_at` → `ca_filed_at` (includes paper reviews) |

**Historical data limitations**
- Legacy `aso_first_viewed_at` is the ASO's next **login**, not proof the case was opened, so it is not used. The rebuilt
  CCMS records a real "Opened by ASO" event instead.
- The Under Secretary and Law Department reviews happen on paper and have no timestamps. They are inside the last stage.
- The Registry's marking time is recorded before the record reaches the middleware (median about 2 minutes, up to 90 minutes).
- 314 cases had their first hearing **before** the Registry marked them as government cases.
- The 19 cases legacy CCMS never received have no legacy timestamps, so they are excluded from the historical delays.

## Additional feature: Hearing Alerts (in-app)
`GET /api/alerts/hearings?priority=&department_id=&as_of=YYYY-MM-DD`, scoped by role like the case lists:
the CCMS cell and Deputy Secretary see all, a nodal officer sees their department, an ASO sees their own cases.

| Priority | Rule (IST, date-only hearing dates, counter not filed) |
|---|---|
| Critical | hearing today or tomorrow (days 0–1: "within 24 hours" when only the date is known) |
| High priority | hearing in 2–3 days |
| Overdue | hearing date has passed, so an officer must review |
| Unassigned | hearing within 30 days and no ASO assigned. Critical, high and overdue cases without an ASO also carry a "No ASO" flag |

- Cases with a counter filed never alert. A case without a hearing date is counted, not guessed (there are none in the data).
- Hearing dates that legacy CCMS stored differently (day and month swapped), or hearings before the government-case
  marking, are shown as data notes.
- `as_of` lets the screen evaluate the rules for the data snapshot day (24 Nov 2026), when WP/47321/2026 is
  **Critical and has no ASO**. Labels always carry text and a symbol, not colour alone.
- There are no SMS, email or WhatsApp messages: it is an in-app list only.

**Why this feature:** the original problem is officers discovering court cases too late (Mr. Senthil learned of
WP/47321/2026 from a phone call the day before the hearing). Hearing alerts put the urgent cases, especially those
nobody holds, in front of officers before the court date, using data CCMS already has.
