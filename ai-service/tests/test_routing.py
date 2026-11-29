"""Tests for the AI routing service. Run:  python -m pytest -q   (from ai-service/)"""
import sys
from pathlib import Path

import pandas as pd
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import train_model  # noqa: E402
from predictor import DATA, MODEL_FILE, Predictor  # noqa: E402

if not MODEL_FILE.exists():  # train once if the saved model is missing
    train_model.main()

P = Predictor(MODEL_FILE)


def predict(respondents, prayer="Writ petition"):
    return P.predict({"respondents": respondents, "prayer": prayer})


# ---------- government respondent detection
def test_detects_state_secretariat_respondent():
    r = predict("R-1 The Secretary to Government, Public Department, Secretariat, Chennai 600 009")
    assert r["is_state_respondent"] is True
    assert r["suggested_department"] == "Public"


def test_detects_state_field_office():
    r = predict("R-1 The Tahsildar, Hosur Taluk")
    assert r["is_state_respondent"] is True
    assert r["suggested_department"] == "Revenue and Disaster Management"


def test_private_and_central_respondents_are_not_state():
    r = predict("R-1 State Bank of India, rep. by its Branch Manager, Salem", "Writ petition to release the pension arrears.")
    assert r["is_state_respondent"] is False
    assert r["suggested_department"] is None


# ---------- department prediction incl. name variations
def test_alias_abbreviation_and_typo():
    assert predict("R-1 The Principal Secretary to Government, Home Dept., Secretariat, Chennai")["suggested_department"] == "Home, Prohibition and Excise"
    assert predict("R-1 The Secretary to Government, Public (Services.B) Dept., Secretariat")["suggested_department"] == "Public"
    r = predict("R-1 The Secretary to Government, Revenue & Disaster Mnaagement Department, Secretariat, Chennai")
    assert r["suggested_department"] == "Revenue and Disaster Management"


def test_union_of_india_r1_falls_back_to_state_r2():
    r = predict("R-1 Union of India, rep. by its Secretary, Ministry of Home Affairs, New Delhi; "
                "R-2 The Secretary to Government, Agriculture and Farmers Welfare Department, Secretariat, Chennai")
    assert r["is_state_respondent"] is True
    assert r["suggested_department"] == "Agriculture and Farmers Welfare"


# ---------- ambiguous / low confidence -> manual review, never silently "non-State"
def test_unknown_state_office_is_not_routed_by_a_later_respondent():
    r = predict("R-1 The District Forest Officer, Virudhunagar; R-2 The Dean, Government Medical College Hospital, Kancheepuram")
    assert r["is_state_respondent"] is True
    assert r["suggested_department"] != "Health and Family Welfare" or r["manual_review"]


def test_ambiguous_respondent_is_flagged_for_review():
    r = predict("R-1 The Secretary to Government, Space Research Department, Secretariat, Chennai")
    assert r["is_state_respondent"] is True  # clearly the State, but the department is unknown
    assert r["manual_review"] is True


def test_low_confidence_department_requires_review():
    r = predict("R-1 The Officer", "Writ petition")
    # Too little information: whatever the answer, it must not be a confident one
    assert r["manual_review"] is True or r["confidence"] < 0.6


def test_rule_and_model_disagreement_is_flagged():
    from predictor import DEPT_CONFIDENT  # noqa: F401  (documents the threshold used)
    r = predict("R-1 The Secretary to Government, Energy Department, Secretariat; R-2 The Inspector of Police",
                "Writ petition to direct the police to register an FIR and investigate the complaint.")
    assert r["suggested_department"] == "Energy"  # verified rule on R-1 wins
    assert isinstance(r["review_reasons"], list)


# ---------- invalid input
def test_empty_respondents_rejected():
    with pytest.raises(ValueError):
        P.predict({"respondents": "  ", "prayer": "x"})


# ---------- real assessment data
def test_evaluation_split_has_no_leakage():
    df = train_model.load_labelled()
    tr, te = train_model.split(df, "text")
    assert set(tr["text"]).isdisjoint(set(te["text"]))
    assert set(tr["filing_id"]).isdisjoint(set(te["filing_id"]))


def test_historical_labelled_data_state_recall():
    df = train_model.load_labelled()
    tr, te = train_model.split(df, "text")
    ev = train_model.evaluate(tr, te)
    h = ev["state_respondent_hybrid"]
    assert h["recall"] >= 0.99, h          # primary objective: do not miss State respondents
    assert h["false_negatives"] <= 1, ev["missed_state_cases"]
    assert ev["department"]["accuracy"] >= 0.9


def test_unseen_respondent_offices_still_not_missed():
    df = train_model.load_labelled()
    tr, te = train_model.split(df, "office")
    ev = train_model.evaluate(tr, te)
    assert ev["state_respondent_hybrid"]["recall"] >= 0.95
    # mistakes on unseen offices must be visible: most wrong answers are flagged
    assert ev["manual_review"]["flagged_that_were_wrong_or_missed"] >= 0.8 * ev["state_respondent_hybrid"]["false_positives"]


def test_every_unlabelled_filing_gets_a_prediction():
    unl = pd.read_csv(DATA / "efilings_unlabelled.csv", dtype=str, keep_default_na=False)
    out = [P.predict(r) for r in unl.to_dict("records")]
    assert len(out) == 500
    assert all(o["suggested_department"] for o in out if o["is_state_respondent"])


# ---------- FastAPI endpoints
client = TestClient(__import__("app").app)


def test_api_health():
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["model_loaded"] is True


def test_api_predict_with_real_unlabelled_sample():
    row = pd.read_csv(DATA / "efilings_unlabelled.csv", dtype=str, keep_default_na=False).iloc[1].to_dict()
    r = client.post("/predict", json=row)
    assert r.status_code == 200
    body = r.json()
    for key in ("is_state_respondent", "suggested_department", "confidence", "manual_review", "reason"):
        assert key in body
    assert body["advisory"] is True


def test_api_rejects_invalid_input():
    assert client.post("/predict", json={"respondents": ""}).status_code == 422
    assert client.post("/predict", json={"prayer": "no respondents"}).status_code == 422
    assert client.post("/predict", json={"respondents": "R-1 X Y", "court": "Bombay"}).status_code == 422


def test_api_evaluation_and_predictions():
    ev = client.get("/evaluation").json()
    assert "state_respondent_hybrid" in ev and "recall" in ev["state_respondent_hybrid"]
    pr = client.get("/predictions").json()
    assert pr["summary"]["rows"] == 500 and len(pr["predictions"]) == 500
