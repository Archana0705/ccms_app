"""
vector_store.py - load the FAISS index once and search it for ONE case.

Case isolation rule: a chunk is allowed only if it is about the selected case, or is general context
(case_numbers = []). Chunks about any other case are never returned, so histories are not mixed.
"""
import json

from assistant_index import CHUNKS_FILE, EMBED_MODEL, INDEX_FILE

MIN_SCORE = 0.20          # the case's own documents: cosine similarity below this = "not relevant"
MIN_SCORE_GENERAL = 0.35  # general context must be clearly relevant, so it is not mistaken for case history
CASE_BOOST = 0.10         # prefer the selected case's own documents over general ones
TOP_K = 5
# Help-desk tickets that name no case (password reset, print button) are about other people's requests,
# never about the selected case - so they are not used for case questions.
EXCLUDED_GENERAL_KINDS = {"helpdesk_ticket"}

_state = {}  # loaded lazily on first use (like a cached singleton)


def index_ready():
    return INDEX_FILE.exists() and CHUNKS_FILE.exists()


def _load():
    if "index" not in _state:
        import faiss
        from sentence_transformers import SentenceTransformer
        data = json.loads(CHUNKS_FILE.read_text(encoding="utf-8"))
        _state["index"] = faiss.read_index(str(INDEX_FILE))
        _state["chunks"] = data["chunks"]
        _state["model"] = SentenceTransformer(data.get("embedding_model", EMBED_MODEL))
    return _state


def search(question, case_number, top_k=TOP_K):
    """Return up to top_k relevant chunks for this case: [{...chunk, 'score': float}] (best first)."""
    import numpy as np
    s = _load()
    q = s["model"].encode([question], normalize_embeddings=True)
    scores, ids = s["index"].search(np.asarray(q, dtype="float32"), s["index"].ntotal)  # tiny index: score all
    results = []
    for score, i in zip(scores[0], ids[0]):
        c = s["chunks"][int(i)]
        own = case_number in c["case_numbers"]
        if c["case_numbers"] and not own:
            continue  # belongs to a different case
        if not own and c["kind"] in EXCLUDED_GENERAL_KINDS:
            continue
        adjusted = float(score) + (CASE_BOOST if own else 0.0)
        if adjusted >= (MIN_SCORE if own else MIN_SCORE_GENERAL):
            results.append({**c, "score": round(adjusted, 3), "case_specific": own})
    results.sort(key=lambda r: -r["score"])
    return results[:top_k]


NOTIFY_WORDS = ("notif", "notified", "inform", "alert", "message", "whatsapp", "sms", "told")


def pinned(question, case_number):
    """Chunks always given to the model, whatever the similarity score:
    - the case's verified Phase 1 findings (so confirmed evidence outranks claims in tickets/conversations)
    - for notification questions, the WhatsApp gateway log facts (so OTPs are not mistaken for case alerts)"""
    q = question.lower()
    out = []
    for c in _load()["chunks"]:
        if c["kind"] == "case_failures" and case_number in c["case_numbers"]:
            out.append({**c, "score": 1.0, "case_specific": True, "pinned": "verified findings"})
        elif c["kind"] == "notification_log_summary" and any(w in q for w in NOTIFY_WORDS):
            out.append({**c, "score": 1.0, "case_specific": False, "pinned": "notification evidence"})
    return out


def case_chunk_count(case_number):
    return sum(1 for c in _load()["chunks"] if case_number in c["case_numbers"])
