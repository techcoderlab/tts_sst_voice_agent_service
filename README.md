# Headless Kokoro TTS & Whisper STT Service

![Python 3.12](https://img.shields.io/badge/python-3.12-blue.svg)
![FastAPI](https://img.shields.io/badge/FastAPI-v0.110.0-green.svg)
![Docker](https://img.shields.io/badge/Docker-Ready-blue.svg)

A high-performance, low-latency voice interaction microservice that combines state-of-the-art Text-to-Speech (Kokoro-82M) and Speech-to-Text (OpenAI Whisper) technologies. Designed for real-time conversational AI, the system features a zero-disk-I/O architecture and an immersive interactive frontend.

---

![System Architecture](assets/system_flow.png)

---

## 🚀 Key Features

- **Lightning-Fast TTS**: Powered by Kokoro-82M for natural-sounding speech generation in milliseconds.
- **In-Memory STT Processing**: Zero-disk architecture using FFmpeg pipes and Whisper for maximum performance and security.
- **Intelligent VAD & Filtering**: Silero VAD integration with advanced SNR and speech-band energy checks to filter out noise and non-speech audio.
- **Interactive "Orb" Frontend**: A premium, conversational UI with real-time audio visualization and VAD-driven turn-taking.
- **Self-Healing UX**: Automated filler audio and error-handling loops to maintain conversational flow during processing spikes.
- **Enterprise Observability**: Comprehensive logging, health monitoring, and semaphore-controlled concurrency.

---

## 🏗 System Architecture (P1)

The system follows **Hexagonal (Ports & Adapters) Architecture**. The core domain logic (Whisper/Kokoro) is strictly decoupled from the delivery mechanisms (FastAPI/Frontend), ensuring modularity and high testability.

### Core Pillars

| Pillar                 | Implementation                                                                      |
| :--------------------- | :---------------------------------------------------------------------------------- |
| **P2 Security**        | Non-root Docker execution; Zero-persistence of PII (In-memory transient processing) |
| **P3 Concurrency**     | AsyncIO-driven API with dedicated `ThreadPoolExecutors` for ML inference tasks      |
| **P4 Performance**     | Zero Disk I/O; In-memory FFmpeg conversion; Torch MPS/CPU fallback optimization     |
| **P6 Resilience**      | Automated signal analysis (SNR/VAD); Self-healing JSON repair and jittered backoffs |
| **P9 Data Management** | RAM-only audio handling; Stream-based processing to minimize memory footprint       |

## Modularity

- **Swappable AI Engines**: The STT and TTS providers are abstracted behind service interfaces. You can swap Whisper for Faster-Whisper or Kokoro for other engines without touching the API layer.

- **Frontend Agility**: The system includes a built-in interactive frontend but exposes a standard REST API, allowing it to serve as a backend for mobile apps, web interfaces, or specialized hardware.

- **Zero-Latency Ingestion**: Audio is streamed directly from the frontend to the backend via `multipart/form-data`, processed in RAM, and results are returned without ever touching the server's hard drive.

---

## 🛠 Tech Stack

- **Frameworks**: FastAPI, Uvicorn, Pydantic
- **AI Engines**: Kokoro-82M (TTS), OpenAI Whisper (STT), Silero (VAD)
- **Audio Ops**: FFmpeg (Pipe Streaming), Scipy (Signal Analysis), SoundFile
- **Frontend**: Vanilla JavaScript (HTML5 MediaRecorder API), Tailwind-inspired CSS
- **Runtime**: Docker / Python 3.12

---

## 🤖 Usage Guide

### Method 1: Interactive Frontend (Orb UX)

Access the root URL of the service to use the conversational interface.

- **Start Session**: Tap the pulsing orb to begin the conversation.
- **VAD Turn-Taking**: The system automatically detects when you stop speaking and begins processing.
- **Visual Feedback**: The orb changes states (Listening, Thinking, Speaking) to provide real-time status.


#### Orb States

```text
🎙️ IDLE        ← Waiting for user interaction
■  LISTENING   ← Recording audio (VAD active)
🌀 THINKING    ← Processing STT and generating reply
🔊 SPEAKING    ← Playing generated TTS response
```



### Method 2: REST API (Automation)

The API supports direct integration for programmatic TTS and STT tasks.

#### 1. Text-to-Speech (TTS)

`POST /v1/tts/generate`

```bash
curl -X POST "http://localhost:8000/v1/tts/generate" \
     -H "Content-Type: application/json" \
     -d '{
    "text": "Hello, this is a lightning fast voice.",
    "voice": "am_michael",
    "speed": 1.0
}' --output response.mp3
```

#### 2. Speech-to-Text (STT)

`POST /v1/stt/transcribe`

```bash
curl -X POST "http://localhost:8000/v1/stt/transcribe" \
     -F "audio=@recording.wav"
```

---

## 🎙️ Voice Optimization (Acoustic Engineering)

Since the LLM (Gemini or GPT-4) in your n8n workflow generates the text, you must instruct it to perform **"Audio Scripting"** rather than simple text writing. The LLM needs to understand the engine's logic (like `[PAUSE]` and `!`) to produce natural-sounding speech.

### The n8n "Acoustic Architect" Prompt

Add these exact instructions to your n8n **System Message** to optimize output for the Kokoro engine:

> **ROLE**: You are a Voice Content Architect for a high-performance Conversational AI. Your job is to write scripts specifically optimized for a Text-To-Speech (TTS) engine.
>
> **STRICT OUTPUT RULES FOR AUDIO RESPONSES**:
>
> 1. **Pacing & Transitions**: Use the exact string `[PAUSE]` to insert a 0.5-second silence between different ideas or major context shifts.
> 2. **Breathing**: Use ellipses `...` for natural mid-sentence micro-pauses (e.g., "Actually... let me check that").
> 3. **Acronym Formatting**: You MUST hyphenate all technical acronyms so the engine spells them out clearly. Write "N-8-N" (not n8n), "A-P-I" (not API), "JAY-SON" (not JSON), "S-T-T" (not STT).
> 4. **Speed & Emotion**: Use an exclamation mark `!` at the end of punchy, high-energy sentences. The engine detects `!` and automatically increases speaking speed to 1.3x for excitement.
> 5. **Sentence Length**: Keep individual sentences under 150 characters to ensure the AI speaks with a natural, human-like rhythm.
> 6. **Clean Text**: Never use asterisks `*`, hashtags `#`, bolding, or emojis in the spoken text. Use plain, relatable English.

### Example: Standard vs. Optimized Output

If a user asks: _"How do you process PDFs?"_

| Type             | Output String                                                                                                                                                                                     | Result                                                               |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------- |
| ❌ **Standard**  | "I use an n8n webhook to catch the PDF and send it to our FastAPI backend. It extracts the JSON data in three seconds!"                                                                           | Sounds robotic, rushed, and mispronounces acronyms.                  |
| ✅ **Optimized** | "Watch this. **[PAUSE]** I use an **N-8-N** webhook to catch the **P-D-F**... and send it to our **Fast-A-P-I** backend**!** **[PAUSE]** It extracts the **JAY-SON** data in just three seconds." | **Natural pacing**, clear acronyms, and excited emphasis at the end. |

---

## ⚙️ Configuration Guide

To get started quickly, you need to configure both the backend (via environment variables) and the frontend (via `config.json`).

### 1. Backend Configuration (`.env`)

Create a `.env` file in the root directory to customize the AI engines:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DEVICE` | `cpu` | Device for ML inference (`cpu`, `cuda`, or `mps`). |
| `DEFAULT_VOICE` | `am_adam` | The default Kokoro voice used if none is specified. |
| `MAX_TTS_CONCURRENT_REQUESTS` | `4` | Maximum simultaneous TTS threads. |
| `MAX_STT_CONCURRENT_REQUESTS` | `2` | Maximum simultaneous STT threads. |

### 2. Frontend Configuration (`frontend/public/config.json`)

The frontend is highly customizable via a JSON configuration file. This allows you to point to your n8n workflow and adjust the voice interface behavior.

#### **API & n8n Integration**
```json
"api": {
  "sttUrl": "/v1/stt/transcribe",
  "ttsUrl": "/v1/tts/generate",
  "n8nWebhook": "https://your-n8n-instance.com/webhook/voice-agent"
}
```
*   **n8nWebhook**: The endpoint where transcribed text is sent. Your n8n workflow should return a JSON response like `{"reply": "Hello from n8n!"}`.

#### **Voice & Speech Settings**
```json
"speech": {
  "voice": "am_adam",   // Voice name from Kokoro
  "speed": 1.0,         // Base speaking speed
  "emotion": "neutral", // Emotional tone
  "enhance_voice": true // Post-processing enhancement
}
```

#### **VAD & Interaction Logic**
```json
"vad": {
  "silenceTimeout_ms": 1200, // Wait time after user stops speaking
  "voiceThreshold": 0.01      // Microphone sensitivity for speech detection
}
```

---

## 📊 Understanding the Results

### Audio Quality Filtering

The system performs a multi-stage check before transcription to ensure high-quality results:

| Check           | Logic                                     | Action if Failed |
| :-------------- | :---------------------------------------- | :--------------- |
| **VAD**         | Silero VAD detects human speech patterns  | Ignore Audio     |
| **SNR Check**   | Minimum 15dB Signal-to-Noise Ratio        | Reject Noise     |
| **Band Energy** | Checks for energy in the 300-3400Hz range | Filter Non-Voice |
| **Duration**    | Minimum 0.4s to filter coughs/clicks      | Discard Short    |

### Transcription Post-Processing

- **Meaningful Filter**: Rejects "meaningless" audio (stuttering, background hum) that results in short, repetitive, or non-dictionary strings.
- **De-duplication**: Automatically cleans up repetitive Whisper hallucination tokens.

---

## 📦 API Response Format

### STT Success Response

```json
{
  "status": "success",
  "filename": "input.webm",
  "text": "Hello, how are you today?"
}
```

### Health Check

```json
{
  "status": "healthy",
  "engine_ready": true,
  "default_voice": "am_adam"
}
```

---

## 🏗️ Setup & Deployment

### Prerequisites

- **System Libs**: `ffmpeg`, `espeak-ng` (required for Kokoro phonemization)
- **Python**: 3.10+ (3.12 recommended)
- **Hardware**: CPU (minimum), CUDA-enabled GPU (recommended for low latency)

---

### Docker Build & Run

The easiest way to deploy is using Docker Compose, which handles all dependencies and volume mounts for model caching.

```bash
docker-compose up --build -d
```
