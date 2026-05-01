# ─────────────────────────────────────────────────────
# Module   : app/services/tts_service.py
# Layer    : Domain
# Pillar   : P4 (Performance), P6 (Resilience), P9 (Data Management)
# ─────────────────────────────────────────────────────
import os
import io
import re
import uuid
import logging
import soundfile as sf
import numpy as np
from pydub import AudioSegment
from kokoro import KPipeline

from app.core.config import settings

class KokoroTTSEngine:
    def __init__(self):
        self.initialized = False
        self.pipeline = None
        self.sample_rate = 24000
        self.max_chunk_size = 500
        
        self._initialize_pipeline()

    def _initialize_pipeline(self):
        try:
            # Suppress noisy HF logs for cleaner observability (P7)
            logging.getLogger("huggingface_hub").setLevel(logging.ERROR)
            logging.getLogger("phonemizer").setLevel(logging.ERROR) # Suppress phonemizer warnings
            
            logging.info(f"Initializing Kokoro Pipeline on {settings.DEVICE}...")
            self.pipeline = KPipeline(
                lang_code='a', 
                device=settings.DEVICE,
                repo_id='hexgrad/Kokoro-82M' 
            ) 
            self.initialized = True
            logging.info("✅ Kokoro TTS Engine Ready!")
        except Exception as e:
            logging.error(f"🛑 Pipeline initialization failed: {e}")
            self.initialized = False
    
    def _split_text(self, text: str, max_chars: int = 500) -> list:
        """
        Splits text safely without breaking words.
        Added robust type checking and whitespace cleanup.
        """
        if not text or not isinstance(text, str):
            return []
            
        text = re.sub(r'\s+', ' ', text.strip())
        words = text.split(' ')
        chunks = []
        current_chunk = ""

        for word in words:
            if len(current_chunk) + len(word) + 1 <= max_chars:
                current_chunk += (" " if current_chunk else "") + word
            else:
                if current_chunk:
                    chunks.append(current_chunk)
                current_chunk = word
                
        if current_chunk:
            chunks.append(current_chunk)
            
        return chunks

    def _analyze_speed(self, text: str) -> float:
        """Determines prosody speed dynamically."""
        length = len(text)
        if text.strip().endswith('!'):
            return 1.3  
        if length < 50:
            return 1.1 # Adjusted to be slightly faster, not exactly 1.0
        if length > 150:
            return 0.9  
        return 0.95      

    def generate_natural_mp3(self, text: str, voice: str = "am_adam") -> bytes:
        """
        Core synthesis function. 
        Added memory cleanup, robust error handling, and clipping prevention.
        """
        if not self.initialized:
            raise RuntimeError("TTS Engine is not initialized.")

        # Safely split by [PAUSE] marker
        raw_chunks = re.split(r'(\[PAUSE\])', text)
        all_audio = []

        try:
            for chunk in raw_chunks:
                clean_chunk = chunk.strip()
                if not clean_chunk:
                    continue
                
                # Manual Silence Injection
                if clean_chunk == "[PAUSE]":
                    silence_half_second = np.zeros(int(self.sample_rate * 0.5), dtype=np.float32)
                    all_audio.append(silence_half_second)
                    continue
                
                # Split by sentence boundaries for natural pacing
                sub_sentences = re.split(r'(?<=[.!?]) +', clean_chunk)
                
                for idx, sentence in enumerate(sub_sentences):
                    clean_sentence = sentence.strip()
                    if not clean_sentence:
                        continue
                    
                    # Safety Net for long sentences
                    # If sentence is greater than 500 characters, then use _split_text
                    if len(clean_sentence) > self.max_chunk_size:
                        safe_chunks = self._split_text(clean_sentence, max_chars=self.max_chunk_size)
                    else:
                        safe_chunks = [clean_sentence]

                    # Now process these safe chunks
                    for chunk_idx, safe_chunk in enumerate(safe_chunks):
                        
                        # Speed calculation: Last sentence slow for natural ending
                        is_last = (idx == len(sub_sentences) - 1) and (chunk_idx == len(safe_chunks) - 1)
                        speed = 0.92 if is_last else self._analyze_speed(safe_chunk)
                        
                        generator = self.pipeline(safe_chunk, voice=voice, speed=speed)
                        for _, _, audio in generator:
                            if audio is not None:
                                # Ensure audio is float32 to prevent numpy type conflicts
                                if hasattr(audio, 'cpu'):
                                    audio = audio.detach().cpu().numpy()
                                
                                all_audio.append(audio.astype(np.float32))
                                
                    # Natural breath pause between sentences
                    inter_sentence_silence = np.zeros(int(self.sample_rate * 0.1), dtype=np.float32)
                    all_audio.append(inter_sentence_silence)

            if not all_audio:
                raise ValueError("No audio generated. Inference returned empty.")

            # --- Master Processing Chain (In-Memory) ---
            
            # 1. Combine
            combined_audio = np.concatenate(all_audio)
            
            # 2. Prevent Digital Clipping (Peak Normalization)
            max_amp = np.max(np.abs(combined_audio))
            if max_amp > 0.98:
                combined_audio = combined_audio * (0.98 / max_amp)

            # 3. Write to WAV Buffer
            wav_io = io.BytesIO()
            sf.write(wav_io, combined_audio, self.sample_rate, format='WAV')
            wav_io.seek(0)
            
            # 4. Enhance and Export to MP3 using PyDub
            audio_segment = AudioSegment.from_wav(wav_io)
            audio_segment = audio_segment.low_pass_filter(12000).apply_gain(+1)
            
            mp3_io = io.BytesIO()
            audio_segment.export(mp3_io, format="mp3", bitrate="192k")
            
            return mp3_io.getvalue()

        except Exception as e:
            logging.error(f"TTS Natural Generation Error: {e}")
            raise e
        finally:
            # Memory Management: Clear large lists explicitly
            all_audio.clear()
        
# Singleton initialization
tts_engine = KokoroTTSEngine()