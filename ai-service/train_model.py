"""
train_model.py - train, evaluate and save the routing models.   Run:  python train_model.py

Steps
  1. Load the 2,000 labelled e-filings.
  2. Split into train (80%) / test (20%) BY UNIQUE TEXT: 666 rows repeat the exact same
     respondents + prayer, so a plain random split would put copies of a filing in both sets
     and inflate the scores (data leakage). Copies always stay on the same side.
  3. Train on the train part only, evaluate on the untouched test part -> results/evaluation.json
  4. Re-train on ALL labelled rows (more data) and save -> models/routing_model.joblib
  5. Predict the 500 unlabelled e-filings -> results/unlabelled_predictions.json (no accuracy: labels unknown)

Model (scikit-learn Pipeline = "vectorizer then classifier", like chaining two functions):
  TF-IDF over character 3-5 grams  -> turns text into numbers; character pieces tolerate
                                      typos and abbreviations ("Pbulic", "Dept.", "&")
  LogisticRegression               -> a simple linear classifier that also gives probabilities
"""
import json
from datetime import datetime, timezone
from pathlib import Path

import joblib
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, f1_score, precision_score, recall_score
from sklearn.model_selection import GroupShuffleSplit
from sklearn.pipeline import make_pipeline

from predictor import DATA, MODEL_FILE, Predictor, model_text, normalize, secretariat_name

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
SEED = 42


def make_model():
    return make_pipeline(
        TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True, min_df=2),
        LogisticRegression(max_iter=2000, C=10, class_weight="balanced"),
    )


def load_labelled():
    df = pd.read_csv(DATA / "efilings_labelled.csv", dtype=str, keep_default_na=False)
    df["text"] = [model_text(r, p) for r, p in zip(df["respondents"], df["prayer"])]
    return df


def train(df):
    """Fit both models on the given rows. Department model learns from State rows only."""
    state_model = make_model().fit(df["text"], df["is_state_respondent"])
    state_rows = df[df["is_state_respondent"] == "Y"]
    dept_model = make_model().fit(state_rows["text"], state_rows["answering_department"])
    return state_model, dept_model


def respondent_office(respondents):
    """The R-1 office without the place: 'Public Works' for a secretariat dept, 'R-1 The District Collector' otherwise."""
    r1 = str(respondents).split(";")[0]
    name = secretariat_name(r1)
    return "dept:" + normalize(name) if name else r1.split(",")[0].strip().lower()


def split(df, groups="text"):
    """80/20 split where rows of the same group never land on both sides (prevents leakage).
    groups='text'   -> identical filings stay together (main evaluation)
    groups='office' -> every R-1 office appears in train OR test only (stress test on unseen respondents)"""
    keys = df["text"] if groups == "text" else df["respondents"].map(respondent_office)
    splitter = GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=SEED)
    train_idx, test_idx = next(splitter.split(df, groups=keys))
    return df.iloc[train_idx], df.iloc[test_idx]


def binary_metrics(y_true, y_pred):
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[False, True]).ravel()
    return {
        "accuracy": round(accuracy_score(y_true, y_pred), 4),
        "precision": round(precision_score(y_true, y_pred, zero_division=0), 4),
        "recall": round(recall_score(y_true, y_pred, zero_division=0), 4),
        "f1": round(f1_score(y_true, y_pred, zero_division=0), 4),
        "true_positives": int(tp), "false_negatives": int(fn), "false_positives": int(fp), "true_negatives": int(tn),
    }


def evaluate(train_df, test_df):
    state_model, dept_model = train(train_df)
    tmp = HERE / "models" / "_eval_model.joblib"
    tmp.parent.mkdir(exist_ok=True)
    joblib.dump({"state_model": state_model, "dept_model": dept_model}, tmp)
    predictor = Predictor(tmp)
    preds = [predictor.predict(r) for r in test_df.to_dict("records")]
    tmp.unlink()

    truth = (test_df["is_state_respondent"] == "Y").tolist()
    hybrid = [p["is_state_respondent"] for p in preds]
    model_only = [p["state_probability"] >= 0.5 for p in preds]
    missed = [
        {"filing_id": r["filing_id"], "respondents": r["respondents"][:160], "state_probability": p["state_probability"], "manual_review": p["manual_review"]}
        for r, p, t, h in zip(test_df.to_dict("records"), preds, truth, hybrid) if t and not h
    ]

    # Department: on true State rows the system also called State
    rows = [(r["answering_department"], p) for r, p, t in zip(test_df.to_dict("records"), preds, truth) if t and p["is_state_respondent"]]
    y_true = [d for d, _ in rows]
    y_pred = [p["suggested_department"] for _, p in rows]
    confident = [(d, p["suggested_department"]) for d, p in rows if not p["manual_review"]]
    report = classification_report(y_true, y_pred, output_dict=True, zero_division=0)
    per_dept = {k: {"precision": round(v["precision"], 3), "recall": round(v["recall"], 3), "f1": round(v["f1-score"], 3), "support": int(v["support"])}
                for k, v in report.items() if k not in ("accuracy", "macro avg", "weighted avg")}

    review_rows = [p for p in preds if p["manual_review"]]
    return {
        "split": {
            "method": "GroupShuffleSplit 80/20 grouped by identical respondents+prayer text (no text appears in both sets)",
            "train_rows": len(train_df), "test_rows": len(test_df),
            "shared_texts_between_train_and_test": len(set(train_df["text"]) & set(test_df["text"])),
            "test_state_Y": int(sum(truth)), "test_state_N": int(len(truth) - sum(truth)),
        },
        "state_respondent_hybrid": binary_metrics(truth, hybrid),
        "state_respondent_model_only": binary_metrics(truth, model_only),
        "missed_state_cases": missed,
        "department": {
            "evaluated_rows": len(rows),
            "accuracy": round(accuracy_score(y_true, y_pred), 4) if rows else None,
            "macro_f1": round(f1_score(y_true, y_pred, average="macro", zero_division=0), 4) if rows else None,
            "weighted_f1": round(f1_score(y_true, y_pred, average="weighted", zero_division=0), 4) if rows else None,
            "auto_suggested_rows(no manual review)": len(confident),
            "accuracy_when_not_flagged": round(sum(a == b for a, b in confident) / len(confident), 4) if confident else None,
            "per_department": per_dept,
        },
        "manual_review": {
            "flagged": len(review_rows),
            "flagged_pct": round(100 * len(review_rows) / len(preds), 1),
            "flagged_that_were_wrong_or_missed": sum(
                1 for r, p, t in zip(test_df.to_dict("records"), preds, truth)
                if p["manual_review"] and (t != p["is_state_respondent"] or (t and p["suggested_department"] != r["answering_department"]))),
        },
    }


def main():
    RESULTS.mkdir(exist_ok=True)
    MODEL_FILE.parent.mkdir(exist_ok=True)
    df = load_labelled()
    train_df, test_df = split(df, "text")
    evaluation = evaluate(train_df, test_df)
    # Stress test: respondents the model has never seen (harder, closer to real new filings)
    s_train, s_test = split(df, "office")
    stress = evaluate(s_train, s_test)
    stress["split"]["method"] = "GroupShuffleSplit 80/20 grouped by R-1 office (test offices never appear in training)"
    stress["split"]["shared_r1_offices"] = len(set(s_train["respondents"].map(respondent_office)) & set(s_test["respondents"].map(respondent_office)))
    evaluation["stress_test_unseen_respondents"] = stress

    # Final model: all labelled data
    state_model, dept_model = train(df)
    meta = {"trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "training_rows": len(df),
            "algorithm": "TF-IDF (char 3-5 grams) + LogisticRegression, plus verified respondent rules"}
    joblib.dump({"state_model": state_model, "dept_model": dept_model, "meta": meta}, MODEL_FILE)
    evaluation["model"] = meta
    (RESULTS / "evaluation.json").write_text(json.dumps(evaluation, indent=2, ensure_ascii=False), encoding="utf-8")

    # Unlabelled e-filings: predictions only (their true labels are not provided)
    predictor = Predictor(MODEL_FILE)
    unl = pd.read_csv(DATA / "efilings_unlabelled.csv", dtype=str, keep_default_na=False)
    labelled_texts = set(df["text"])
    out = []
    for r in unl.to_dict("records"):
        p = predictor.predict(r)
        out.append({**r, **p, "same_text_in_training": model_text(r["respondents"], r["prayer"]) in labelled_texts})
    out.sort(key=lambda x: (not x["manual_review"], x["confidence"]))  # least confident first
    summary = {
        "rows": len(out),
        "predicted_state": sum(o["is_state_respondent"] for o in out),
        "predicted_non_state": sum(not o["is_state_respondent"] for o in out),
        "manual_review": sum(o["manual_review"] for o in out),
        "same_text_in_training": sum(o["same_text_in_training"] for o in out),
        "note": "No accuracy is reported for these rows: their true labels are not in the pack.",
    }
    (RESULTS / "unlabelled_predictions.json").write_text(json.dumps({"summary": summary, "predictions": out}, indent=2, ensure_ascii=False), encoding="utf-8")

    h = evaluation["state_respondent_hybrid"]
    print("held-out test:", evaluation["split"]["test_rows"], "rows")
    print("State respondent (hybrid): recall", h["recall"], "precision", h["precision"], "F1", h["f1"], "false negatives", h["false_negatives"])
    m = evaluation["state_respondent_model_only"]
    print("State respondent (model only): recall", m["recall"], "false negatives", m["false_negatives"])
    d = evaluation["department"]
    print("Department: accuracy", d["accuracy"], "macro F1", d["macro_f1"], "| accuracy when not flagged", d["accuracy_when_not_flagged"])
    print("Manual review on test:", evaluation["manual_review"])
    s = evaluation["stress_test_unseen_respondents"]
    print("STRESS (unseen R-1 offices):", s["split"]["test_rows"], "rows | hybrid recall", s["state_respondent_hybrid"]["recall"],
          "FN", s["state_respondent_hybrid"]["false_negatives"], "| model-only recall", s["state_respondent_model_only"]["recall"],
          "FN", s["state_respondent_model_only"]["false_negatives"], "| dept acc", s["department"]["accuracy"], "| flagged", s["manual_review"])
    print("Unlabelled:", summary)
    print("saved", MODEL_FILE.name, "and results/*.json")


if __name__ == "__main__":
    main()
