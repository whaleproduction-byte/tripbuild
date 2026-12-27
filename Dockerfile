FROM node:24-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.14-slim
WORKDIR /app/backend
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    TRIPBUILD_DB=/data/tripbuild.sqlite3 \
    TRIPBUILD_FRONTEND_DIR=/app/frontend/dist
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY --from=frontend /app/frontend/dist /app/frontend/dist
EXPOSE 8000
CMD ["sh", "-c", "case ${TRIPBUILD_SERVICE:-site} in crm) exec uvicorn app.crm:app --host 0.0.0.0 --port ${PORT:-8000} --no-access-log ;; site) exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} ;; *) exit 2 ;; esac"]
