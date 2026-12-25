# syntax=docker/dockerfile:1
# Build context: ai-services/ (spec 052: runtime pinado, usuario nao-root)

FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PIP_NO_CACHE_DIR=1

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app

RUN groupadd --system --gid 1001 ai && \
    useradd --system --uid 1001 --gid ai ai && \
    chown -R ai:ai /app
USER ai

EXPOSE 8000

HEALTHCHECK --interval=20s --timeout=10s --start-period=20s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

# VPS: bind host 127.0.0.1:9402 -> container 8000 via docker-compose.vps.yml
