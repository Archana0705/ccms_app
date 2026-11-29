"""
llm_client.py - talk to an open-source LLM. Configured only by environment variables:

  LLM_PROVIDER   openai            -> any OpenAI-compatible API hosting an open-source model, e.g. Groq:
                                      LLM_BASE_URL=https://api.groq.com/openai  ->  POST .../v1/chat/completions
                 ollama (default)  -> optional local Ollama, POST {LLM_BASE_URL}/api/chat
  LLM_BASE_URL   default http://127.0.0.1:11434
  LLM_MODEL      default qwen2.5:1.5b
  LLM_API_KEY    only if the hosted endpoint needs one (never logged or returned)
  LLM_TIMEOUT_SECONDS  default 180 (CPU inference is slow)

Standard library only (urllib) - like using fetch() with no extra package.
Values can come from real environment variables or from ai-service/.env (gitignored, never committed).
"""
import json
import os
import socket
import urllib.error
import urllib.request

from pathlib import Path


def _load_dotenv():
    """Read ai-service/.env (KEY=value lines) into os.environ without overriding real env vars."""
    path = Path(__file__).resolve().parent / ".env"
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()

PROVIDER = os.environ.get("LLM_PROVIDER", "ollama").lower()
BASE_URL = os.environ.get("LLM_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
if PROVIDER == "openai" and BASE_URL.endswith("/v1"):
    BASE_URL = BASE_URL[:-3]  # accept both ".../openai" and ".../openai/v1"
MODEL = os.environ.get("LLM_MODEL", "qwen2.5:1.5b")
API_KEY = os.environ.get("LLM_API_KEY", "")
REASONING_EFFORT = os.environ.get("LLM_REASONING_EFFORT", "")  # e.g. "low" for gpt-oss reasoning models
MAX_TOKENS = int(os.environ.get("LLM_MAX_TOKENS", "700" if PROVIDER == "openai" else "300"))
# Some hosted APIs (e.g. Groq behind Cloudflare) reject the default "Python-urllib" user agent.
USER_AGENT = "ccms-case-assistant/1.0"
TIMEOUT = float(os.environ.get("LLM_TIMEOUT_SECONDS", "60" if PROVIDER == "openai" else "180"))


class LLMUnavailable(Exception):
    """The LLM server could not be reached or returned an error."""


class LLMTimeout(Exception):
    """The LLM did not answer in time."""


class LLMRateLimited(Exception):
    """Free-tier rate limit reached (HTTP 429)."""


def _post(url, body, timeout, retry=True):
    headers = {"Content-Type": "application/json", "User-Agent": USER_AGENT}
    if API_KEY:
        headers["Authorization"] = f"Bearer {API_KEY}"
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (socket.timeout, TimeoutError):
        raise LLMTimeout("LLM did not respond in time")
    except urllib.error.HTTPError as e:
        if e.code == 429:
            # Free tier: wait the time the API asks for (if short) and try once more.
            wait = float(e.headers.get("retry-after") or 0) if e.headers else 0
            if retry and 0 < wait <= 15:
                import time
                time.sleep(wait)
                return _post(url, body, timeout, retry=False)
            raise LLMRateLimited("LLM rate limit reached (free tier)")
        raise LLMUnavailable(f"LLM server returned HTTP {e.code}")
    except urllib.error.URLError as e:
        if isinstance(e.reason, (socket.timeout, TimeoutError)):
            raise LLMTimeout("LLM did not respond in time")
        raise LLMUnavailable("LLM server not reachable")


def chat(system, user, max_tokens=None):
    """Send one system + user message, return the model's text reply."""
    if PROVIDER == "openai" and "groq.com" in BASE_URL and not API_KEY:
        raise LLMUnavailable("LLM_API_KEY is not configured")
    max_tokens = max_tokens or MAX_TOKENS
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    if PROVIDER == "openai":
        body = {"model": MODEL, "messages": messages, "temperature": 0.1, "max_tokens": max_tokens}
        if REASONING_EFFORT:
            body["reasoning_effort"] = REASONING_EFFORT
        data = _post(f"{BASE_URL}/v1/chat/completions", body, TIMEOUT)
        return (data["choices"][0]["message"].get("content") or "").strip()
    data = _post(f"{BASE_URL}/api/chat",
                 {"model": MODEL, "messages": messages, "stream": False,
                  # low temperature = factual; repeat_penalty stops small models looping; num_ctx fits ~6 sources
                  "options": {"temperature": 0, "num_predict": max_tokens, "repeat_penalty": 1.2, "num_ctx": 4096}}, TIMEOUT)
    return data["message"]["content"].strip()


def status():
    """Cheap reachability check (does not generate text)."""
    if PROVIDER == "openai" and "groq.com" in BASE_URL and not API_KEY:
        return {"reachable": False, "provider": PROVIDER, "model": MODEL, "model_available": False, "reason": "LLM_API_KEY not configured"}
    url = f"{BASE_URL}/v1/models" if PROVIDER == "openai" else f"{BASE_URL}/api/tags"
    headers = {"User-Agent": USER_AGENT, **({"Authorization": f"Bearer {API_KEY}"} if API_KEY else {})}
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=3) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        names = [m.get("id") or m.get("name") for m in (data.get("models") or data.get("data") or [])]
        return {"reachable": True, "provider": PROVIDER, "model": MODEL,
                "model_available": any(n == MODEL or str(n).startswith(MODEL) for n in names)}
    except Exception:
        return {"reachable": False, "provider": PROVIDER, "model": MODEL, "model_available": False}
