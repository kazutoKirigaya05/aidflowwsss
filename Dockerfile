# The API and the coordinator dashboard it serves. See "Hosting" in BACKEND.md.
FROM node:24-slim AS dashboard
WORKDIR /dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY dashboard/ ./
RUN npm run build

FROM python:3.13-slim
WORKDIR /srv/backend
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    DATABASE_URL=sqlite:////data/aidflow.sqlite3 AIDFLOW_PHOTO_DIR=/data/photos
COPY backend/requirements-server.txt ./
RUN pip install --no-cache-dir -r requirements-server.txt
# The photo model's packages add about 1 GB, so they are opt-in.
ARG PHOTO_MODEL=0
RUN if [ "$PHOTO_MODEL" = 1 ]; then \
      pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch torchvision; fi
COPY backend/app ./app
COPY --from=dashboard /dashboard/dist /srv/dashboard/dist
RUN useradd --uid 1000 --no-create-home aidflow && mkdir -p /data /backups && chown aidflow /data /backups
USER aidflow
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/health', timeout=4)"]
# One process: SQLite and the in-memory limits both rely on it. Forwarded
# addresses are trusted because only Caddy can reach this port.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--forwarded-allow-ips", "*"]
