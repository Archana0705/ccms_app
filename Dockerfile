# CCMS web service: React build served by the Node/Express API. Build context = repository root.
FROM node:20-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:20-slim
ENV NODE_ENV=production
WORKDIR /app
COPY backend/package*.json backend/
RUN cd backend && npm ci --omit=dev
COPY backend/ backend/
COPY --from=frontend /app/frontend/dist frontend/dist
# Data the backend reads at runtime: the case-study pack and the Phase 1 analysis
COPY ccms-case-study/ ccms-case-study/
COPY analysis/ analysis/
WORKDIR /app/backend
# migrate + seed + import are idempotent (ON CONFLICT DO NOTHING), so every start is safe
CMD ["npm", "run", "start:prod"]
