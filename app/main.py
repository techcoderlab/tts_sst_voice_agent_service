# ─────────────────────────────────────────────────────
# Module   : app/main.py
# Layer    : Presentation (API)
# ─────────────────────────────────────────────────────

import os
import warnings
import logging

# 1. To fix Mac espeak-ng-loader bug
os.environ["ESPEAK_DATA_PATH"] = "/opt/homebrew/share/espeak-ng-data"

# 2. To remove PyTorch specific warnings
warnings.filterwarnings("ignore", category=UserWarning, module="torch.nn.modules.rnn")
warnings.filterwarnings("ignore", category=FutureWarning, module="torch.nn.utils.weight_norm")

# 3. To remove phonemizer warnings
logging.getLogger("phonemizer").setLevel(logging.ERROR)


import asyncio
from fastapi import FastAPI, HTTPException, Body, UploadFile, File, Request
from fastapi.responses import Response, JSONResponse, FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, constr
from concurrent.futures import ThreadPoolExecutor

from app.services.tts_service import tts_engine
from app.services.stt_service import stt_engine
from app.core.config import settings
app = FastAPI(
    title="Headless Kokoro TTS API",
    description="Lightning fast TTS Microservice using Kokoro-82M",
    version="1.0.0"
)

# To solve the cors problem
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # or ["*"] to allow all
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

tts_executor = ThreadPoolExecutor(max_workers=settings.MAX_TTS_CONCURRENT_REQUESTS)
stt_executor = ThreadPoolExecutor(max_workers=settings.MAX_STT_CONCURRENT_REQUESTS)
stt_lock = asyncio.Lock()

# Payload
class TTSRequest(BaseModel):
    text: constr(min_length=1, max_length=5000)
    voice: str = "am_adam" # You can pass 'af_bella', 'am_michael', etc.
    speed: float = 1.0

@app.post("/v1/tts/generate")
async def generate_audio(request: TTSRequest):
    """
    Receives text and voice name, returns a binary WAV file.
    """
    try:
        # Sanitize text
        text = request.text.encode("utf-8", errors="ignore").decode("utf-8")
        
        loop = asyncio.get_running_loop()
        mp3_bytes = await loop.run_in_executor(
            tts_executor,
            tts_engine.generate_natural_mp3,
            text,
            request.voice
        )
        return Response(content=mp3_bytes, media_type="audio/mp3")

    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/v1/stt/transcribe")
async def transcribe_audio(audio: UploadFile = File(...)):
    """
    Receives an audio file (WAV, WEBM, MP3) and returns the transcribed text.
    Handles noise filtering and VAD internally.
    """
    # 🚀 THE FIX: Serialize STT requests to prevent concurrent model access crashes on MPS
    async with stt_lock:
        try:
            # P9 Data Management: Read bytes in memory, pass to service layer
            audio_bytes = await audio.read()
            
            loop = asyncio.get_running_loop()
            
            # P4 Performance: Run STT in a separate executor thread 
            # to prevent blocking the async event loop
            transcribed_text = await loop.run_in_executor(
                stt_executor,
                stt_engine.transcribe_audio_bytes,
                audio_bytes,
                audio.filename
            )
            
            return {
                "status": "success",
                "filename": audio.filename,
                "text": transcribed_text
            }

        except Exception as e:
            import logging
            logging.error(f"STT API Error: {e}")
            raise HTTPException(status_code=500, detail=str(e))

@app.get("/health")
def health_check():
    return {
        "status": "healthy",
        "engine_ready": tts_engine.initialized,
        "default_voice": settings.DEFAULT_VOICE
    }

# ─────────────────────────────────────────────────────
# Frontend Integration
# ─────────────────────────────────────────────────────

# Ensure the frontend directory exists
FRONTEND_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "frontend", "dist")

# If dist doesn't exist (dev mode), fallback to frontend source
if not os.path.exists(FRONTEND_DIR):
    FRONTEND_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "frontend")
    # Also mount public directory if in dev mode
    PUBLIC_DIR = os.path.join(FRONTEND_DIR, "public")
    if os.path.exists(PUBLIC_DIR):
        app.mount("/sounds", StaticFiles(directory=os.path.join(PUBLIC_DIR, "sounds")), name="sounds_dev")
        # For config.json, we can't easily mount a single file at root via mount() 
        # but StaticFiles will handle it if we mount PUBLIC_DIR at root
        app.mount("/", StaticFiles(directory=PUBLIC_DIR, html=True), name="public_dev")

if os.path.exists(FRONTEND_DIR):
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")