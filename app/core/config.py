# ─────────────────────────────────────────────────────
# Module   : app/core/config.py
# Layer    : Application
# ─────────────────────────────────────────────────────
from pydantic_settings import BaseSettings
import torch

def get_best_device() -> str:
    if torch.cuda.is_available():
        return "cuda"
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"

class Settings(BaseSettings):
    DEVICE: str = get_best_device()
    DEFAULT_VOICE: str = "am_adam"
    MAX_TTS_CONCURRENT_REQUESTS: int = 4
    # 🚀 THE FIX: Whisper (standard) is not thread-safe on MPS. 
    # Set to 1 to ensure serialized processing and avoid memory corruption crashes.
    MAX_STT_CONCURRENT_REQUESTS: int = 1
    
    class Config:
        env_file = ".env"

settings = Settings()