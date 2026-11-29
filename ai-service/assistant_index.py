"""
assistant_index.py - build the small vector store for the Case Assistant.   Run:  python assistant_index.py

Reads only the supplied files (never changes them):
  people/conversations.md          one chunk per person
  tickets/helpdesk_tickets.md      one chunk per ticket
  logs/whatsapp_gateway.log        it holds only "template / masked number / status" lines, no message text,
                                   so we index a factual SUMMARY computed from it (counts by template and status)
  analysis/senthil_case_timeline.json   Phase 1 evidence timeline for WP/47321/2026 (one chunk per event)

Each chunk keeps metadata: source file, section / ticket id, date, and the case numbers it is about.
A chunk with case_numbers=[] is general context (about CCMS as a whole, not about any one case).

Embeddings: sentence-transformers all-MiniLM-L6-v2 (384 numbers per chunk), stored in a FAISS index.
Output: models/assistant.faiss + models/assistant_chunks.json   (built once, reused by every request)
"""
import json
import re
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
PACK = HERE.parent / "ccms-case-study"
ANALYSIS = HERE.parent / "analysis"
INDEX_FILE = HERE / "models" / "assistant.faiss"
CHUNKS_FILE = HERE / "models" / "assistant_chunks.json"
EMBED_MODEL = "sentence-transformers/all-MiniLM-L6-v2"

# Case numbers as they appear in the pack: WP/47321/2026, WMP/.., WA/.., CRP/.., CONT P/1864/2026
CASE_RE = re.compile(r"\b(?:WP|WMP|WA|CRP|CONT P)/\d+/\d{4}\b")


def case_numbers(text):
    return sorted(set(CASE_RE.findall(text)))


def split_sections(markdown, heading_re):
    """Split markdown into (heading, body) pairs at lines matching heading_re."""
    parts, current, body = [], None, []
    for line in markdown.splitlines():
        if heading_re.match(line):
            if current:
                parts.append((current, "\n".join(body).strip()))
            current, body = line.strip(), []
        elif current:
            body.append(line)
    if current:
        parts.append((current, "\n".join(body).strip()))
    return parts


def clean(text):
    text = re.sub(r"^>\s?", "", text, flags=re.M)  # markdown quote marks
    text = text.replace("**", "").replace("---", "")
    return re.sub(r"\s+", " ", text).strip()


def ticket_chunks():
    md = (PACK / "tickets" / "helpdesk_tickets.md").read_text(encoding="utf-8")
    chunks = []
    for head, body in split_sections(md, re.compile(r"^\*\*T-\d+\*\*")):
        # **T-101** · 24 Nov 2026 08:40 · Mr. R. Senthil, Joint Secretary, Public Department · Priority: Urgent
        fields = [f.strip() for f in head.replace("**", "").split("·")]
        ticket_id, date, author = fields[0], fields[1] if len(fields) > 1 else None, fields[2] if len(fields) > 2 else None
        text = clean(f"Help-desk ticket {head} {body}")
        chunks.append({
            "source": "tickets/helpdesk_tickets.md", "kind": "helpdesk_ticket", "ticket_id": ticket_id,
            "date": date, "author": author, "case_numbers": case_numbers(text), "text": text,
        })
    return chunks


def conversation_chunks(tickets):
    md = (PACK / "people" / "conversations.md").read_text(encoding="utf-8")
    # The file header says the conversations were held in November 2026 (no exact day per person).
    chunks = []
    for head, body in split_sections(md, re.compile(r"^## \d+\.")):
        person = re.sub(r"^## \d+\.\s*", "", head).split(",")[0].strip()  # "Mr. R. Senthil"
        text = clean(f"Conversation with {re.sub(r'^## \d+\.\s*', '', head)}: {body}")
        cases = case_numbers(text)
        link = None
        # Link a conversation to a case only when the data supports it: same person raised a ticket about that case.
        for t in tickets:
            if t["author"] and t["author"].startswith(person) and t["case_numbers"]:
                cases = sorted(set(cases) | set(t["case_numbers"]))
                link = f"same person raised {t['ticket_id']}"
        chunks.append({
            "source": "people/conversations.md", "kind": "conversation", "section": head.lstrip("# ").strip(),
            "person": person, "date": "November 2026 (exact day not recorded)", "case_numbers": cases,
            "case_link_reason": link, "text": text,
        })
    return chunks


def whatsapp_chunks():
    """The gateway log has no message text - only template, masked number and status. Summarise what it shows."""
    lines = (PACK / "logs" / "whatsapp_gateway.log").read_text(encoding="utf-8").splitlines()
    rows = [re.match(r"(\S+) (\S+) template=(\S+) to=(\S+) status=(\S+)", l) for l in lines if l.strip()]
    rows = [r for r in rows if r]
    templates = Counter(r.group(3) for r in rows)
    statuses = Counter(r.group(5) for r in rows)
    first, last = min(r.group(1) for r in rows), max(r.group(1) for r in rows)
    text = (
        f"WhatsApp gateway log summary (computed from logs/whatsapp_gateway.log): {len(rows)} messages between {first} and {last}. "
        f"Templates used: {', '.join(f'{k} = {v}' for k, v in templates.items())}. "
        f"Delivery status: {', '.join(f'{k} = {v}' for k, v in statuses.items())}. "
        "Every message in the log is a login OTP. The log contains no case assignment, case alert or hearing notification "
        "messages, so CCMS never sent a WhatsApp notification about any case. The log holds no message text, only the template "
        "name, a masked phone number and the delivery status."
    )
    return [{"source": "logs/whatsapp_gateway.log", "kind": "notification_log_summary", "date": f"{first[:10]} to {last[:10]}",
             "case_numbers": [], "text": text}]


def timeline_chunks():
    path = ANALYSIS / "senthil_case_timeline.json"
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    case = data["facts"]["case_no"]
    src = "analysis/senthil_case_timeline.json (Phase 1 analysis)"
    chunks = []
    for e in data["timeline"]:
        when = e["timestamp_ist"] or "time not recorded"
        chunks.append({"source": src, "kind": "case_timeline_event", "date": e["timestamp_ist"], "case_numbers": [case],
                       "evidence": e["source"],
                       "text": f"{case} timeline ({e['status']}), {when}: {e['event']}. {e['detail']} Evidence: {e['source']}."})
    # One chunk with all confirmed failures in order: retrieval then returns the whole explanation together.
    failures = " ".join(f"({f['n']}) {f['where']} [{f['type']}]: {f['what']}" for f in data["failures_in_order"])
    chunks.append({"source": src, "kind": "case_failures", "date": None, "case_numbers": [case],
                   "text": f"{case} - why it was delayed, confirmed failures in order (Phase 1 analysis): {failures}"})
    chunks.append({"source": src, "kind": "case_unknowns", "date": None, "case_numbers": [case],
                   "text": f"{case} - facts NOT available in the data: " + " ".join(data["unknowns"])})
    return chunks


def build():
    from sentence_transformers import SentenceTransformer  # imported here: heavy library, only needed to build
    import faiss
    import numpy as np

    tickets = ticket_chunks()
    chunks = tickets + conversation_chunks(tickets) + whatsapp_chunks() + timeline_chunks()
    for i, c in enumerate(chunks):
        c["id"] = i

    model = SentenceTransformer(EMBED_MODEL)
    vectors = model.encode([c["text"] for c in chunks], normalize_embeddings=True, show_progress_bar=False)
    index = faiss.IndexFlatIP(vectors.shape[1])  # inner product of unit vectors = cosine similarity
    index.add(np.asarray(vectors, dtype="float32"))

    INDEX_FILE.parent.mkdir(exist_ok=True)
    faiss.write_index(index, str(INDEX_FILE))
    CHUNKS_FILE.write_text(json.dumps({"embedding_model": EMBED_MODEL, "chunks": chunks}, indent=2, ensure_ascii=False), encoding="utf-8")

    by_kind = Counter(c["kind"] for c in chunks)
    by_case = Counter(n for c in chunks for n in c["case_numbers"])
    print(f"indexed {len(chunks)} chunks from 4 source files ({index.ntotal} vectors, {vectors.shape[1]} dims)")
    print("by kind:", dict(by_kind))
    print("case-specific chunks:", dict(by_case), "| general chunks:", sum(1 for c in chunks if not c["case_numbers"]))


if __name__ == "__main__":
    build()
