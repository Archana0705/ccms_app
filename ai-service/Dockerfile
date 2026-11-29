# CCMS AI service (FastAPI): routing model + Case Assistant (MiniLM + FAISS, LLM via Groq).
# Build context = repository root (it needs ../ccms-case-study and ../analysis).
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONUTF8=1 HF_HOME=/app/hf-cache PIP_NO_CACHE_DIR=1
WORKDIR /app/ai-service
# CPU-only PyTorch (no CUDA download), then the rest
RUN pip install torch --index-url https://download.pytorch.org/whl/cpu
COPY ai-service/requirements.txt ai-service/requirements-assistant.txt ./
RUN pip install -r requirements.txt && pip install sentence-transformers faiss-cpu
# Bake the embedding model into the image (no download at runtime)
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('sentence-transformers/all-MiniLM-L6-v2')"
COPY ccms-case-study/ /app/ccms-case-study/
COPY analysis/ /app/analysis/
COPY ai-service/ ./
ENV HF_HUB_OFFLINE=1
# Railway private networking is IPv6: bind to "::". PORT is set by Railway (default 8001).
CMD ["sh", "-c", "uvicorn app:app --host :: --port ${PORT:-8001}"]
