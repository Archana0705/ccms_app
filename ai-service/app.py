"""
app.py - the REST API (FastAPI is to Python roughly what Express is to Node).

    GET  /health       is the service up and the model loaded?
    POST /predict      one raw e-filing -> advisory routing suggestion
    GET  /evaluation   metrics from train_model.py (held-out test set)
    GET  /predictions  saved predictions for the 500 unlabelled e-filings

Start:  uvicorn app:app --port 8001
The model is loaded ONCE at start-up (not per request).
"""
import json
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field, field_validator

from predictor import MODEL_FILE, Predictor

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"

app = FastAPI(title="CCMS AI routing service", version="1.0.0")
predictor = Predictor(MODEL_FILE) if MODEL_FILE.exists() else None


class Filing(BaseModel):
    """Same fields as efilings_unlabelled.csv. Pydantic validates the JSON body (like a Joi/Zod schema)."""
    filing_id: Optional[str] = Field(None, max_length=40)
    court: Optional[Literal["Madras", "Madurai Bench"]] = None
    case_type: Optional[Literal["WP", "WA", "CRP", "CONT P", "WMP"]] = None
    petitioner: Optional[str] = Field(None, max_length=200)
    respondents: str = Field(..., max_length=4000, description="'R-1 ...; R-2 ...' as filed")
    prayer: Optional[str] = Field(None, max_length=4000)

    @field_validator("respondents")
    @classmethod
    def respondents_not_blank(cls, v):
        if len(v.strip()) < 3:
            raise ValueError("respondents must contain at least 3 characters")
        return v


def read_json(name):
    path = RESULTS / name
    if not path.exists():
        raise HTTPException(status_code=503, detail=f"{name} not found - run train_model.py first")
    return json.loads(path.read_text(encoding="utf-8"))


@app.get("/health")
def health():
    return {"status": "ok" if predictor else "model_missing", "model_loaded": predictor is not None,
            "model": predictor.meta if predictor else None}


@app.post("/predict")
def predict(filing: Filing):
    if predictor is None:
        raise HTTPException(status_code=503, detail="Model not trained - run train_model.py")
    try:
        result = predictor.predict(filing.model_dump())
    except ValueError as err:
        raise HTTPException(status_code=422, detail=str(err))
    return {"filing_id": filing.filing_id, **result, "advisory": True}


@app.get("/evaluation")
def evaluation():
    return read_json("evaluation.json")


@app.get("/predictions")
def predictions():
    return read_json("unlabelled_predictions.json")


# ---------------------------------------------------------------- Case Assistant (RAG)
# Heavy libraries (torch, faiss) are imported only when the assistant is first used,
# so the routing endpoints above start fast and keep working even if they are missing.
class HistoryEvent(BaseModel):
    occurred_at: Optional[str] = None
    event: Optional[str] = None
    note: Optional[str] = Field(None, max_length=1000)


class CaseRecord(BaseModel):
    case_no: str
    sr_no: Optional[str] = None
    status: Optional[str] = None
    department: Optional[str] = None
    current_aso_id: Optional[str] = None
    first_hearing_date: Optional[str] = None
    ca_due_date: Optional[str] = None
    received_at: Optional[str] = None
    received_via: Optional[str] = None
    routing_note: Optional[str] = None
    history: list[HistoryEvent] = Field(default_factory=list, max_length=200)


class Question(BaseModel):
    case_number: str = Field(..., max_length=30)
    question: str = Field(..., max_length=500)
    case_record: Optional[CaseRecord] = None  # current DB record, sent by the Node backend

    @field_validator("case_number")
    @classmethod
    def valid_case_number(cls, v):
        import rag
        v = v.strip()
        if not rag.CASE_NUMBER_RE.match(v):
            raise ValueError("case_number must look like WP/47321/2026")
        return v

    @field_validator("question")
    @classmethod
    def question_not_blank(cls, v):
        if len(v.strip()) < 3:
            raise ValueError("question must contain at least 3 characters")
        return v.strip()


@app.get("/assistant/health")
def assistant_health():
    import llm_client
    import vector_store
    llm = llm_client.status()
    ready = vector_store.index_ready()
    return {"status": "ok" if ready and llm["reachable"] and llm["model_available"] else "degraded",
            "vector_index": "ready" if ready else "missing - run assistant_index.py", "llm": llm}


@app.post("/assistant/ask")
def assistant_ask(q: Question):
    import llm_client
    import rag
    import vector_store
    if not vector_store.index_ready():
        raise HTTPException(status_code=503, detail="Assistant index not built - run assistant_index.py")
    if q.case_record and q.case_record.case_no != q.case_number:
        raise HTTPException(status_code=422, detail="case_record does not match case_number")
    try:
        result = rag.ask(q.case_number, q.question, q.case_record.model_dump() if q.case_record else None)
    except llm_client.LLMRateLimited:
        raise HTTPException(status_code=429, detail="The language model's free-tier rate limit was reached")
    except llm_client.LLMTimeout:
        raise HTTPException(status_code=504, detail="The language model did not answer in time")
    except llm_client.LLMUnavailable:
        raise HTTPException(status_code=503, detail="The language model is not available")
    return {"case_number": q.case_number, "question": q.question, "model": llm_client.MODEL, **result}
