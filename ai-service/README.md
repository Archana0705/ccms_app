# CCMS AI routing service (Python)

Suggests, **before the Registry marks a filing as a government case**, whether the State Government is a respondent
and which of the 38 departments should answer it. Suggestions are **advisory**: the service never changes a case.

## Files
| file | what it does | JavaScript analogy |
|---|---|---|
| `predictor.py` | loads the saved model and turns one e-filing into a suggestion (model + verified rules) | a service module |
| `train_model.py` | trains, evaluates on held-out data, saves the model and the results | a build script |
| `app.py` | FastAPI REST API: `/health`, `/predict`, `/evaluation`, `/predictions` | an Express app |
| `models/routing_model.joblib` | the trained model (saved once, loaded at start-up) | a build artefact |
| `results/evaluation.json` | real metrics on held-out labelled data | |
| `results/unlabelled_predictions.json` | predictions for the 500 unlabelled e-filings, least confident first | |
| `tests/test_routing.py` | pytest tests (examples + the real labelled data + the API) | Jest / node:test |

## How it works
1. **Text in.** The model reads `respondents + prayer`. The petitioner is ignored: there are only 7 distinct names in the data.
2. **TF-IDF over character 3–5-grams** turns text into numbers. Character pieces ("Rev", "even", "venu") still match
   when a name is misspelled or abbreviated ("Pbulic", "Dept.", "&").
3. **Logistic Regression**, a simple linear classifier that also gives a probability. There are two models:
   - is the State a respondent? (Y/N)
   - which department? (trained on the State rows only)
4. **Verified rules** are the same ones the Node router uses: exact department names, verified aliases, and
   field offices (Collector → Revenue, Police → Home, …). When R-1 is the Union of India or a private party,
   the next respondent is checked.
5. **Combining them, aimed at never missing a State case.**
   - A filing is "State" if the model says so (≥ 50 %) **or** a rule finds a State office.
   - It is "not State" only when both agree.
   - A "not State" answer at ≥ 15 % model probability is still flagged for review.
   - A department with < 60 % probability, or < 15 points ahead of the runner-up, or a rule–model disagreement → **manual review**.
6. **Confidence** is the weaker of "how sure it is State" and "how sure the department is".

## Evaluation (no leakage)
- 666 labelled rows repeat the exact same respondents + prayer text. A plain random split would put copies of one
  filing in both train and test. `GroupShuffleSplit` keeps identical texts on the same side (80/20).
- A **stress test** also holds out whole R-1 offices, so the test set contains only respondents the model never saw.
- The final model is retrained on all 2,000 labelled rows after evaluation. No accuracy is reported for the
  unlabelled rows, because their labels are not provided.

## Windows PowerShell
```powershell
cd C:\wamp64\www\ccms_app\ai-service
py -3.12 -m venv .venv                 # or: C:\Users\<you>\AppData\Local\Programs\Python\Python312\python.exe -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:PYTHONUTF8 = "1"                  # Tamil text in console output
.\.venv\Scripts\python.exe train_model.py           # train + evaluate + save (about 10 s)
.\.venv\Scripts\python.exe -m pytest -q             # tests
.\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8001   # start the API
```
Check: open http://127.0.0.1:8001/health, or http://127.0.0.1:8001/docs for FastAPI's built-in API page.

The Node backend calls this service through `AI_SERVICE_URL` (default `http://127.0.0.1:8001`) and exposes
`/api/ai/predict`, `/api/ai/evaluation`, `/api/ai/predictions` and `/api/ai/health` to the React app.

---

# Case Assistant (RAG): same service, extra files

| file | what it does |
|---|---|
| `assistant_index.py` | reads the conversations, help-desk tickets, a summary of the WhatsApp gateway log, and the Phase 1 timeline of WP/47321/2026; splits them into chunks with metadata; embeds them with **all-MiniLM-L6-v2**; saves a **FAISS** index (`models/assistant.faiss` + `models/assistant_chunks.json`) |
| `vector_store.py` | loads the index once; finds the chunks most similar to a question, **only** from the selected case plus general context (never another case's documents) |
| `llm_client.py` | calls an open-source LLM: local **Ollama** (default `qwen2.5:1.5b`) or any OpenAI-compatible server, configured by environment variables |
| `rag.py` | builds the prompt from the retrieved sources and the case's CCMS record, asks the LLM, and returns the answer with source references or "insufficient information" |
| `app.py` | adds `GET /assistant/health` and `POST /assistant/ask` |

The WhatsApp log has no message text (only template, masked number and status), so it is indexed as a factual summary:
10,756 messages, all `CCMS_LOGIN_OTP`, all `DELIVERED`, and no case notifications.

## LLM provider: Groq (default for deployment) or Ollama (optional, local)
The assistant uses an **open-source model hosted on Groq** through its OpenAI-compatible API. Nothing has to run on a laptop.
Settings come from environment variables or from `ai-service/.env` (gitignored; template in `.env.example`):

| variable | Groq (default) | local Ollama (optional) |
|---|---|---|
| `LLM_PROVIDER` | `openai` | `ollama` |
| `LLM_BASE_URL` | `https://api.groq.com/openai` | `http://127.0.0.1:11434` |
| `LLM_MODEL` | `openai/gpt-oss-120b` (open-weight; `LLM_REASONING_EFFORT=low`) | `qwen2.5:1.5b` |
| `LLM_API_KEY` | your Groq key, **never committed** | not needed |
| `LLM_TIMEOUT_SECONDS` | `60` | `180` |

Set the key without it ever appearing in a file you share:
```powershell
cd C:wamp64wwwccms_appai-service
Copy-Item .env.example .env
$k = Read-Host 'Paste Groq key'; (Get-Content .env) -replace '^LLM_API_KEY=.*', "LLM_API_KEY=$k" | Set-Content .env -Encoding ascii
Invoke-RestMethod http://127.0.0.1:8001/assistant/health    # after starting uvicorn: llm.reachable should be true
```
- Free-tier limits apply (requests and tokens per minute and per day). A 429 reply is shown to the officer as
  "rate limit reached, try again in a minute". No paid billing is used.
- Without a key, `/assistant/health` reports `LLM_API_KEY not configured` and `/assistant/ask` returns 503. It never shows a made-up answer.

## Answer-quality guards
- The case's **verified Phase 1 findings** are always given to the model, and the prompt says confirmed evidence outranks claims
  in tickets and conversations.
- Questions about notifications always include the **WhatsApp gateway facts**, and the prompt says login OTPs and phone calls
  are not CCMS case notifications.
- **Every date** in an answer is checked against the sources, and answers **without [S#] citations** get a warning.
- "Insufficient information" is returned when the sources do not answer the question.

## Run locally (PowerShell)
```powershell
# optional, only for LLM_PROVIDER=ollama:
#   winget install --id Ollama.Ollama --source winget ; ollama pull qwen2.5:1.5b ; ollama list
cd C:\wamp64\www\ccms_app\ai-service
.\.venv\Scripts\python.exe -m pip install -r requirements-assistant.txt --extra-index-url https://download.pytorch.org/whl/cpu
$env:PYTHONUTF8 = "1"
.\.venv\Scripts\python.exe assistant_index.py              # build the vector index once
.\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8001
Invoke-RestMethod http://127.0.0.1:8001/assistant/health    # vector_index ready + llm reachable
```

## Environment variables
| variable | default | meaning |
|---|---|---|
| `LLM_PROVIDER` | `ollama` | `ollama`, or `openai` for any OpenAI-compatible server hosting an open-source model |
| `LLM_BASE_URL` | `http://127.0.0.1:11434` | where the model server is |
| `LLM_MODEL` | `qwen2.5:1.5b` | model name on that server |
| `LLM_API_KEY` | (empty) | only if the hosted endpoint needs one |
| `LLM_TIMEOUT_SECONDS` | `180` | CPU inference is slow |

## Deployment notes
- **No Ollama needed.** Deploy this Python service with `LLM_PROVIDER=openai`, `LLM_BASE_URL=https://api.groq.com/openai`,
  `LLM_MODEL=openai/gpt-oss-120b` and `LLM_API_KEY` set as a **secret environment variable** on the host (never in git).
- Memory: about 0.5–0.8 GB (PyTorch CPU + MiniLM embeddings + FAISS). A 512 MB free instance is tight; 1 GB is comfortable.
- The vector index (`models/assistant.faiss`, `models/assistant_chunks.json`) and the routing model are small files.
  Commit them, or run `python train_model.py` and `python assistant_index.py` at build time.
- The first start downloads all-MiniLM-L6-v2 (about 90 MB) from Hugging Face, unless it is cached in the image.
