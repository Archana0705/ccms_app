# CCMS Phase 1: findings and root-cause analysis

Source: `analysis/analyze_data.py`, run against the unmodified case-study pack (all 15 files are byte-identical to `ccms-case-study.zip`).
Every number below comes from `analysis/metrics.json`; row-level evidence is in `analysis/output/*.csv`.
Snapshot: **24 Nov 2026 09:00 IST**. **Confirmed** means reproduced from the data or the code. **Suspected** means consistent with the data but not provable from it.

---

## 0. Headline

| | |
|---|---|
| Unique High Court cases (by `sr_no`) | **6,198** (4,997 CNRs; a WP and its WMPs share a CNR) |
| CCMS rows / unique HC cases present in CCMS | **6,528 / 6,179** |
| Missing from CCMS | **19** (all marked on 23 Nov, after the last manual sync) |
| Duplicate CCMS rows | **349** extra rows across **341** cases; **259** cases have two different ASOs |
| Fetch runs / failed | **3,929 / 151** (503 ×68, 502 ×50, timeout ×33), **0 retries** |
| Cases the 2-hourly job never delivered | **636** (482 in failed windows + 154 invisible to the watermark); 617 recovered only by the monthly manual sync |
| Late cases (> 2 h 05 m after reaching the middleware) | **616**, median **17.7 days** late; **592** entered CCMS *after* their first hearing |
| Wrong hearing dates / truncated petitioner names / stale SR numbers | **1,140 / 1,593 / 209** rows |
| R-1 not routable by the vendor rule | **1,189** HC cases (19.2%); CCMS cell takes a median **12.8 days** to route them by hand |
| Case notifications ever sent | **0**. The WhatsApp gateway sent 10,756 messages, all login OTPs, all delivered |
| Counter affidavits filed after the due date | **2,672 of 4,219 (63.3%)**, median 15 days late; 242 open and already overdue |

---

## 1. Ingestion: confirmed root causes

### R1. The cursor is saved *before* the fetch, and failures are never retried (CONFIRMED)
`ccms_fetch.py` writes `last_fetched = until`, commits, and only then calls the API. On any error it logs and returns.
* The log shows `cursor saved` before the outcome in all 3,929 runs, and no run ever re-requests an earlier window (no gaps, no overlaps).
* **151 runs failed, and their 482 cases were never fetched by the job.** 465 came in only through a later manual sync, and **17 are still missing** (failed runs on 23 Nov at 12:00 and 16:00 IST).
* This contradicts the CCMS cell: "if the server is down it just picks up again in the next run, so nothing is lost." The next run starts at the new cursor.

### R2. The watermark uses a column that is back-dated relative to availability (CONFIRMED effect, SUSPECTED cause)
The job selects `since < marked_government_case_at <= until`. But `marked_government_case_at` is earlier than the record's arrival in the middleware (`created_at`) by 0.3–90 min (median 2.1, p90 9.1). If a case is marked just before an even hour and saved just after it, it arrives behind the cursor and **no future window contains it**.
* **154 cases** were invisible to their run for this reason. 152 were recovered only by manual sync, and 2 are still missing.
* Suspected cause: the Registry clerk's account ("the file just stays open on my screen until I'm back") suggests the mark time is taken when the box is ticked and the record is saved later.
* Replay check: if you recount each OK run as "marked in window AND created ≤ run time", the result equals the log's `fetched=` in 3,701 of 3,778 runs. The other 77 runs returned 82 *extra* records, which are middleware re-sends (see R4). **The model of the fetch job explains the log exactly.**
* The middleware exposes `&by=updated` (select by `updated_at`), and the vendor never used it.

### R3. Updates are never picked up (CONFIRMED)
225 HC records were first published under their SR number and renumbered later. The job inserts only, filters on mark time, and has no update path, so **209 CCMS rows still carry `SR/…` numbers** (all 209 were fetched before the HC `updated_at`). Officers searching by WP number cannot find them.

### R4. No idempotency, so duplicates appear (CONFIRMED)
The schema has no unique key; the job runs a plain `INSERT` and reports `inserted == fetched` in every run. The manual sync deduplicates on `case_no` only.

| cause of 341 duplicate groups | groups |
|---|---|
| Auto-fetch SR-numbered row + manual-sync regular-numbered row (sync compares `case_no`) | 200 |
| Middleware re-sent a record, and the auto-fetch stored it twice | 78 |
| Manual sync stored it first, then the auto-fetch window reached it and stored it again (e.g. **T-102 CONT P/1864/2026**: sync 11:20, auto 12:00, ASOs U1145 and U1152) | 61 |
| Manual sync and auto-fetch ran at the same time (13 Jul, 11:55–12:01) | 2 |

Impact: 259 groups have **conflicting ASO assignments**, **270 were drafted twice** (both rows sent for vetting), and 249 had a counter affidavit filed on both rows. This contradicts "the full sync … can't create duplicates", and matches Ms. Kalaivani's "we both drafted the counter".

### R5. Field corruption in the fetch job (CONFIRMED)
* **Hearing-date regression.** `parse_hearing_date` tries `%m/%d/%Y` first, so any HC `dd/mm/yyyy` date with day ≤ 12 has its day and month swapped. All **1,140** wrong rows are reproduced exactly by the vendor function. Ambiguous dates ingested up to **30 Jun 18:00** are correct (1,264 rows) and every one from **1 Jul 12:00** is wrong, so the "lenient parsing" change went live around 1 Jul. 160 affected cases have a hearing still ahead. (T-104: WP/31885/2026 shows 2026-02-12; the HC says 02/12/2026. T-106: WP/30456 shows 2026-08-10; the HC says 08/10/2026.)
* **Name truncation.** `sanitize()` cuts the UTF-8 bytes at 30 and drops the partial character; **1,593** rows are affected (1,556 of them Tamil), since January. (T-103: "நா. ராஜேஸ்வரி" becomes "நா. ராஜேஸ்வ".)

### R6. The only safety net is a monthly manual sync (CONFIRMED)
There were 9 manual syncs, inserting 884 rows in total, at intervals of 24–42 days. Cases missed by the job therefore wait up to about 6 weeks (the longest wait from middleware to CCMS was 41.8 days; the 616 late cases waited a median of 17.7 days). The log has no alert and no reconciliation report.

### Secondary observations
* **Timezone trap (CONFIRMED):** log timestamps are UTC and windows are IST. "Error on the evening of 12 Nov" refers to 12:30 and 14:30 in the log, which are 18:00 and 20:00 IST. This invites misreading during incidents.
* **CNR is not a case key (CONFIRMED):** 993 CNRs cover more than one record. Any deduplication on CNR would silently drop WMPs.

---

## 2. Routing and officer delays

### R7. The vendor router handles only one exact R-1 phrasing (CONFIRMED)
The regex is `Government,\s*(.+?)\s+Department,` plus an exact match against `departments.txt`. Replaying it reproduces CCMS exactly: all 5,272 `AUTO` rows match, and the router returns `None` for all 1,191 `CCMS_CELL` rows and all 65 Not-Decided rows.

| why R-1 failed (1,256 CCMS rows) | rows | examples |
|---|---|---|
| Department name not in the master: alias, case, `&`, short form, typo | 651 | `Human Resources Management`, `Municipal Administration & Water Supply`, `Home`, `PUBLIC`, `Pbulic`, `Revenue` |
| Written as `… Dept.` or with a sub-section | 161 | **`Public (Services.B) Dept.`** (Mr. Senthil's case) |
| Written as `Department of X` | 152 | `Secretary to Government, Department of School Education` |
| Field or subordinate office as R-1 | 292 | Directorate/engineer 91, Police 42, Municipality 35, Registrar 29, Panchayat/BDO 28, Local Planning Authority 21, Dean/Principal 20, **Collector 14, Tahsildar 12** |

Most failures (964 of 1,256) are **secretariat departments the regex should have caught**. Mr. Prabhu's "Collector/Tahsildar" cases are real but are the smaller part. On the labelled e-filings, the vendor rule finds the correct department for only **37.7%** of State-respondent filings.

### R8. Manual routing and rejected cases wait about two weeks (CONFIRMED)
* CCMS-cell routing: received → routed takes a median **12.8 days**, p90 24.0, max 57.7 (n = 1,191).
* **65 rows are still Not Decided**, aged up to 20.6 days; 14 have an HC hearing date before the snapshot. **T-105 WP/41118/2026** (R-1 "Commissioner, Attur Municipality") is one of them.
* Section rejections: 371. Rejected → reassigned takes a median **13.3 days** (n = 350). **21 were never reassigned** (T-106 WP/30456/2026 has been waiting since 29 Oct). The rejection rate for AUTO routing is 5.5% and for CCMS_CELL routing 7.0%.

### R9. Stage delays (primary CCMS row per case; only rows with both timestamps)

| stage | n | median (days) | p90 | rows still waiting |
|---|---|---|---|---|
| e-filed → SR number (HC) | 6,198 | 0.9 | 3.1 | – |
| SR → CNR (HC) | 6,198 | 2.2 | 9.1 | – |
| CNR → marked as govt case (HC) | 6,198 | **7.3** (Madras 6.7 / **Madurai 8.8**) | 17.1 (Madurai 19.8) | – |
| in middleware → in CCMS | 6,179 | 0.05 (≈1.2 h) | 0.08 | 19 missing; mean 1.85 days because of the late tail |
| received → routed | 6,122 | 0.0 (AUTO) | 12.0 | 57 |
| routed → nodal officer assigns ASO | 6,055 | 1.2 | 6.9 | 67 |
| ASO assigned → ASO first login | 5,922 | **3.8** | 16.2 | 133 never logged in since assignment |
| first view → sent for vetting (*includes Under Secretary paper review*) | 4,527 | **14.0** | 23.3 | 1,395 |
| sent → vetted | 4,455 | 2.8 | 8.9 | 72 |
| vetted → Secretary approved (*includes Law Dept paper review*) | 4,250 | **9.1** | 15.0 | 205 |
| approved → CA filed | 4,219 | 1.7 | 4.1 | 31 |
| **e-filed → in CCMS** | 6,179 | **13.6** | 28.0 | |
| **e-filed → ASO first sees it** | 5,922 | **24.2** | 47.6 | |
| received → CA filed | 4,219 | 40.7 | 61.1 | 1,960 |

The largest blocks of lost time: Registry marking (about 7 days), drafting plus Under Secretary review (about 14 days), vetting to Secretary plus Law Department (about 9 days), ASO login gap (about 4 days), and for unrouted cases a further 13 days. **2,224 cases were first seen by the ASO after the first hearing.**

### R10. Officers log in infrequently (CONFIRMED)
* ASOs: median 3 days between login days (p90 12), median 1.2 active days a week. This matches Ms. Kalaivani's "once or twice a week".
* Nodal officers: median 2 days (p90 7), 2.1 days a week. This matches Mr. Prabhu's "every day or two".
* `aso_first_viewed_at` equals the ASO's next login in 5,888 of 6,238 rows. **CCMS records a login, not a case being opened.**

### R11. CCMS has never sent a case notification (CONFIRMED)
`whatsapp_gateway.log` has 10,756 messages, all `CCMS_LOGIN_OTP`, all `DELIVERED` (**0 delivery failures**), each followed by a login 15–90 s later. All 213 users have a WhatsApp number on file. The channel works and the numbers exist, but no assignment, hearing or rejection alert has ever been sent. Mr. Senthil's point is confirmed.

---

## 3. WP/47321/2026 (Mr. R. Senthil): see `senthil_case_timeline.json`

| when (IST) | event | evidence |
|---|---|---|
| 03 Nov 16:12 | E-filed (petitioner M. Kannappan) | hc.efiled_at |
| 04 Nov 11:05 | SR/44201/2026 | hc.registered_sr_at |
| 05 Nov 12:40 | CNR HCMA013559382026 | hc.cnr_issued_at |
| 12 Nov 15:52:10 | Marked as government case (7.1 days after CNR) | hc.marked_government_case_at |
| 12 Nov 16:00:01 | Fetch for window (14:00, 16:00] **succeeds** (fetched 8), **case not yet in middleware** | log 10:30 UTC |
| 12 Nov 16:07:11 | Record created in middleware, **behind the cursor (16:00)** | hc.created_at |
| 12 Nov 18:00 / 20:00 | Two runs fail (timeout, 503). **Neither window contains this case.** | log 12:30 / 14:30 UTC |
| 20 Nov 11:25:06 | Ingested by **manual full sync**, 7.8 days after availability, case_id 106437 | ccms.received_via = MANUAL_SYNC |
| 20 Nov 11:25 | Routing fails because R-1 = "Public **(Services.B) Dept.**" → **Not Decided** | routed_department empty |
| (never) | Routed to Public / nodal officer U1133 / ASO assigned | empty |
| (never) | Any notification | no non-OTP message in the gateway log |
| 24 Nov 08:00 | GP office phones Mr. Senthil | conversations #1 (as stated) |
| 24 Nov 08:40 | Ticket T-101 | tickets |
| 25 Nov | First hearing (CCMS date is correct; CA due 16 Dec) | hc/ccms first_hearing_date |

**The wrong turns, in order:**
1. **Registry:** 7 days from CNR to marking, and the mark time was back-dated 15 min before availability.
2. **Fetch job:** the watermark on the mark time skipped it permanently. *This is the root cause.*
3. **Diagnosis:** the CCMS cell blamed the evening errors (T-101). That is **wrong**: the failed windows began at 16:00, after the case's mark time, so even successful runs would not have fetched it.
4. **Recovery:** only the monthly manual sync caught it, 8 days later and 5 days before the hearing.
5. **Routing:** the regex does not accept `Dept.`, so the case sat in Not Decided. The CCMS cell had not routed it after 4 days.
6. **Notification:** none exists, so nobody was alerted that an unrouted case had a hearing in under 7 days.

A fix for (2) alone (an overlapping or `updated_at` window) would have put the case in CCMS at the next successful run, 22:00 on 12 Nov, or at 18:00 if failed runs were retried. Fixing (5) would have routed it to Public. Fixing (6) would have alerted Public's nodal officer the same evening.

Unknown: whether Mr. Senthil has his own CCMS login (he is not in `ccms_users.csv`), the exact tick versus save time at the Registry, and the court hall and time (known only from the ticket).

---

## 4. Claims from people, checked

| person | claim | verdict |
|---|---|---|
| Venkatesh (NIC) | "Nothing is lost when the server is down" | **False**: 482 cases lost to failed runs |
| Venkatesh | "Full sync can't create duplicates" | **False**: involved in 263 of 341 duplicate groups |
| Prabhu | Collector/Tahsildar cases sit in Not Decided 1–2 weeks | **True on timing** (median 12.8 days), but field offices are only 292 of 1,256 unrouted; most are badly written secretariat names |
| Prabhu | Rejected menu isn't checked | **Consistent**: median 13.3 days to reassign, 21 never |
| Kalaivani | Logs in once or twice a week; no alerts; double drafting | **True** (1.2 days a week; 0 notifications; 270 double drafts) |
| Ravichandran | Under Secretary review takes 1–2 days | **Cannot verify**: not recorded, hidden inside a 14-day median stage |
| Mary Stella | Files stay open; Madurai backlog bigger | **Consistent**: mark-to-create lag up to 90 min; Madurai CNR-to-mark median 8.8 vs 6.7 days |
| Senthil | "I log in with WhatsApp OTP every single time" | **Unverifiable**: he has no user record. Overall only 10,756 OTPs for 19,532 logins |

---

## 5. Missing or ambiguous information
* The Registry has no separate "ticked" and "saved" times; `marked_government_case_at` semantics are inferred.
* CCMS has no `sr_no`, `updated_at` or status column; status must be derived.
* Assignment history is lost: `aso_assigned_at` is not updated on reassignment (0 of 350 match `reassigned_at`), and only the current ASO is stored.
* `aso_first_viewed_at` is a login time, not a case-open event.
* Paper steps (Under Secretary, Law Department) are not recorded, so their delays cannot be separated.
* 15 masked WhatsApp numbers belong to 2 users each; per-person attribution of those OTPs is ambiguous.
* The HC has one record whose hearing date (WP/16045, 13 Nov) is before its marking date (23 Nov), and one record still without a regular number.
* About 45% of logins have no OTP; the reason (remembered device or session) is not documented.
* The labels for `efilings_unlabelled.csv` are held by the assessors.
* The cause of the 63% late counter-affidavit filings cannot be separated from paper steps with this data.

---

## 6. Recommended identifiers and relationships
* `hc_filing.sr_no` UNIQUE as the natural key; upsert on it. `case_no` is mutable with history; `cnr` is a group key, never a dedupe key.
* `ccms_case(id PK, sr_no UNIQUE FK, cnr, current case_no, department_id FK, status, …)`.
* `case_assignment(case_id, user_id, assigned_at, ended_at, end_reason)` with one active row per case.
* `case_event(case_id, type, at, actor, payload)` as an append-only audit trail of every transition and of ingestion source.
* `fetch_run(id, window_since, window_until, started_at, finished_at, status, http_status, fetched, inserted, updated, attempt)` and `ingest_watermark` advanced **only after commit**.
* `notification(id, case_id, user_id, channel, template, status, sent_at, delivered_at)`.
* `routing_decision(case_id, method[rule|alias|ml|manual], department_id, confidence, decided_by, at)`.
* All timestamps stored as `timestamptz`; parse the HC hearing date strictly as `dd/mm/yyyy`; store Unicode text in full.

## 7. Proposed application modules
1. **Ingestion service:** an overlapping look-back window (for example `since = last_success − 24 h`) selected by `updated_at`, upsert on `sr_no`, cursor advanced only after a successful commit, retry with backoff, an advisory lock against concurrent runs, and a nightly full reconciliation against the middleware with a diff report.
2. **Routing engine:** a normalised alias dictionary covering case, `&`/and, `Dept.`, `Department of X`, typos and sub-sections; rules for field offices (Collector → Revenue, Municipality → MAWS, Police → Home, …); the ML proposal service; and a confidence threshold, below which a case goes to a CCMS-cell queue with an SLA.
3. **Case workflow:** received → with department → with ASO → counter filed, with rejection and reassignment as first-class states and a single active assignment.
4. **Notifications:** WhatsApp on routing, assignment and rejection; escalation when a hearing is ≤ 7 days away and the case is unassigned or unviewed.
5. **Nodal officer and ASO screens:** inbox, rejected queue, overdue, and hearing in the next 7 days.
6. **Deputy Secretary dashboard:** stage funnel, real stage delays, department table, the missing/late/duplicate counters, and WP/47321/2026 by name.
7. **Data-quality and ops panel:** fetch-run history, reconciliation gaps, Not-Decided ageing.
8. **AI:** an e-filing department classifier (REST, tuned for State-respondent recall) and a per-case assistant (RAG over the case's events, tickets and messages).

## 8. Implementation priorities
1. Schema with `sr_no` UNIQUE, plus an idempotent, overlap-window, retrying ingestion job with reconciliation. *This fixes 636 lost cases, 341 duplicates and 209 stale numbers.*
2. Correct hearing-date parsing and full-length Unicode names, with a backfill from HC data. *This fixes 1,140 dates and 1,593 names.*
3. A routing alias dictionary and field-office rules. *This targets most of the 1,189 unroutable cases.*
4. Workflow, assignment model and the nodal officer / ASO screens.
5. Notifications and hearing-proximity escalation.
6. The dashboard with real metrics.
7. Tests, including one that replays the historical HC data and asserts zero missing and zero duplicates.
8. The AI routing service, then the case assistant, then the "your call" feature.
