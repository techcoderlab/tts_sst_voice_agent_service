# ─────────────────────────────────────────────────────
# Stage 1: Build Frontend
# ─────────────────────────────────────────────────────
FROM node:20-slim AS frontend-builder
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ─────────────────────────────────────────────────────
# Stage 2: Build Python Dependencies
# ─────────────────────────────────────────────────────
FROM python:3.11-slim AS python-builder

WORKDIR /install
COPY requirements.txt .

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Install dependencies into a specific directory to keep final image clean
# Using --no-cache-dir to keep the builder stage small too
RUN pip install --no-cache-dir --prefix=/install torch torchaudio --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir --prefix=/install -r requirements.txt

# ─────────────────────────────────────────────────────
# Stage 3: Final Production Image
# ─────────────────────────────────────────────────────
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    DEBIAN_FRONTEND=noninteractive \
    PYTHONPATH=/workspace

WORKDIR /workspace

# Runtime dependencies only (no build-essential)
RUN apt-get update && apt-get install -y --no-install-recommends \
    espeak-ng \
    libsndfile1 \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Copy installed python packages from builder
COPY --from=python-builder /install /usr/local

# Bake in the small spaCy model (it's only ~12MB) to prevent startup lag
# We don't bake Whisper models here to keep image size small; they are cached via volumes
RUN python -m spacy download en_core_web_sm || true

# Copy backend
COPY ./app /workspace/app

# Copy built frontend (including config.json and sounds from public folder)
COPY --from=frontend-builder /build/dist /workspace/frontend/dist

EXPOSE 8000

# Metadata
LABEL maintainer="Antigravity" \
      description="Optimized TTS/STT Microservice"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]