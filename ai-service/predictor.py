"""
predictor.py - turns one raw e-filing into an advisory routing suggestion.

Hybrid approach (think of it as two opinions combined):
  1. Machine learning: two scikit-learn pipelines trained by train_model.py
       - state_model: "is the State Government a respondent?"  (Y / N + probability)
       - dept_model:  "which of the 38 departments answers it?" (probability per department)
  2. Verified rules: the same respondent rules the Node.js router uses
       (exact department names, verified aliases, field offices such as Collector -> Revenue).

Goal: never miss a State respondent. So we say "not a State case" only when BOTH the model
and the rules agree; anything in between is flagged for manual review instead of being dropped.
The result is advice only - nothing here assigns a case to a department.
"""
import re
from pathlib import Path

import joblib
import pandas as pd

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "ccms-case-study" / "data" / "ai"
MODEL_FILE = HERE / "models" / "routing_model.joblib"

# Decision thresholds (fixed before evaluation - not tuned on the test set)
STATE_YES = 0.50        # model probability at or above this -> State respondent
STATE_REVIEW_LOW = 0.15  # a "not State" answer above this probability still needs a human look
DEPT_CONFIDENT = 0.60    # department suggestion needs this probability ...
DEPT_MARGIN = 0.15       # ... and this lead over the second-best department

DEPARTMENTS = pd.read_csv(DATA / "departments.csv")["department"].tolist()

# Verified short forms seen in the data (same list as backend/database/seeds/002_department_aliases.sql)
ALIASES = {
    "home": "Home, Prohibition and Excise",
    "municipal administration": "Municipal Administration and Water Supply",
    "cooperation": "Co-operation, Food and Consumer Protection",
    "animal husbandry": "Animal Husbandry, Dairying and Fisheries",
    "rural development": "Rural Development and Panchayat Raj",
    "highways": "Highways and Minor Ports",
    "tourism": "Tourism, Culture and Religious Endowments",
    "environment": "Environment, Climate Change and Forests",
    "agriculture": "Agriculture and Farmers Welfare",
    "backward classes": "Backward Classes and Minorities Welfare",
    "health": "Health and Family Welfare",
    "housing": "Housing and Urban Development",
    "social welfare": "Social Welfare and Women Empowerment",
    "commercial taxes": "Commercial Taxes and Registration",
    "industries": "Industries, Investment Promotion and Commerce",
    "adi dravidar": "Adi Dravidar and Tribal Welfare",
    "labour welfare": "Labour Welfare and Skill Development",
    "revenue": "Revenue and Disaster Management",
    "human resources management": "Human Resource Management",
}

# Field offices -> department (each rule agreed 100% with the CCMS cell's manual routing, see Phase 2)
FIELD_RULES = [
    (r"\b(district collector|collector|tahsildar|revenue divisional officer|district revenue officer|village administrative officer)\b", "Revenue and Disaster Management"),
    (r"\bpolice\b", "Home, Prohibition and Excise"),
    (r"\b(municipality|municipal corporation)\b|commissioner,\s*[a-z .]+\bcorporation\b", "Municipal Administration and Water Supply"),
    (r"\b(block development officer|panchayat)\b", "Rural Development and Panchayat Raj"),
    (r"\bdean\b.*medical college|joint director of health services|director of public health", "Health and Family Welfare"),
    (r"principal,\s*government arts college|director of collegiate education|registrar,\s*[a-z .]*university", "Higher Education"),
    (r"chief educational officer|district educational officer|director of school education", "School Education"),
    (r"member secretary.*planning authority|\btnuhdb\b", "Housing and Urban Development"),
    (r"\btangedco\b", "Energy"),
    (r"regional transport officer|\btnstc\b", "Transport"),
    (r"joint registrar of co-?operative societies", "Co-operation, Food and Consumer Protection"),
    (r"\bsub registrar\b|assistant commissioner \(st\)", "Commercial Taxes and Registration"),
    (r"executive engineer,\s*pwd\b", "Public Works"),
    (r"executive engineer,\s*wrd\b", "Water Resources"),
    (r"\bhr\s*&\s*ce\b|arulmigu", "Tourism, Culture and Religious Endowments"),
]

# Words that suggest a State Government office even when no rule above names the department.
# Deliberately specific: "corporation" or "commissioner" alone would match Indian Oil Corporation / PF Commissioner.
STATE_HINTS = re.compile(
    r"secretary to (the )?government|government of tamil nadu|state of tamil nadu|\bdistrict\b.*\bofficer\b|"
    r"director of |\bgovernment (arts|medical|college|hospital)|tamil nadu (state|government)", re.I)

# Clearly not the State Government (Union, banks, PSUs, private firms) - checked per respondent.
NON_STATE = re.compile(r"union of india|ministry of|\bm/s\.|private respondent|kendriya|central university", re.I)


def normalize(name):
    """'Public (Services.B)' -> 'public', 'Home, Prohibition & Excise' -> 'home prohibition and excise'."""
    s = re.sub(r"\([^)]*\)", " ", str(name).lower())
    s = s.replace("&", " and ").replace("-", "")
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return re.sub(r"^the ", "", s)


NORMALIZED_DEPTS = {normalize(d): d for d in DEPARTMENTS}


def secretariat_name(text):
    """Pull 'X' out of '... Secretary to Government, X Department, ...' (or 'Department of X')."""
    m = re.search(r"to\s+(?:the\s+)?Government,\s*(?:the\s+)?Department\s+of\s+(.+?)(?=,\s*(?:Secretariat|Chennai|Fort)|;|$)", text, re.I)
    if not m:
        m = re.search(r"to\s+(?:the\s+)?Government,\s*([^;]+?)\s+(?:Department|Dept\.?)(?=[\s,;.]|$)", text, re.I)
    return m.group(1).strip() if m else None


def rule_route(respondents):
    """Return (department or None, evidence text, saw_state_hint) using only verified rules."""
    state_hint = False
    for i, part in enumerate([p.strip() for p in str(respondents).split(";") if p.strip()]):
        label = f"R-{i + 1}"
        if NON_STATE.search(part):
            continue
        if STATE_HINTS.search(part):
            state_hint = True
        name = secretariat_name(part)
        if name:
            n = normalize(name)
            dept = NORMALIZED_DEPTS.get(n) or ALIASES.get(n)
            if dept:
                return dept, f'{label} names "{name}" (verified department name/alias)', True
            return None, f'{label} names "{name}", which is not a known department', True
        for pattern, dept in FIELD_RULES:
            if re.search(pattern, part, re.I):
                return dept, f"{label} is a field office of {dept} (verified rule)", True
        if STATE_HINTS.search(part):
            # A State office the rules do not know (e.g. District Forest Officer): stop here and let the
            # model decide, rather than routing by a later respondent that may belong to another department.
            return None, f"{label} looks like a State office not covered by the verified rules", True
    return None, None, state_hint


def model_text(respondents, prayer):
    """The model reads respondents + prayer (petitioner has only 7 distinct names - not useful)."""
    return f"{respondents or ''} || {prayer or ''}"


class Predictor:
    """Loads the saved models once (like a singleton service in Node) and answers predict() calls."""

    def __init__(self, model_file=MODEL_FILE):
        bundle = joblib.load(model_file)
        self.state_model = bundle["state_model"]
        self.dept_model = bundle["dept_model"]
        self.meta = bundle.get("meta", {})

    def predict(self, filing):
        respondents = (filing.get("respondents") or "").strip()
        prayer = (filing.get("prayer") or "").strip()
        if len(respondents) < 3:
            raise ValueError("respondents is required (at least 3 characters)")

        text = [model_text(respondents, prayer)]
        state_classes = list(self.state_model.classes_)
        p_state = float(self.state_model.predict_proba(text)[0][state_classes.index("Y")])
        rule_dept, rule_evidence, state_hint = rule_route(respondents)

        reasons = []
        review = []
        is_state = p_state >= STATE_YES or rule_dept is not None or state_hint
        if p_state >= STATE_YES:
            reasons.append(f"model: {p_state:.0%} likely a State respondent")
        if rule_evidence:
            reasons.append(rule_evidence)
        elif state_hint and p_state < STATE_YES:
            reasons.append("respondent text looks like a State office")

        if is_state and p_state < STATE_YES and rule_dept is None:
            review.append("rules see a State office but the model is unsure")
        if not is_state:
            reasons.append(f"model: only {p_state:.0%} likely a State respondent; no State office matched")
            if p_state >= STATE_REVIEW_LOW:
                review.append("not clearly a non-State case - check before discarding")

        department, dept_conf, alternatives = None, None, []
        if is_state:
            probs = self.dept_model.predict_proba(text)[0]
            ranked = sorted(zip(self.dept_model.classes_, probs), key=lambda x: -x[1])
            (top1, c1), (top2, c2) = ranked[0], ranked[1]
            alternatives = [{"department": d, "probability": round(float(p), 3)} for d, p in ranked[:3]]
            if rule_dept:
                department = rule_dept
                dept_conf = float(dict(ranked)[rule_dept])
                if rule_dept != top1:
                    review.append(f"rule says {rule_dept} but model prefers {top1} ({c1:.0%})")
            else:
                department, dept_conf = top1, float(c1)
                reasons.append(f"model: {top1} ({c1:.0%}), next {top2} ({c2:.0%})")
                if c1 < DEPT_CONFIDENT or (c1 - c2) < DEPT_MARGIN:
                    review.append("department suggestion is low-confidence")

        # One overall confidence = the weaker of the two answers.
        #   State case: min(how sure it is a State case, how sure the department is).
        #   A verified rule match counts as certain for the "is it State?" part.
        #   Non-State case: how sure it is NOT a State case.
        if is_state:
            state_certainty = 1.0 if rule_dept else p_state
            confidence = min(state_certainty, dept_conf)
        else:
            confidence = 1 - p_state
        return {
            "is_state_respondent": bool(is_state),
            "state_probability": round(p_state, 3),
            "suggested_department": department,
            "department_confidence": round(dept_conf, 3) if dept_conf is not None else None,
            "confidence": round(float(confidence), 3),
            "manual_review": bool(review),
            "review_reasons": review,
            "reason": "; ".join(reasons),
            "method": "rule + model" if rule_dept else ("model" if is_state else "model (non-State)"),
            "alternatives": alternatives,
        }
