# ─────────────────────────────────────────────────────
# Module   : app/services/stt_service.py
# Layer    : Domain
# Pillar   : P4 (Performance - ZERO DISK I/O), P6 (Resilience)
# ─────────────────────────────────────────────────────
import torch
import os
# 🚀 THE FIX: Tell PyTorch to fallback to CPU for unsupported MPS operations
os.environ["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"

import re
import string
import unicodedata
import logging
import numpy as np
import whisper
import scipy.signal as signal
from wordfreq import zipf_frequency
import ffmpeg  # Make sure ffmpeg-python is installed

from app.core.config import settings

class WhisperSTTEngine:
    def __init__(self):
        # Configuration & Thresholds
        self.model_name = "small" # 🚀 Next step: Migrate to faster-whisper
        self.model_language = "en"
        self.sample_rate = 16000
        
        # 60 sec segments (in samples)
        self.segment_length_samples = 60 * self.sample_rate 
        
        self.min_rms_threshold = 0.015
        self.cough_rms_threshold = 0.05
        self.short_audio_threshold = 0.6
        self.min_snr_db = 15
        self.min_band_energy_ratio = 0.25
        self.min_text_length = 6
        self.min_word_count = 2
        
        self.common_short_words = {
            "yes", "yeah", "yep", "ok", "okay", "sure", "no", "nope", "nah",
            "thanks", "thank you", "hi", "hello", "hey", "yo", "goodbye", "bye",
            "wow", "oh", "oops", "whoa", "hm", "hmm", "uh", "eh", "wait", "really",
            "sounds good", "got it", "understood", "i see", "all right", "noted"
        }
        
        self.initialized = False
        self.model = None
        self.vad_model = None
        self.get_speech_timestamps = None
        
        self._initialize_pipeline()

    def _initialize_pipeline(self):
        try:
            device = settings.DEVICE
            
            logging.info(f"🚀 Loading Whisper model '{self.model_name}' on {device}...")
            
            try:
                self.model = whisper.load_model(self.model_name, device=device)
            except Exception as mps_err:
                if device == "mps":
                    logging.warning(f"⚠️ MPS failed for Whisper, falling back to CPU: {mps_err}")
                    self.model = whisper.load_model(self.model_name, device="cpu")
                else:
                    raise mps_err

            
            logging.info("🚀 Loading Silero VAD model (CPU Force)...")
            # Silero VAD has known sparse tensor bugs on MPS. We force it to CPU globally.
            vad_model, utils = torch.hub.load(
                repo_or_dir="snakers4/silero-vad", 
                model="silero_vad", 
                trust_repo=True,
                onnx=False # Use torch instead of ONNX for easier device management
            )
            self.vad_model = vad_model.to("cpu")
            
            # Unpack utilities
            (self.get_speech_timestamps, _, self.read_audio, *_) = utils
            
            self.initialized = True
            logging.info("✅ STT Engine Ready (In-Memory Mode)!")
            
        except Exception as e:
            logging.error(f"🛑 STT Pipeline initialization failed: {e}")
            self.initialized = False

    # --- IN-MEMORY PROCESSING LOGIC ---

    def _bytes_to_numpy_array(self, audio_bytes: bytes) -> np.ndarray:
        """
        Converts raw WEBM/WAV bytes directly into a 16kHz Float32 NumPy array in RAM.
        Bypasses disk storage completely.
        """
        try:
            # ffmpeg pipe streaming
            out, _ = (
                ffmpeg.input('pipe:0')
                .output('pipe:1', format='f32le', acodec='pcm_f32le', ac=1, ar=self.sample_rate)
                .run(input=audio_bytes, capture_stdout=True, capture_stderr=True)
            )
        except ffmpeg.Error as e:
            raise RuntimeError(f"FFmpeg in-memory conversion failed: {e.stderr.decode()}")

        # Convert raw byte output to Float32 NumPy array
        # 🚀 THE FIX: Use .copy() to ensure the array is writable and owns its memory
        # to avoid PyTorch "non-writable tensor" warnings and potential double-free crashes.
        return np.frombuffer(out, np.float32).copy()

    def _is_speech_segment_array(self, audio_np: np.ndarray) -> bool:
        """Silero VAD check using in-memory array."""
        if audio_np.size == 0:
            return False
            
        # Convert NumPy to Torch Tensor as expected by Silero
        tensor = torch.from_numpy(audio_np)
        speech_timestamps = self.get_speech_timestamps(tensor, self.vad_model, sampling_rate=self.sample_rate)
        return len(speech_timestamps) > 0

    def _analyze_audio_array(self, samples: np.ndarray) -> dict:
        """Quality analysis (RMS, SNR) directly on NumPy array, bypassing PyDub."""
        if samples.size == 0:
            return {"ignore": True, "reason": "empty"}

        duration = len(samples) / self.sample_rate
        rms = np.sqrt(np.mean(samples**2))

        is_silence = rms < self.min_rms_threshold
        is_cough_like = rms > self.cough_rms_threshold and duration < self.short_audio_threshold
        is_too_short = duration < 0.4

        # SNR Calculation
        noise_est = np.percentile(np.abs(samples), 10)
        snr = 20 * np.log10((rms + 1e-9) / (noise_est + 1e-9))
        is_low_snr = snr < self.min_snr_db

        # Speech band energy calculation (300-3400 Hz)
        freqs, psd = signal.welch(samples, fs=self.sample_rate)
        band_mask = (freqs >= 300) & (freqs <= 3400)
        speech_energy = np.trapz(psd[band_mask], freqs[band_mask])
        total_energy = np.trapz(psd, freqs)
        band_ratio = speech_energy / max(total_energy, 1e-9)
        is_low_band_energy = band_ratio < self.min_band_energy_ratio

        ignore = is_silence or is_cough_like or is_too_short or is_low_snr or is_low_band_energy
        
        reason = None
        if ignore:
            if is_silence: reason = "silence"
            elif is_cough_like: reason = "cough-like"
            elif is_too_short: reason = "too short"
            elif is_low_snr: reason = "low SNR"
            elif is_low_band_energy: reason = "low speech-band energy"

        return {
            "rms": float(rms),
            "duration": float(duration),
            "snr_db": float(snr),
            "ignore": ignore,
            "reason": reason,
        }

    # --- TEXT PROCESSING (Same as before) ---
    
    def _post_process_text(self, text: str) -> str:
        text = re.sub(r'\b(\w+)( \1){2,}\b', r'\1', text)
        return re.sub(r'\s+', ' ', text).strip()

    def _is_meaningful_text(self, text: str) -> bool:
        # ... (Your existing filtering logic remains identical here) ...
        if not text: return False
        stripped = text.strip().lower()
        normalized = stripped.rstrip(string.punctuation).strip()
        
        if normalized in self.common_short_words: return True
        if len(stripped) < self.min_text_length: return False
            
        words = stripped.split()
        if len(words) < self.min_word_count: return False
            
        valid_chars = [c for c in stripped if c.isalpha()]
        if not valid_chars: return False
            
        alpha_ratio = len(valid_chars) / max(len(stripped.replace(" ", "")), 1)
        if alpha_ratio < 0.8: return False
            
        letters = [c for c in text if c.isalpha()]
        latin_letters = [c for c in letters if "LATIN" in unicodedata.name(c, "")] if letters else []
        is_mostly_latin = (len(latin_letters) / len(letters) > 0.8) if letters else False
        
        scripts = set()
        for c in text:
            name = unicodedata.name(c, "")
            if "LATIN" in name: scripts.add("LATIN")
            elif "HANGUL" in name: scripts.add("HANGUL")
            elif "CJK" in name: scripts.add("CJK")
            elif c.isalpha(): scripts.add("OTHER")
            
        has_mixed_scripts = len(scripts) > 1
        if has_mixed_scripts or not is_mostly_latin: return False
            
        words_regex = re.findall(r'\b\w+\b', text)
        if words_regex:
            valid_eng = sum(1 for w in words_regex if zipf_frequency(w.lower(), "en") > 2)
            eng_ratio = valid_eng / len(words_regex)
            if len(words) > 1 and eng_ratio < 0.7: return False
                
        return True

    # --- CORE PUBLIC METHOD ---

    def transcribe_audio_bytes(self, audio_bytes: bytes, original_filename: str = "") -> str:
        """
        Processes audio bytes entirely in RAM. ZERO disk usage.
        """
        if not self.initialized:
            raise RuntimeError("STT Engine not initialized.")

        try:
            # 1. Decode bytes to NumPy array in memory
            audio_np = self._bytes_to_numpy_array(audio_bytes)
            
            if audio_np.size == 0:
                logging.warning("STT: Decoded audio array is empty.")
                return ""

            # 2. VAD Check directly on array
            if not self._is_speech_segment_array(audio_np):
                logging.info("STT: No speech detected via VAD.")
                return ""

            # 3. Audio Quality Analysis on array
            analysis = self._analyze_audio_array(audio_np)
            if analysis["ignore"]:
                logging.info(f"STT: Ignored before Whisper: {analysis['reason']} (RMS={analysis.get('rms', 0):.4f})")
                return ""

            # 4. Split array in memory (instead of disk files) and transcribe
            final_text = ""
            total_samples = len(audio_np)
            
            for start in range(0, total_samples, self.segment_length_samples):
                # Slice the numpy array for the chunk
                end = min(start + self.segment_length_samples, total_samples)
                chunk_np = audio_np[start:end]
                
                # Whisper natively accepts 1D float32 numpy arrays!
                result = self.model.transcribe(chunk_np, language=self.model_language, fp16=False)
                text_chunk = self._post_process_text(result["text"].strip())

                if not self._is_meaningful_text(text_chunk):
                    logging.info(f"STT: Filtered chunk -> {text_chunk!r}")
                else:
                    final_text += text_chunk + " "

            # 5. Final Evaluation
            final_text = final_text.strip()
            if not self._is_meaningful_text(final_text):
                logging.info(f"STT: Final filtered out -> {final_text!r}")
                return ""

            return final_text

        except Exception as e:
            logging.error(f"STT In-Memory Processing error: {e}")
            raise e

# Instantiate as Singleton
stt_engine = WhisperSTTEngine()