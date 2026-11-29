# -*- coding: utf-8 -*-
"""
CCMS Phase 1 - data investigation and root-cause analysis.

Reads the case-study pack read-only and writes:
    analysis/metrics.json               all computed metrics (with formula + source fields)
    analysis/senthil_case_timeline.json evidence timeline for WP/47321/2026
    analysis/output/*.csv               row-level evidence (missing, duplicates, defects, ...)
    analysis/output/profile.json        column profile used for data_dictionary.md

Usage (Python 3.9+, standard library only):
    python analysis/analyze_data.py

Conventions
    * All CSV timestamps are IST (README). Fetch-log timestamps are UTC (vendor sets
      logging.Formatter.converter = time.gmtime); they are converted to IST here.
    * Snapshot time = 2026-11-24 09:00 IST (README).
    * A delay is only computed when BOTH timestamps exist. Missing timestamps are counted
      separately, never treated as zero.
"""
import csv
import json
import os
import re
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PACK = os.path.join(ROOT, "ccms-case-study")
OUT = os.path.join(ROOT, "analysis")
OUT_ROWS = os.path.join(OUT, "output")
SNAPSHOT = datetime(2026, 11, 24, 9, 0)
UTC_TO_IST = timedelta(hours=5, minutes=30)
FETCH_INTERVAL = timedelta(hours=2)
LATE_TOLERANCE = timedelta(minutes=5)   # a run fires a few seconds after the even hour
SENTHIL_CASE = "WP/47321/2026"

TS = "%Y-%m-%d %H:%M:%S"


# --------------------------------------------------------------------------- helpers
def load(rel):
    with open(os.path.join(PACK, rel), encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def ts(s):
    s = (s or "").strip()
    return datetime.strptime(s, TS) if s else None


def ddmmyyyy(s):
    return datetime.strptime(s, "%d/%m/%Y").date()


def hours(a, b):
    return (b - a).total_seconds() / 3600.0


def stats(values, unit="hours"):
    v = sorted(values)
    if not v:
        return {"n": 0, "unit": unit}
    q = statistics.quantiles(v, n=10) if len(v) >= 2 else [v[0]] * 9
    return {
        "n": len(v),
        "unit": unit,
        "mean": round(statistics.mean(v), 2),
        "median": round(statistics.median(v), 2),
        "p90": round(q[8], 2),
        "min": round(v[0], 2),
        "max": round(v[-1], 2),
    }


def write_rows(name, rows, fields=None):
    os.makedirs(OUT_ROWS, exist_ok=True)
    path = os.path.join(OUT_ROWS, name)
    if not rows:
        fields = fields or ["(no rows)"]
    fields = fields or list(rows[0].keys())
    with open(path, "w", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)
    return os.path.relpath(path, ROOT).replace("\\", "/")


def infer_type(values):
    vals = [v for v in values if v.strip()]
    if not vals:
        return "empty"
    pats = [
        ("datetime YYYY-MM-DD HH:MM:SS", r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$"),
        ("date YYYY-MM-DD", r"^\d{4}-\d{2}-\d{2}$"),
        ("date dd/mm/yyyy", r"^\d{2}/\d{2}/\d{4}$"),
        ("integer", r"^\d+$"),
        ("Y/N flag", r"^[YN]$"),
    ]
    for name, p in pats:
        if all(re.match(p, v) for v in vals):
            return name
    return "text"


def profile(rows, key_candidates=()):
    cols = [c for c in rows[0].keys() if not c.startswith("_")] if rows else []
    out = {"rows": len(rows), "columns": {}}
    for c in cols:
        vals = [r[c] for r in rows]
        nonnull = [v for v in vals if v.strip()]
        out["columns"][c] = {
            "type": infer_type(vals),
            "nulls": len(vals) - len(nonnull),
            "distinct": len(set(nonnull)),
            "unique": len(set(nonnull)) == len(vals),
            "example": nonnull[0][:80] if nonnull else "",
        }
    return out


# --------------------------------------------------------------------------- vendor logic (copied verbatim for replay)
DEPARTMENTS = [l.strip() for l in open(os.path.join(PACK, "code", "departments.txt"), encoding="utf-8") if l.strip()]


def vendor_route(respondents):
    r1 = respondents.split(";")[0]
    m = re.search(r"Government,\s*(.+?)\s+Department,", r1)
    if not m:
        return None
    name = m.group(1).strip()
    return name if name in DEPARTMENTS else None


def vendor_parse_hearing_date(s):
    for fmt in ("%m/%d/%Y", "%d/%m/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            continue
    return None


def vendor_sanitize(value, maxlen=30):
    return value.strip().encode("utf-8")[:maxlen].decode("utf-8", errors="ignore")


def r1_category(respondents):
    """Why did the vendor router fail on R-1? Descriptive buckets from the actual text."""
    r1 = respondents.split(";")[0]
    low = r1.lower()
    if re.search(r"government,\s*.+?\s+dept\.", r1, re.I) or "dept." in low:
        return "R-1 secretariat dept written as 'Dept.' / sub-section"
    m = re.search(r"Government,\s*(.+?)\s+Department,", r1)
    if m:
        return "R-1 secretariat dept name not in master (alias/short/typo): " + m.group(1).strip()
    if re.search(r"Government,\s*Department of ", r1):
        return "R-1 secretariat written as 'Department of X' (word order)"
    for k, label in [("dean,", "Government institution head (Dean/Principal)"),
                     ("principal, government", "Government institution head (Dean/Principal)"),
                     ("member secretary", "Statutory authority (Member Secretary)")]:
        if k in low:
            return "R-1 field / subordinate office: " + label
    for k, label in [("collector", "District Collector"), ("tahsildar", "Tahsildar"),
                     ("municipal", "Municipality / Corporation"), ("corporation", "Municipality / Corporation"),
                     ("police", "Police officer"), ("superintendent of police", "Police officer"),
                     ("panchayat", "Panchayat / BDO"), ("block development", "Panchayat / BDO"),
                     ("director", "Directorate / field officer"), ("engineer", "Directorate / field officer"),
                     ("officer", "Directorate / field officer"), ("commissioner", "Commissioner (field)"),
                     ("registrar", "Registrar"), ("tangedco", "PSU / Board"), ("board", "PSU / Board")]:
        if k in low:
            return "R-1 field / subordinate office: " + label
    return "R-1 other"


# --------------------------------------------------------------------------- load
hc = load("data/hc_middleware_cases.csv")
cc = load("data/ccms_cases.csv")
users = load("data/ccms_users.csv")
logins = load("data/ccms_logins.csv")
ef_lab = load("data/ai/efilings_labelled.csv")
ef_unl = load("data/ai/efilings_unlabelled.csv")
depts = load("data/ai/departments.csv")

for r in hc:
    for k in ("efiled_at", "registered_sr_at", "cnr_issued_at", "marked_government_case_at", "created_at", "updated_at"):
        r["_" + k] = ts(r[k])
    r["_hearing"] = ddmmyyyy(r["first_hearing_date"])
CC_TS = ["received_at", "routed_at", "admin_actioned_at", "aso_assigned_at", "aso_first_viewed_at",
         "rejected_by_section_at", "reassigned_at", "sent_for_vetting_at", "lo_returned_at", "vetted_at",
         "secretary_approved_at", "ca_filed_at"]
for r in cc:
    for k in CC_TS:
        r["_" + k] = ts(r[k])

M = {"_meta": {
    "snapshot_ist": SNAPSHOT.strftime(TS),
    "generated_by": "analysis/analyze_data.py",
    "conventions": [
        "CSV timestamps are IST; ccms_fetch.log timestamps are UTC and converted (+05:30).",
        "Delays computed only when both timestamps exist; missing are counted in 'missing_*' fields.",
        "HC record identity = sr_no (unique, never changes). CNR is shared by a WP and its WMPs; case_no changes from SR/.. to a regular number.",
    ]}}

# --------------------------------------------------------------------------- 1. profiles / schema
prof = {
    "hc_middleware_cases.csv": profile(hc),
    "ccms_cases.csv": profile(cc),
    "ccms_users.csv": profile(users),
    "ccms_logins.csv": profile(logins),
    "efilings_labelled.csv": profile(ef_lab),
    "efilings_unlabelled.csv": profile(ef_unl),
    "departments.csv": profile(depts),
}
for k in list(prof):
    for c in list(prof[k]["columns"]):
        if c.startswith("_"):
            del prof[k]["columns"][c]
os.makedirs(OUT_ROWS, exist_ok=True)
json.dump(prof, open(os.path.join(OUT_ROWS, "profile.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False)

# --------------------------------------------------------------------------- 2. identity resolution CCMS -> HC
hc_by_sr = {r["sr_no"]: r for r in hc}
hc_by_caseno = {r["case_no"]: r for r in hc}
cnr_groups = defaultdict(list)
for r in hc:
    cnr_groups[r["cnr"]].append(r)

match_method = Counter()
for r in cc:
    h = hc_by_caseno.get(r["case_no"])
    if h:
        r["_sr"], how = h["sr_no"], "case_no = hc.case_no"
    elif r["case_no"] in hc_by_sr:
        r["_sr"], how = r["case_no"], "case_no = hc.sr_no (stale SR number)"
    else:
        r["_sr"], how = None, "unmatched"
    match_method[how] += 1
    if r["_sr"] and hc_by_sr[r["_sr"]]["cnr"] != r["cnr"]:
        match_method["cnr disagrees with matched HC record"] += 1

cc_by_sr = defaultdict(list)
for r in cc:
    cc_by_sr[r["_sr"]].append(r)
for v in cc_by_sr.values():
    v.sort(key=lambda r: (r["_received_at"], int(r["case_id"])))
primary = {sr: v[0] for sr, v in cc_by_sr.items() if sr}

M["identity"] = {
    "hc_rows": len(hc),
    "hc_unique_sr_no": len(hc_by_sr),
    "hc_unique_case_no": len(hc_by_caseno),
    "hc_unique_cnr": len(cnr_groups),
    "hc_cnr_shared_by_multiple_records": sum(1 for v in cnr_groups.values() if len(v) > 1),
    "hc_cnr_sharing_case_type_patterns": dict(Counter(
        "+".join(sorted(x["case_type"] for x in v)) for v in cnr_groups.values() if len(v) > 1).most_common(8)),
    "hc_records_case_no_changed_after_creation(updated_at>created_at)": sum(r["_updated_at"] > r["_created_at"] for r in hc),
    "hc_records_still_SR_numbered": [r["sr_no"] for r in hc if r["case_no"].startswith("SR/")],
    "ccms_rows": len(cc),
    "ccms_unique_case_id": len({r["case_id"] for r in cc}),
    "ccms_unique_cnr": len({r["cnr"] for r in cc}),
    "ccms_unique_case_no": len({r["case_no"] for r in cc}),
    "ccms_match_method": dict(match_method),
    "formula": "CCMS row -> HC record: case_no == hc.case_no, else case_no == hc.sr_no; CNR checked for agreement.",
}

# --------------------------------------------------------------------------- 3. fetch log
RUN_RE = re.compile(r"^(\S+ \S+),\d+ (\w+)\s+(.*)$")
runs, syncs = [], []
cur = None
for line in open(os.path.join(PACK, "logs", "ccms_fetch.log"), encoding="utf-8"):
    m = RUN_RE.match(line.strip())
    if not m:
        continue
    t_utc = datetime.strptime(m.group(1), TS)
    t_ist = t_utc + UTC_TO_IST
    lvl, msg = m.group(2), m.group(3)
    w = re.match(r"fetch start window=\((\S+), (\S+)\]", msg)
    if w:
        cur = {"start_utc": t_utc, "start_ist": t_ist,
               "since": datetime.strptime(w.group(1), "%Y-%m-%dT%H:%M"),
               "until": datetime.strptime(w.group(2), "%Y-%m-%dT%H:%M"),
               "status": None, "fetched": None, "unrouted": None, "error": None}
        runs.append(cur)
        continue
    if msg.startswith("cursor saved") and cur:
        cur["cursor_saved_before_fetch"] = True
        continue
    f = re.match(r"fetched=(\d+) inserted=(\d+) unrouted=(\d+)", msg)
    if f and cur:
        cur.update(status="OK", fetched=int(f.group(1)), inserted=int(f.group(2)), unrouted=int(f.group(3)))
        continue
    if lvl == "ERROR" and cur:
        cur.update(status="FAILED", error=msg.replace("fetch failed: ", ""))
        continue
    s = re.match(r"manual full sync started by user=(\S+)", msg)
    if s:
        syncs.append({"start_ist": t_ist, "user": s.group(1)})
        continue
    d = re.match(r"manual full sync done: checked=(\d+) inserted=(\d+)", msg)
    if d:
        syncs[-1].update(done_ist=t_ist, checked=int(d.group(1)), inserted=int(d.group(2)))

gaps = [(a["until"], b["since"]) for a, b in zip(runs, runs[1:]) if a["until"] != b["since"]]
failed = [r for r in runs if r["status"] == "FAILED"]
skew = Counter(round((r["start_ist"] - r["until"]).total_seconds() / 60) for r in runs)
M["fetch_log"] = {
    "runs": len(runs),
    "runs_ok": sum(r["status"] == "OK" for r in runs),
    "runs_failed": len(failed),
    "runs_without_outcome": sum(r["status"] is None for r in runs),
    "failure_types": dict(Counter(r["error"] for r in failed)),
    "first_window_since": runs[0]["since"].strftime("%Y-%m-%d %H:%M"),
    "last_window_until": runs[-1]["until"].strftime("%Y-%m-%d %H:%M"),
    "window_gaps_or_overlaps": len(gaps),
    "cursor_saved_before_fetch_in_every_run": all(r.get("cursor_saved_before_fetch") for r in runs),
    "fetched_equals_inserted_in_every_ok_run": all(r["fetched"] == r["inserted"] for r in runs if r["status"] == "OK"),
    "sum_fetched_ok_runs": sum(r["fetched"] for r in runs if r["status"] == "OK"),
    "sum_unrouted_ok_runs": sum(r["unrouted"] for r in runs if r["status"] == "OK"),
    "log_clock_vs_window_until_minutes(should be 0 once UTC->IST)": dict(skew.most_common(3)),
    "manual_syncs": [{"start_ist": s["start_ist"].strftime(TS), "checked": s.get("checked"), "inserted": s.get("inserted")} for s in syncs],
    "manual_sync_inserted_total": sum(s.get("inserted", 0) for s in syncs),
    "retries_after_failure": 0,
    "formula": "Parsed every 'fetch start' / 'fetched=' / 'ERROR' / 'manual full sync' line; run time = log time (UTC) + 05:30.",
}
write_rows("fetch_runs_failed.csv", [{
    "run_at_ist": r["start_ist"].strftime(TS), "window_since": r["since"], "window_until": r["until"], "error": r["error"]} for r in failed])


def run_for(t):
    """the run whose window (since, until] contains IST time t (binary search)."""
    lo, hi = 0, len(runs) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        r = runs[mid]
        if t <= r["since"]:
            hi = mid - 1
        elif t > r["until"]:
            lo = mid + 1
        else:
            return r
    return None


# Replay check: what each run should have returned according to the mock's as_of() semantics.
expected = Counter()
for h in hc:
    r = run_for(h["_marked_government_case_at"])
    if r and h["_created_at"] <= r["start_ist"]:
        expected[id(r)] += 1
ok_runs = [r for r in runs if r["status"] == "OK"]
diff = [r["fetched"] - expected[id(r)] for r in ok_runs]
M["fetch_log"]["replay_check"] = {
    "ok_runs_where_log_fetched == replayed_count": sum(d == 0 for d in diff),
    "ok_runs_with_extra_records(resends)": sum(d > 0 for d in diff),
    "ok_runs_with_fewer_records": sum(d < 0 for d in diff),
    "extra_records_total": sum(d for d in diff if d > 0),
    "formula": "replayed_count(run) = #HC records with since < marked_government_case_at <= until AND created_at <= run time (IST)",
}

# --------------------------------------------------------------------------- 4. per-record ingestion classification
ing_rows = []
cls = Counter()
for h in hc:
    sr = h["sr_no"]
    r = run_for(h["_marked_government_case_at"])
    rows = cc_by_sr.get(sr, [])
    first = rows[0] if rows else None
    if r is None:
        fate = "outside logged windows"
    elif r["status"] == "FAILED":
        fate = "run FAILED; cursor already advanced -> window never retried"
    elif h["_created_at"] > r["start_ist"]:
        # the run fires a few seconds after `until`; the middleware answers as of request time
        fate = "record created in middleware after its window closed (mark time back-dated) -> invisible to watermark"
    else:
        fate = "returned by its run"
    vias = sorted({x["received_via"] for x in rows})
    if not rows:
        outcome = "MISSING from CCMS"
    elif "AUTO_FETCH" in vias:
        outcome = "AUTO_FETCH"
    else:
        outcome = "MANUAL_SYNC only"
    avail = h["_created_at"]
    lag = hours(avail, first["_received_at"]) if first else None
    late = lag is not None and lag > hours(datetime(2000, 1, 1), datetime(2000, 1, 1) + FETCH_INTERVAL + LATE_TOLERANCE)
    cls[(fate, outcome)] += 1
    ing_rows.append({
        "sr_no": sr, "case_no": h["case_no"], "cnr": h["cnr"], "court": h["court"], "case_type": h["case_type"],
        "marked_government_case_at": h["marked_government_case_at"], "created_at": h["created_at"],
        "mark_to_create_minutes": round((h["_created_at"] - h["_marked_government_case_at"]).total_seconds() / 60, 1),
        "window": "(%s, %s]" % (r["since"], r["until"]) if r else "",
        "run_status": r["status"] if r else "", "run_error": (r or {}).get("error") or "",
        "fetch_fate": fate, "ccms_outcome": outcome, "ccms_rows": len(rows),
        "first_received_at": first["received_at"] if first else "",
        "available_to_received_hours": round(lag, 2) if lag is not None else "",
        "late_gt_2h05": late, "first_hearing_date": h["_hearing"].isoformat(),
        "received_after_hearing": bool(first and first["_received_at"].date() > h["_hearing"]),
        "missing_and_hearing_passed": bool(not rows and h["_hearing"] < SNAPSHOT.date()),
    })
write_rows("hc_ingestion_classification.csv", ing_rows)
missing = [x for x in ing_rows if x["ccms_outcome"] == "MISSING from CCMS"]
write_rows("missing_from_ccms.csv", missing)

after_last_sync = [x for x in missing if ts(x["created_at"]) > syncs[-1]["start_ist"]]
lags = [x["available_to_received_hours"] for x in ing_rows if x["available_to_received_hours"] != ""]
mtc = [x["mark_to_create_minutes"] for x in ing_rows]
M["ingestion"] = {
    "total_unique_hc_cases(sr_no)": len(hc),
    "hc_cases_present_in_ccms": len(hc) - len(missing),
    "missing_from_ccms": len(missing),
    "missing_by_reason": dict(Counter(x["fetch_fate"] for x in missing)),
    "missing_with_hearing_already_passed": sum(x["missing_and_hearing_passed"] for x in missing),
    "missing_created_after_last_manual_sync(2026-11-20)": len(after_last_sync),
    "fate_vs_outcome": {"%s | %s" % k: v for k, v in sorted(cls.items(), key=lambda kv: -kv[1])},
    "records_auto_fetch_could_never_see(created_after_window_close)": sum(
        x["fetch_fate"].startswith("record created") for x in ing_rows),
    "records_in_failed_windows": sum(x["fetch_fate"].startswith("run FAILED") for x in ing_rows),
    "recovered_only_by_manual_sync": sum(x["ccms_outcome"] == "MANUAL_SYNC only" for x in ing_rows),
    "late_cases(available_to_first_received > 2h05m)": sum(x["late_gt_2h05"] is True for x in ing_rows),
    "received_after_first_hearing_date": sum(x["received_after_hearing"] for x in ing_rows),
    "available_to_first_received": stats(lags),
    "available_to_first_received_late_only": stats([l for l in lags if l > 2 + 5 / 60]),
    "mark_to_middleware_create_minutes": stats(mtc, "minutes"),
    "mark_to_create_over_60min": sum(m > 60 for m in mtc),
    "formula": {
        "missing": "HC sr_no with no CCMS row (CCMS matched by case_no or stale SR number)",
        "available_to_first_received": "min(ccms.received_at per HC record) - hc.created_at",
        "late": "available_to_first_received > 2h + 5min (one fetch interval + firing tolerance)",
        "invisible_to_watermark": "hc.created_at > until of the logged run whose window contains marked_government_case_at",
    },
}

# --------------------------------------------------------------------------- 5. duplicates
dup_groups = {sr: v for sr, v in cc_by_sr.items() if sr and len(v) > 1}
dup_rows, dup_cause = [], Counter()
for sr, v in dup_groups.items():
    sig = tuple(sorted((x["received_via"], x["case_no"].startswith("SR/")) for x in v))
    has_sr = any(s for _, s in sig)
    vias = [s for s, _ in sig]
    if has_sr and "MANUAL_SYNC" in vias:
        cause = "SR-numbered row + regular-numbered row (manual sync matched on case_no)"
    elif vias.count("AUTO_FETCH") >= 2 and "MANUAL_SYNC" not in vias:
        cause = "AUTO_FETCH twice (middleware re-send; fetch job has no upsert)"
    elif "MANUAL_SYNC" in vias and "AUTO_FETCH" in vias:
        auto_first = min(x["_received_at"] for x in v if x["received_via"] == "AUTO_FETCH")
        man_first = min(x["_received_at"] for x in v if x["received_via"] == "MANUAL_SYNC")
        cause = ("MANUAL_SYNC before AUTO_FETCH (auto job inserts blindly)" if man_first < auto_first
                 else "AUTO_FETCH and MANUAL_SYNC ran concurrently (race; no lock / unique key)")
    else:
        cause = "other: " + str(sig)
    dup_cause[cause] += 1
    asos = sorted({x["aso_user_id"] for x in v if x["aso_user_id"]})
    for x in v:
        dup_rows.append({"sr_no": sr, "case_id": x["case_id"], "case_no": x["case_no"], "cnr": x["cnr"],
                         "received_at": x["received_at"], "received_via": x["received_via"],
                         "routed_department": x["routed_department"], "aso_user_id": x["aso_user_id"],
                         "sent_for_vetting_at": x["sent_for_vetting_at"], "ca_filed_at": x["ca_filed_at"],
                         "cause": cause, "conflicting_asos": len(asos) > 1})
write_rows("duplicate_ccms_rows.csv", dup_rows)
conflict_groups = [v for v in dup_groups.values() if len({x["aso_user_id"] for x in v if x["aso_user_id"]}) > 1]
double_drafted = [v for v in dup_groups.values() if sum(1 for x in v if x["sent_for_vetting_at"]) > 1]
double_filed = [v for v in dup_groups.values() if sum(1 for x in v if x["ca_filed_at"]) > 1]
M["duplicates"] = {
    "duplicate_groups(HC records with >1 CCMS row)": len(dup_groups),
    "duplicate_extra_rows": sum(len(v) - 1 for v in dup_groups.values()),
    "group_size_distribution": dict(Counter(len(v) for v in dup_groups.values())),
    "by_cause": dict(dup_cause),
    "groups_with_conflicting_aso_assignment": len(conflict_groups),
    "groups_with_different_routed_department": sum(1 for v in dup_groups.values() if len({x["routed_department"] for x in v}) > 1),
    "groups_drafted_twice(sent_for_vetting on >1 row)": len(double_drafted),
    "groups_ca_filed_on_>1_row": len(double_filed),
    "same_case_no_rows_in_ccms": sum(c - 1 for c in Counter(r["case_no"] for r in cc).values() if c > 1),
    "formula": "group CCMS rows by resolved HC sr_no; duplicate = group size > 1",
}

# --------------------------------------------------------------------------- 6. field-level defects
hd_rows, tr_rows, sr_rows = [], [], []
for x in cc:
    if not x["_sr"]:
        continue
    h = hc_by_sr[x["_sr"]]
    correct = h["_hearing"].isoformat()
    if x["first_hearing_date"] != correct:
        hd_rows.append({"case_id": x["case_id"], "case_no": x["case_no"], "hc_first_hearing_date(dd/mm/yyyy)": h["first_hearing_date"],
                        "correct_iso": correct, "ccms_first_hearing_date": x["first_hearing_date"],
                        "vendor_parse_reproduces_ccms": vendor_parse_hearing_date(h["first_hearing_date"]) == x["first_hearing_date"]})
    if x["petitioner_name"] != h["petitioner_name"]:
        tr_rows.append({"case_id": x["case_id"], "case_no": x["case_no"], "hc_petitioner": h["petitioner_name"],
                        "ccms_petitioner": x["petitioner_name"],
                        "vendor_sanitize_reproduces": vendor_sanitize(h["petitioner_name"]) == x["petitioner_name"],
                        "non_ascii": any(ord(ch) > 127 for ch in h["petitioner_name"])})
    if x["case_no"].startswith("SR/") and not h["case_no"].startswith("SR/"):
        sr_rows.append({"case_id": x["case_id"], "ccms_case_no": x["case_no"], "current_hc_case_no": h["case_no"],
                        "hc_updated_at": h["updated_at"], "received_at": x["received_at"]})
write_rows("wrong_hearing_dates.csv", hd_rows)
# when did the parser regress? ambiguous (dd<=12, dd!=mm) dates: last correct vs first wrong received_at
amb_ok, amb_bad = [], []
for x in cc:
    f = hc_by_sr[x["_sr"]]["first_hearing_date"]
    if int(f[:2]) <= 12 and f[:2] != f[3:5]:
        (amb_ok if x["first_hearing_date"] == ddmmyyyy(f).isoformat() else amb_bad).append(x["_received_at"])
HEARING_REGRESSION = {
    "ambiguous_rows_correct": len(amb_ok), "ambiguous_rows_wrong": len(amb_bad),
    "last_correct_received_at": max(amb_ok).strftime(TS) if amb_ok else None,
    "first_wrong_received_at": min(amb_bad).strftime(TS) if amb_bad else None,
}
write_rows("truncated_petitioner_names.csv", tr_rows)
write_rows("stale_sr_case_numbers.csv", sr_rows)
ambiguous_dates = sum(1 for h in hc if int(h["first_hearing_date"][:2]) <= 12 and h["first_hearing_date"][:2] != h["first_hearing_date"][3:5])
M["field_defects"] = {
    "ccms_rows_wrong_first_hearing_date": len(hd_rows),
    "of_which_reproduced_by_vendor_mm_dd_first_parse": sum(r["vendor_parse_reproduces_ccms"] for r in hd_rows),
    "wrong_hearing_date_rows_still_open(no ca_filed, hearing per HC >= snapshot)": sum(
        1 for r in hd_rows if r["correct_iso"] >= SNAPSHOT.date().isoformat()),
    "hc_dates_ambiguous_dd_le_12_and_dd_ne_mm": ambiguous_dates,
    "hearing_date_parser_regression": HEARING_REGRESSION,
    "ccms_rows_truncated_petitioner": len(tr_rows),
    "of_which_reproduced_by_vendor_30_byte_utf8_cut": sum(r["vendor_sanitize_reproduces"] for r in tr_rows),
    "of_which_tamil_or_non_ascii": sum(r["non_ascii"] for r in tr_rows),
    "ccms_rows_with_stale_SR_case_no": len(sr_rows),
    "ccms_rows_cnr_shared_with_other_hc_records": sum(1 for x in cc if len(cnr_groups[x["cnr"]]) > 1),
    "formula": {
        "wrong_hearing_date": "ccms.first_hearing_date != strptime(hc.first_hearing_date,'%d/%m/%Y')",
        "truncated": "ccms.petitioner_name != hc.petitioner_name; reproduced via utf8[:30].decode(ignore)",
        "stale_sr": "ccms.case_no starts 'SR/' while hc.case_no is regular",
    },
}

# --------------------------------------------------------------------------- 7. routing
route_rows = []
cat_unrouted = Counter()
vendor_vs_ccms = Counter()
for x in cc:
    vr = vendor_route(x["respondents"])
    if vr is None:
        cat_unrouted[r1_category(x["respondents"]).split(":")[0]] += 1
    if x["routed_by"] == "AUTO":
        vendor_vs_ccms["AUTO rows: vendor_route == routed_department" if vr == x["routed_department"] else "AUTO rows: mismatch"] += 1
    elif x["routed_by"] == "CCMS_CELL":
        vendor_vs_ccms["CCMS_CELL rows: vendor_route None" if vr is None else "CCMS_CELL rows: vendor_route would have routed"] += 1
    else:
        vendor_vs_ccms["NOT DECIDED rows: vendor_route None" if vr is None else "NOT DECIDED rows: vendor_route would have routed"] += 1
    if vr is None:
        route_rows.append({"case_id": x["case_id"], "case_no": x["case_no"], "routed_by": x["routed_by"] or "NOT_DECIDED",
                           "routed_department": x["routed_department"], "r1": x["respondents"].split(";")[0],
                           "category": r1_category(x["respondents"])})
write_rows("unrouted_by_vendor_rule.csv", route_rows)

alias = Counter(r["category"].split(": ", 1)[1] for r in route_rows if "not in master" in r["category"])
fieldcat = Counter(r["category"] for r in route_rows if r["category"].startswith("R-1 field"))
cell_delay = [hours(x["_received_at"], x["_routed_at"]) / 24 for x in cc if x["routed_by"] == "CCMS_CELL" and x["_routed_at"]]
not_decided = [x for x in cc if not x["routed_department"]]
nd_open_age = [hours(x["_received_at"], SNAPSHOT) / 24 for x in not_decided]
rej = [x for x in cc if x["_rejected_by_section_at"]]
rej_open = [x for x in rej if not x["_reassigned_at"]]
rej_wait = [hours(x["_rejected_by_section_at"], x["_reassigned_at"]) / 24 for x in rej if x["_reassigned_at"]]
rej_by = Counter(x["routed_by"] or "NOT_DECIDED" for x in rej)
write_rows("not_decided_cases.csv", [{"case_id": x["case_id"], "case_no": x["case_no"], "received_at": x["received_at"],
                                      "received_via": x["received_via"], "r1": x["respondents"].split(";")[0],
                                      "category": r1_category(x["respondents"]),
                                      "hc_first_hearing": hc_by_sr[x["_sr"]]["_hearing"].isoformat() if x["_sr"] else ""}
                                     for x in not_decided])
write_rows("rejected_not_reassigned.csv", [{"case_id": x["case_id"], "case_no": x["case_no"], "routed_department": x["routed_department"],
                                            "routed_by": x["routed_by"], "aso_user_id": x["aso_user_id"],
                                            "rejected_by_section_at": x["rejected_by_section_at"],
                                            "days_waiting_at_snapshot": round(hours(x["_rejected_by_section_at"], SNAPSHOT) / 24, 1)}
                                           for x in rej_open])
# HC-side unrouted rate per vendor rule (all HC records, not only those in CCMS)
hc_unrouted = sum(1 for h in hc if vendor_route(h["respondents"]) is None)
M["routing"] = {
    "vendor_rule_unrouted_hc_records": hc_unrouted,
    "vendor_rule_unrouted_share_pct": round(100 * hc_unrouted / len(hc), 1),
    "ccms_routed_by": dict(Counter(x["routed_by"] or "NOT_DECIDED" for x in cc)),
    "vendor_rule_replay_vs_ccms": dict(vendor_vs_ccms),
    "unrouted_ccms_rows_by_r1_category": dict(cat_unrouted),
    "unrouted_secretariat_aliases(R-1 names not in master)": dict(alias.most_common()),
    "unrouted_field_offices": dict(fieldcat.most_common()),
    "ccms_cell_manual_routing_delay_days": stats(cell_delay, "days"),
    "not_decided_open_cases": len(not_decided),
    "not_decided_age_days_at_snapshot": stats(nd_open_age, "days"),
    "not_decided_with_hc_hearing_before_snapshot": sum(1 for x in not_decided if x["_sr"] and hc_by_sr[x["_sr"]]["_hearing"] < SNAPSHOT.date()),
    "section_rejections": len(rej),
    "section_rejections_by_routing_source": dict(rej_by),
    "section_rejection_rate_pct_by_routing_source": {
        k: round(100 * rej_by.get(k, 0) / v, 1) for k, v in Counter(x["routed_by"] or "NOT_DECIDED" for x in cc).items()},
    "rejected_never_reassigned": len(rej_open),
    "rejected_to_reassigned_days": stats(rej_wait, "days"),
    "formula": {
        "vendor_rule": "regex 'Government,\\s*(.+?)\\s+Department,' on R-1, exact match against departments.txt",
        "ccms_cell_delay": "routed_at - received_at where routed_by = CCMS_CELL",
        "not_decided": "routed_department empty",
        "rejected_never_reassigned": "rejected_by_section_at set and reassigned_at empty",
    },
}

# --------------------------------------------------------------------------- 8. stage delays (primary row per HC case)
def stage(rows, a, b, unit_days=True):
    vals, miss_b, neg = [], 0, 0
    for x in rows:
        ta, tb = x.get("_" + a), x.get("_" + b)
        if ta is None:
            continue
        if tb is None:
            miss_b += 1
            continue
        d = hours(ta, tb)
        if d < 0:
            neg += 1
        vals.append(d / 24 if unit_days else d)
    s = stats(vals, "days" if unit_days else "hours")
    s.update({"from": a, "to": b, "rows_with_from_but_missing_to": miss_b, "negative_durations": neg})
    return s


prim_rows = list(primary.values())
hc_stage = {}
for a, b in [("efiled_at", "registered_sr_at"), ("registered_sr_at", "cnr_issued_at"),
             ("cnr_issued_at", "marked_government_case_at"), ("marked_government_case_at", "created_at")]:
    for court in ("Madras", "Madurai Bench", None):
        rows = [h for h in hc if court is None or h["court"] == court]
        key = "%s -> %s [%s]" % (a, b, court or "all")
        hc_stage[key] = stage(rows, a, b, unit_days=(b != "created_at"))
# join HC created_at onto primary rows for cross-system stage
for x in prim_rows:
    h = hc_by_sr[x["_sr"]]
    x["_hc_created_at"] = h["_created_at"]
    x["_efiled_at"] = h["_efiled_at"]
    x["_hearing_dt"] = datetime.combine(h["_hearing"], datetime.min.time())
ccms_stage = {}
for a, b in [("hc_created_at", "received_at"), ("received_at", "routed_at"), ("routed_at", "admin_actioned_at"),
             ("aso_assigned_at", "aso_first_viewed_at"), ("aso_first_viewed_at", "sent_for_vetting_at"),
             ("sent_for_vetting_at", "vetted_at"), ("sent_for_vetting_at", "lo_returned_at"),
             ("vetted_at", "secretary_approved_at"), ("secretary_approved_at", "ca_filed_at"),
             ("efiled_at", "received_at"), ("received_at", "ca_filed_at"), ("efiled_at", "aso_first_viewed_at")]:
    ccms_stage["%s -> %s" % (a, b)] = stage(prim_rows, a, b)

# counter affidavit timeliness
ca_rows = [x for x in prim_rows if x["ca_due_date"]]
filed = [x for x in ca_rows if x["_ca_filed_at"]]
late_filed = [x for x in filed if x["_ca_filed_at"].date().isoformat() > x["ca_due_date"]]
open_ca = [x for x in ca_rows if not x["_ca_filed_at"]]
overdue_open = [x for x in open_ca if x["ca_due_date"] < SNAPSHOT.date().isoformat()]
recv_after_hearing = [x for x in prim_rows if x["_received_at"] > x["_hearing_dt"] + timedelta(days=1)]
first_view_after_hearing = [x for x in prim_rows if x["_aso_first_viewed_at"] and x["_aso_first_viewed_at"] > x["_hearing_dt"] + timedelta(days=1)]
M["stage_delays"] = {
    "high_court_side": hc_stage,
    "ccms_side(primary row per HC case)": ccms_stage,
    "counter_affidavit": {
        "cases_with_ca_due_date": len(ca_rows),
        "ca_filed": len(filed),
        "ca_filed_after_due_date": len(late_filed),
        "ca_filed_late_pct": round(100 * len(late_filed) / len(filed), 1) if filed else None,
        "ca_days_late(filed - due, late only)": stats([(x["_ca_filed_at"].date() - datetime.strptime(x["ca_due_date"], "%Y-%m-%d").date()).days for x in late_filed], "days"),
        "ca_not_filed": len(open_ca),
        "ca_not_filed_and_overdue_at_snapshot": len(overdue_open),
        "wmp_rows_without_due_date(expected)": sum(1 for x in prim_rows if not x["ca_due_date"] and x["case_type"] == "WMP"),
        "non_wmp_rows_without_due_date": sum(1 for x in prim_rows if not x["ca_due_date"] and x["case_type"] != "WMP"),
    },
    "received_in_ccms_after_first_hearing(HC date)": len(recv_after_hearing),
    "aso_first_view_after_first_hearing(HC date)": len(first_view_after_hearing),
    "paper_steps_not_recorded": ["Under Secretary review (inside aso_first_viewed -> sent_for_vetting)",
                                 "Law Department review (inside vetted -> secretary_approved)"],
    "formula": "stage = later_ts - earlier_ts on the earliest-received CCMS row per HC case; only rows with both timestamps; days",
}

# --------------------------------------------------------------------------- 9. officer activity
user_by_id = {u["user_id"]: u for u in users}
lg_by_user = defaultdict(list)
for l in logins:
    lg_by_user[l["user_id"]].append(ts(l["login_at"]))
for v in lg_by_user.values():
    v.sort()
interval_by_role = defaultdict(list)
days_active_by_role = defaultdict(list)
for uid, v in lg_by_user.items():
    role = user_by_id[uid]["role"]
    days = sorted({t.date() for t in v})
    interval_by_role[role].extend((b - a).days for a, b in zip(days, days[1:]))
    span_weeks = max(1, ((days[-1] - days[0]).days + 1) / 7)
    days_active_by_role[role].append(len(days) / span_weeks)
# aso_first_viewed_at == first login of that ASO after assignment?
fv_checked = fv_match = fv_nologin = 0
for x in cc:
    if x["_aso_assigned_at"] and x["_aso_first_viewed_at"] and x["aso_user_id"] in lg_by_user:
        fv_checked += 1
        nxt = next((t for t in lg_by_user[x["aso_user_id"]] if t >= x["_aso_assigned_at"]), None)
        if nxt is None:
            fv_nologin += 1
        elif abs((nxt - x["_aso_first_viewed_at"]).total_seconds()) <= 60:
            fv_match += 1
asos_never_logged = [u["user_id"] for u in users if u["user_id"] not in lg_by_user]
M["officer_activity"] = {
    "users_by_role": dict(Counter(u["role"] for u in users)),
    "departments_with_users": len({u["department"] for u in users if u["role"] != "CCMS_CELL"}),
    "logins_total": len(logins),
    "logins_by_role": {k: sum(len(lg_by_user[u["user_id"]]) for u in users if u["role"] == k) for k in Counter(u["role"] for u in users)},
    "days_between_login_days_by_role": {k: stats(v, "days") for k, v in interval_by_role.items()},
    "active_days_per_week_per_user_by_role": {k: stats(v, "days/week") for k, v in days_active_by_role.items()},
    "users_never_logged_in": asos_never_logged,
    "aso_first_viewed_at_equals_next_login_of_that_aso(±60s)": {"checked": fv_checked, "match": fv_match, "no_login_after_assignment": fv_nologin},
    "formula": "per user: sorted distinct login dates; gap = consecutive date difference; first_view check = next login >= aso_assigned_at",
}

# --------------------------------------------------------------------------- 10. WhatsApp gateway
WA_RE = re.compile(r"^(\S+ \S+) template=(\S+) to=(\S+) status=(\S+)")
wa = [WA_RE.match(l.strip()).groups() for l in open(os.path.join(PACK, "logs", "whatsapp_gateway.log"), encoding="utf-8") if l.strip()]
mask = lambda m: m[:2] + "XXXX" + m[-2:]
by_mask = defaultdict(list)
for u in users:
    by_mask[mask(u["mobile_whatsapp"])].append(u["user_id"])
otp_to_login = []
for t, tpl, to, st in wa:
    t = ts(t)
    best = None
    for uid in by_mask.get(to, []):
        for l in lg_by_user[uid]:
            d = (l - t).total_seconds()
            if best is None or abs(d) < abs(best):
                best = d
    otp_to_login.append(best)
M["whatsapp"] = {
    "messages_total": len(wa),
    "by_template": dict(Counter(w[1] for w in wa)),
    "by_status": dict(Counter(w[3] for w in wa)),
    "delivery_failures": sum(1 for w in wa if w[3] != "DELIVERED"),
    "case_notification_messages": sum(1 for w in wa if w[1] != "CCMS_LOGIN_OTP"),
    "recipients_resolvable_to_a_user(masked xxXXXXyy)": sum(1 for w in wa if w[2] in by_mask),
    "masked_numbers_shared_by_>1_user": sum(1 for v in by_mask.values() if len(v) > 1),
    "users_with_whatsapp_number": sum(1 for u in users if u["mobile_whatsapp"].strip()),
    "otp_followed_by_login_within_10min": sum(1 for d in otp_to_login if d is not None and 0 <= d <= 600),
    "otp_to_login_seconds": stats([d for d in otp_to_login if d is not None], "seconds"),
    "logins_vs_otps": {"logins": len(logins), "otps": len(wa)},
    "formula": "parsed every gateway line; recipient matched to users by first2+XXXX+last2 of mobile_whatsapp",
}

# --------------------------------------------------------------------------- 11. distribution / pending
snap = SNAPSHOT


def status_of(x):
    if x["_ca_filed_at"]:
        return "5 CA filed"
    if not x["routed_department"]:
        return "0 Not decided (unrouted)"
    if x["_rejected_by_section_at"] and not x["_reassigned_at"]:
        return "1b Rejected by section, awaiting admin"
    if not x["_admin_actioned_at"]:
        return "1 With department admin"
    if not x["_sent_for_vetting_at"]:
        return "2 With ASO (drafting)"
    if not x["_vetted_at"]:
        return "3 With law officer"
    if not x["_secretary_approved_at"]:
        return "4a Vetted, awaiting Secretary"
    return "4b Approved, awaiting filing"


dept_dist = defaultdict(Counter)
for x in prim_rows:
    dept_dist[x["routed_department"] or "(Not decided)"][status_of(x)] += 1
assigned_never_viewed = [x for x in prim_rows if x["_aso_assigned_at"] and not x["_aso_first_viewed_at"] and not x["_ca_filed_at"]]
M["distribution"] = {
    "status_primary_rows": dict(sorted(Counter(status_of(x) for x in prim_rows).items())),
    "status_all_ccms_rows": dict(sorted(Counter(status_of(x) for x in cc).items())),
    "pending(not CA filed, primary rows)": sum(1 for x in prim_rows if not x["_ca_filed_at"]),
    "unassigned_to_aso(primary rows, no aso_user_id)": sum(1 for x in prim_rows if not x["aso_user_id"]),
    "assigned_but_never_viewed(open)": len(assigned_never_viewed),
    "by_department": {d: dict(c, total=sum(c.values())) for d, c in sorted(dept_dist.items(), key=lambda kv: -sum(kv[1].values()))},
    "by_court_hc": dict(Counter(h["court"] for h in hc)),
    "by_case_type_hc": dict(Counter(h["case_type"] for h in hc)),
    "departments_in_master": len(DEPARTMENTS),
    "departments_csv_equals_departments_txt": [d["department"] for d in depts] == DEPARTMENTS,
    "formula": "status derived from the latest non-empty workflow timestamp on the primary (earliest) CCMS row per HC case",
}

# --------------------------------------------------------------------------- 12. Senthil case timeline
h = hc_by_caseno[SENTHIL_CASE]
rows = cc_by_sr[h["sr_no"]]
c = rows[0]
win = run_for(h["_marked_government_case_at"])
nxt = runs[runs.index(win) + 1]
nxt2 = runs[runs.index(win) + 2]
sync = next(s for s in syncs if s["start_ist"] <= c["_received_at"] <= s["done_ist"] + timedelta(minutes=1))
public_users = [u for u in users if u["department"] == "Public"]
pub_logins_after = {u["user_id"]: [t.strftime(TS) for t in lg_by_user[u["user_id"]] if t >= c["_received_at"]] for u in public_users}
wa_public = [w for w in wa if any(uid in [u["user_id"] for u in public_users] for uid in by_mask.get(w[2], [])) and ts(w[0]) >= c["_received_at"]]
U = "UNKNOWN - not in dataset"


def ev(when, event, source, detail, status="CONFIRMED"):
    return {"timestamp_ist": when, "event": event, "status": status, "source": source, "detail": detail}


timeline = [
    ev(h["efiled_at"], "E-filed by petitioner", "hc_middleware_cases.csv:efiled_at",
       "Petitioner %s; R-1 '%s'" % (h["petitioner_name"], h["respondents"].split(";")[0])),
    ev(h["registered_sr_at"], "Registry SR number issued", "hc_middleware_cases.csv:registered_sr_at", h["sr_no"]),
    ev(h["cnr_issued_at"], "CNR issued", "hc_middleware_cases.csv:cnr_issued_at", h["cnr"]),
    ev(h["marked_government_case_at"], "Marked as government case (time recorded by Registry)",
       "hc_middleware_cases.csv:marked_government_case_at",
       "%.1f days after CNR. This is the field the fetch job filters on." % (hours(h["_cnr_issued_at"], h["_marked_government_case_at"]) / 24)),
    ev(win["start_ist"].strftime(TS), "Fetch run for window (%s, %s] - SUCCEEDED, case NOT returned" % (win["since"], win["until"]),
       "ccms_fetch.log (UTC %s)" % win["start_utc"].strftime(TS),
       "fetched=%s unrouted=%s. Case's mark time falls in this window but the middleware record did not exist yet "
       "(created_at %s > run time %s), so the API could not return it." % (win["fetched"], win["unrouted"], h["created_at"], win["start_ist"].strftime(TS))),
    ev(h["created_at"], "Record first stored in HC middleware (available to CCMS)", "hc_middleware_cases.csv:created_at",
       "%d min after the recorded mark time; already behind the watermark (last_fetched=%s)." % (
           (h["_created_at"] - h["_marked_government_case_at"]).total_seconds() // 60, win["until"])),
    ev(nxt["start_ist"].strftime(TS), "Fetch run for window (%s, %s] - %s" % (nxt["since"], nxt["until"], nxt["status"]),
       "ccms_fetch.log (UTC %s)" % nxt["start_utc"].strftime(TS),
       "error=%s. Irrelevant to this case: its mark time (15:52) is before this window's start, so even a successful run would not return it." % nxt["error"]),
    ev(nxt2["start_ist"].strftime(TS), "Fetch run for window (%s, %s] - %s" % (nxt2["since"], nxt2["until"], nxt2["status"]),
       "ccms_fetch.log (UTC %s)" % nxt2["start_utc"].strftime(TS),
       "error=%s. Same - window does not cover the case. This is the 'error on the evening of 12 Nov' the CCMS cell cited (T-101)." % nxt2["error"]),
    ev(c["received_at"], "Ingested into CCMS by MANUAL full sync (8 days after middleware availability)",
       "ccms_cases.csv:received_at/received_via; ccms_fetch.log manual sync %s IST" % sync["start_ist"].strftime(TS),
       "case_id %s, received_via=%s; sync checked=%s inserted=%s. Delay from availability: %.1f days." % (
           c["case_id"], c["received_via"], sync["checked"], sync["inserted"], hours(h["_created_at"], c["_received_at"]) / 24)),
    ev(c["received_at"], "Department routing FAILED -> 'Not Decided'", "ccms_cases.csv:routed_department empty; code/ccms_fetch.py:route()",
       "R-1 reads 'Public (Services.B) Dept.' - vendor regex needs 'Government, <X> Department,' so it returns None "
       "(replay: vendor_route=%r). routed_by/routed_at empty at snapshot." % vendor_route(h["respondents"])),
    ev(None, "Routed to Public Department", "ccms_cases.csv:routed_at", "Never happened before snapshot - still Not Decided.", "NOT DONE"),
    ev(None, "Nodal officer approval / ASO assignment", "ccms_cases.csv:admin_actioned_at, aso_user_id",
       "Empty. Public dept nodal officer is %s; not possible while unrouted." % ", ".join(u["user_id"] for u in public_users if u["role"] == "DEPT_ADMIN"), "NOT DONE"),
    ev(None, "Case notification (WhatsApp/SMS/email) to department", "logs/whatsapp_gateway.log",
       "No non-OTP template exists in the gateway log at all; %d OTP messages to Public-dept numbers after ingestion, none about the case." % len(wa_public), "NOT DONE"),
    ev("2026-11-24 08:00", "Mr. Senthil learns of case by phone from GP office", "people/conversations.md #1",
       "'I got the call at eight this morning' (time as stated by him).", "REPORTED"),
    ev("2026-11-24 08:40:00", "Help-desk ticket T-101 raised", "tickets/helpdesk_tickets.md T-101", "Listed 25 Nov 10:30, Court 39 (per GP office)."),
    ev(h["_hearing"].isoformat(), "First hearing", "hc_middleware_cases.csv:first_hearing_date=%s; ccms_cases.csv=%s" % (
        h["first_hearing_date"], c["first_hearing_date"]), "CCMS hearing date is correct here (day 25 > 12, so mm/dd parse fails and dd/mm is used). CA due %s." % c["ca_due_date"]),
]
facts = {
    "case_no": SENTHIL_CASE, "sr_no": h["sr_no"], "cnr": h["cnr"], "court": h["court"], "case_type": h["case_type"],
    "petitioner": h["petitioner_name"], "respondents": h["respondents"].split("; "),
    "ccms_case_id": c["case_id"], "ccms_rows": len(rows), "ccms_received_via": c["received_via"],
    "ccms_routed_department": c["routed_department"] or None, "ccms_aso_user_id": c["aso_user_id"] or None,
    "ccms_first_hearing_date": c["first_hearing_date"], "ca_due_date": c["ca_due_date"],
    "public_department_users": [{"user_id": u["user_id"], "role": u["role"]} for u in public_users],
    "public_users_logins_after_ingestion": pub_logins_after,
    "senthil_in_ccms_users": False,
}
failures = [
    {"n": 1, "type": "CONFIRMED", "where": "High Court Registry / middleware",
     "what": "Mark time (15:52:10) recorded 15 min before the record was stored in the middleware (16:07:11) - back-dated relative to the 16:00 fetch."},
    {"n": 2, "type": "CONFIRMED", "where": "ccms_fetch.py watermark",
     "what": "Job selects by marked_government_case_at and advances the cursor to 'now'; any record that appears later with an older mark time is skipped forever. Root cause of the miss."},
    {"n": 3, "type": "CONFIRMED (not causal for this case)", "where": "ccms_fetch.py failure handling",
     "what": "Two evening runs failed (timeout 18:00, 503 20:00) with cursor saved first - those windows were lost, but they did not contain this case. The CCMS cell's explanation in T-101 is wrong."},
    {"n": 4, "type": "CONFIRMED", "where": "Recovery process",
     "what": "Only recovery was the monthly manual full sync, 8 days later (20 Nov 11:25), 5 days before the hearing."},
    {"n": 5, "type": "CONFIRMED", "where": "ccms_fetch.py route()",
     "what": "R-1 'Public (Services.B) Dept.' not matched -> Not Decided; no CCMS-cell routing in the 4 days to snapshot."},
    {"n": 6, "type": "CONFIRMED", "where": "Notification",
     "what": "CCMS never sends case notifications; WhatsApp gateway is used only for login OTP."},
    {"n": 7, "type": "CONFIRMED", "where": "Monitoring",
     "what": "No reconciliation/alert flagged an unrouted case with hearing in < 7 days."},
]
json.dump({"facts": facts, "timeline": timeline, "failures_in_order": failures,
           "unknowns": [
               "Exact time the Registry clerk ticked 'government case' vs. clicked save (only one mark timestamp exists).",
               "Whether Mr. Senthil personally holds a CCMS account - he is not in ccms_users.csv (only Public dept nodal officer U1133 and ASOs U1134-U1138).",
               "Court hall / time of listing (only from the ticket: 10:30, Court 39).",
               "Whether the GP office received the case through any other channel before 24 Nov.",
           ]},
          open(os.path.join(OUT, "senthil_case_timeline.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False)

M["senthil_case"] = {"see": "analysis/senthil_case_timeline.json", "ccms_case_id": c["case_id"],
                     "available_to_received_days": round(hours(h["_created_at"], c["_received_at"]) / 24, 2),
                     "received_to_hearing_days": (h["_hearing"] - c["_received_at"].date()).days,
                     "routed": bool(c["routed_department"]), "notified": False}

# --------------------------------------------------------------------------- 13. ticket cross-checks
def tk(case_no):
    hh = hc_by_caseno.get(case_no)
    rr = cc_by_sr.get(hh["sr_no"], []) if hh else []
    return hh, rr


tickets = {}
hh, rr = tk("CONT P/1864/2026")
tickets["T-102 CONT P/1864/2026"] = {"ccms_rows": [(r["case_id"], r["received_via"], r["received_at"], r["aso_user_id"]) for r in rr],
                                    "finding": "CONFIRMED duplicate: manual sync inserted it at 11:20, then the 12:00 auto run inserted it again; admin assigned each row to a different ASO."}
hh, rr = tk("WP/35839/2026")
tickets["T-103 WP/35839/2026"] = {"hc": hh["petitioner_name"], "ccms": rr[0]["petitioner_name"],
                                 "finding": "CONFIRMED: sanitize() cuts UTF-8 at 30 bytes; Tamil = 3 bytes/char."}
hh, rr = tk("WP/31885/2026")
tickets["T-104 WP/31885/2026"] = {"hc": hh["first_hearing_date"], "ccms": rr[0]["first_hearing_date"],
                                 "finding": "CONFIRMED: parse_hearing_date tries %%m/%%d/%%Y first; 02/12 read as Feb 12. %d rows affected." % len(hd_rows)}
hh, rr = tk("WP/41118/2026")
tickets["T-105 WP/41118/2026"] = {"r1": hh["respondents"].split(";")[0], "ccms_routed": rr[0]["routed_department"] or "NOT DECIDED",
                                 "finding": "CONFIRMED: R-1 is a Municipality Commissioner -> unrouted, never hand-routed. Nodal officer cannot see it."}
hh, rr = tk("WP/30456/2026")
tickets["T-106 WP/30456/2026"] = {"rejected": rr[0]["rejected_by_section_at"], "reassigned": rr[0]["reassigned_at"] or None,
                                 "r1": hh["respondents"].split(";")[0],
                                 "finding": "CONFIRMED: rejected 29 Oct, never reassigned; sits in the admin's rejected menu with no alert. Hearing date also wrong in CCMS (%s vs HC %s)." % (rr[0]["first_hearing_date"], hh["first_hearing_date"])}
M["ticket_checks"] = tickets

# --------------------------------------------------------------------------- 14. AI datasets (inventory only for Phase 1)
M["ai_datasets"] = {
    "labelled_rows": len(ef_lab), "unlabelled_rows": len(ef_unl),
    "is_state_respondent": dict(Counter(r["is_state_respondent"] for r in ef_lab)),
    "state_respondent_without_department": sum(1 for r in ef_lab if r["is_state_respondent"] == "Y" and not r["answering_department"]),
    "labelled_departments_not_in_master": sorted({r["answering_department"] for r in ef_lab if r["answering_department"]} - set(DEPARTMENTS)),
    "distinct_labelled_departments": len({r["answering_department"] for r in ef_lab if r["answering_department"]}),
    "vendor_rule_recall_on_state_Y": round(100 * sum(1 for r in ef_lab if r["is_state_respondent"] == "Y" and vendor_route(r["respondents"]) == r["answering_department"]) / max(1, sum(1 for r in ef_lab if r["is_state_respondent"] == "Y")), 1),
    "tamil_petitioner_rows": sum(1 for r in ef_lab if any(ord(ch) > 2944 and ord(ch) < 3072 for ch in r["petitioner"])),
}

json.dump(M, open(os.path.join(OUT, "metrics.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False, default=str)

# --------------------------------------------------------------------------- console summary
I = M["ingestion"]
print("HC unique cases (sr_no):", len(hc), "| CNRs:", len(cnr_groups), "| CCMS rows:", len(cc))
print("Missing from CCMS:", I["missing_from_ccms"], I["missing_by_reason"])
print("Fetch runs:", M["fetch_log"]["runs"], "failed:", M["fetch_log"]["runs_failed"], M["fetch_log"]["failure_types"])
print("Invisible to watermark:", I["records_auto_fetch_could_never_see(created_after_window_close)"],
      "| in failed windows:", I["records_in_failed_windows"], "| recovered only by manual sync:", I["recovered_only_by_manual_sync"])
print("Late (>2h05):", I["late_cases(available_to_first_received > 2h05m)"], "| after hearing:", I["received_after_first_hearing_date"])
print("Duplicates:", M["duplicates"]["duplicate_groups(HC records with >1 CCMS row)"], "groups,",
      M["duplicates"]["duplicate_extra_rows"], "extra rows; conflicting ASOs:", M["duplicates"]["groups_with_conflicting_aso_assignment"])
print("Wrong hearing dates:", len(hd_rows), "| truncated names:", len(tr_rows), "| stale SR:", len(sr_rows))
print("Not decided:", len(not_decided), "| rejected not reassigned:", len(rej_open))
print("WhatsApp:", M["whatsapp"]["by_template"], M["whatsapp"]["by_status"])
print("Wrote analysis/metrics.json, analysis/senthil_case_timeline.json, analysis/output/*.csv")
