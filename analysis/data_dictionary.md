# CCMS case-study data dictionary (as observed)

Everything below was checked against the files by `analysis/analyze_data.py` (column profile: `analysis/output/profile.json`).
Snapshot: **24 Nov 2026 09:00 IST**. All CSV timestamps are IST, format `YYYY-MM-DD HH:MM:SS`, unless noted otherwise.
No column in any CSV contains a malformed timestamp. Empty string = null.

---

## 1. `data/hc_middleware_cases.csv`: High Court middleware (6,198 rows)

| column | type | nulls | distinct | notes |
|---|---|---|---|---|
| cnr | text `HCMA…`/`HCMD…` (16 chars) | 0 | 4,997 | **Not unique.** A WP and its WMPs share one CNR (993 CNRs hold 2–5 records: 807 WP+WMP, 165 WP+2 WMP, 20 WP+3 WMP, 1 WP+4 WMP). `HCMA` = Madras, `HCMD` = Madurai. |
| sr_no | text `SR/nnnnn/2026` | 0 | 6,198 | **Unique and never changes.** Best natural key for a filing. |
| case_no | text `TYPE/nnnnn/2026` | 0 | 6,198 | Unique at snapshot, but **it changes**: 225 records were first stored under their SR number and got a regular number later (`updated_at > created_at`). One record (`SR/23194/2026`) still has no regular number. |
| case_type | enum | 0 | 5 | WP 3,807 · WMP 1,204 · WA 592 · CONT P 314 · CRP 281. (One WP still shows `case_no` = SR/…) |
| court | enum | 0 | 2 | Madurai Bench 3,350 · Madras 2,848 |
| petitioner_name | text (Tamil or Latin) | 0 | 434 | Tamil names run 30+ bytes in UTF-8. |
| respondents | text, `R-n …` joined by `; ` | 0 | 4,074 | R-1 = main respondent. Free text: department names have aliases, typos, `Dept.`, `Department of X` word order, or a field office (Collector, Tahsildar, Municipality, Police, …) as R-1. |
| efiled_at | datetime | 0 | | Petitioner e-filing |
| registered_sr_at | datetime | 0 | | Registry scrutiny, SR number issued |
| cnr_issued_at | datetime | 0 | | Filing confirmed and linked to a CNR |
| marked_government_case_at | datetime | 0 | | **The fetch job's filter column.** It is recorded 0.3 to 90 min *before* the record reaches the middleware (median 2.1 min, p90 9.1 min, 89 records > 60 min). |
| first_hearing_date | date **`dd/mm/yyyy`** | 0 | 236 | Only non-ISO date in the pack. 2,284 values have day ≤ 12 and day ≠ month, so they are ambiguous if parsed as mm/dd. One record (WP/16045/2026) has a hearing date earlier than its marking date. |
| created_at | datetime | 0 | | When the middleware first stored the record = **earliest time CCMS could see it** |
| updated_at | datetime | 0 | | Last change. The only change observed is SR number → regular number. |

## 2. `data/ccms_cases.csv`: CCMS case records (6,528 rows)

| column | type | nulls | notes |
|---|---|---|---|
| case_id | integer 100001… | 0 | Unique surrogate key, **one per inserted row, not per case**. |
| cnr | text | 0 | 4,982 distinct. Every value exists in HC. |
| case_no | text | 0 | 6,379 distinct. **209 rows still hold a stale `SR/…` number.** 149 rows repeat an existing case_no. |
| case_type, court | enum | 0 | Same domain as HC |
| petitioner_name | text | 0 | **1,593 rows truncated** (vendor `sanitize()` cuts at 30 UTF-8 bytes) |
| respondents | text | 0 | As received |
| received_at | datetime | 0 | When the row was inserted |
| received_via | enum | 0 | `AUTO_FETCH` 5,644 · `MANUAL_SYNC` 884 |
| routed_department | text (38 names) | 65 | Empty means "Not Decided" |
| routed_by | enum | 65 | `AUTO` 5,272 · `CCMS_CELL` 1,191 |
| routed_at | datetime | 65 | Equals received_at for AUTO |
| admin_actioned_at | datetime | 138 | Nodal officer approved and assigned an ASO. **Equals aso_assigned_at in every row.** |
| aso_user_id | FK → ccms_users.user_id | 138 | |
| aso_assigned_at | datetime | 138 | |
| aso_first_viewed_at | datetime | 290 | In 5,888 of 6,238 checkable rows this equals the ASO's next **login** (±60 s). It records a login, not that the case was opened. |
| rejected_by_section_at | datetime | 6,157 | 371 rejections |
| reassigned_at | datetime | 6,178 | 21 rejections never reassigned |
| sent_for_vetting_at | datetime | 1,720 | Includes the Under Secretary's paper review, which is not recorded separately |
| lo_returned_at | datetime | 5,338 | Optional loop |
| vetted_at | datetime | 1,797 | |
| secretary_approved_at | datetime | 2,016 | Includes the Law Department's paper review, which is not recorded separately |
| ca_filed_at | datetime | 2,051 | |
| first_hearing_date | date `YYYY-MM-DD` | 0 | **1,140 rows wrong** (day and month swapped, from 1 Jul 2026 onwards) |
| ca_due_date | date `YYYY-MM-DD` | 1,227 | Empty for all 1,227 WMP rows (expected) and for no other case type |

There is no status column; status has to be derived from the latest non-empty timestamp. No `sr_no` and no `updated_at` are stored.

## 3. `data/ccms_users.csv` (213 rows)

| column | type | notes |
|---|---|---|
| user_id | text `Unnnn` | Unique |
| role | enum | `DEPT_ADMIN` 38 (one per department) · `SECTION_ASO` 174 · `CCMS_CELL` 1 (U0001, department `(all)`) |
| department | text | 38 departments plus `(all)` |
| designation | text | |
| mobile_whatsapp | 10-digit text | Unique; present for all 213 users. Masked in the gateway log as `first2 XXXX last2`, and **15 masks are shared by 2 users**. |

Mr. R. Senthil (Joint Secretary) **does not appear**. Public Department users are U1133 (nodal officer) and U1134–U1138 (ASOs).

## 4. `data/ccms_logins.csv` (19,532 rows)
`user_id` (FK, all 213 users appear) and `login_at` (datetime), covering 1 Jan to 23 Nov 2026.

## 5. `data/ai/*`
| file | rows | columns |
|---|---|---|
| efilings_labelled.csv | 2,000 | filing_id (unique), court, case_type (WP/WA/CRP/CONT P, no WMP), petitioner, respondents, prayer, is_state_respondent (Y 1,134 / N 866), answering_department (empty in exactly the 866 N rows; 38 values, all in the master) |
| efilings_unlabelled.csv | 500 | the same, without the two label columns |
| departments.csv | 38 | `department`. Identical, in the same order, to `code/departments.txt` |

## 6. Logs
**`logs/ccms_fetch.log`**: `YYYY-MM-DD HH:MM:SS,mmm LEVEL message`. **Timestamps are UTC** (`logging.Formatter.converter = time.gmtime`), while the windows inside the messages are IST. Each run writes three lines:
`fetch start window=(since, until]` → `cursor saved last_fetched=until` → `fetched=N inserted=N unrouted=N` **or** `ERROR fetch failed: <reason>`.
The log also records 9 manual syncs: `manual full sync started by user=nic_admin` / `done: checked=N inserted=N`.
3,929 runs from 1 Jan 00:00 to 24 Nov 08:00 IST, with no gaps or overlaps between windows.

**`logs/whatsapp_gateway.log`**: `YYYY-MM-DD HH:MM:SS template=… to=<masked> status=…` (IST; lines are not strictly time-ordered). 10,756 lines, **all `CCMS_LOGIN_OTP`, all `DELIVERED`**.

---

## 7. Relationships and recommended identifiers

```
hc_filing (sr_no PK)  ── cnr ──>  hc_cnr_group (cnr)      a WP and its WMPs share a CNR
     │ 1
     │ 0..1  (must be exactly 1 after the fix)
ccms_case (case_id PK, UNIQUE hc_sr_no)
     ├── routed_department ──> department (name PK, 38 rows)
     ├── aso_user_id ──> user (user_id PK) ──> department
     └── 1..n case_event (assignment / rejection / reassignment / vetting history)
user 1 ── n login
user 1 ── n notification (whatsapp_gateway)
```

* **Ingestion key: `sr_no`**. It is unique and stable from scrutiny onwards. Add `UNIQUE(sr_no)` and **upsert** on it.
* Keep `case_no` as a mutable attribute: update it when the SR number is replaced, and keep `case_no_history`.
* `cnr` is a grouping key only (WP plus its WMPs). **Never deduplicate on CNR**, or WMPs disappear.
* If a feed omits `sr_no`, fall back to `(cnr, case_type, case_no)`, then to `cnr` plus a fuzzy match.
* Assignment should be a separate table (`case_assignment`) with at most one active row per case, instead of a column per case row.
