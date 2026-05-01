document.addEventListener("DOMContentLoaded", () => {
  // --- DOM ELEMENTS ---
  const orb = document.getElementById("orb");
  const endCallBtn = document.getElementById("endCallBtn");
  const statusText = document.getElementById("statusText");
  const conversation = document.getElementById("conversation");
  const speakingIndicator = document.getElementById("speakingIndicator");

  // --- CONFIG & STATE ---
  let config = {};
  let state = {
    mode: "IDLE", // IDLE, LISTENING, PROCESSING, SPEAKING
    stream: null,
    audioContext: null,
    analyser: null,
    mediaRecorder: null,
    audioChunks: [],
    silenceTimeout: null,
    animationFrameId: null,
    sessionId: null,
    currentTurnId: null,
    currentReplyAudio: null,
    currentFillerAudio: null,
    processingTimeout: null,
    agentAnimFrameId: null,
  };

  // --- NEW: Temporary Status Helper Globals ---
  let originalStatusText = "";
  let statusTimeout = null;

  // --- INITIALIZATION ---
  async function initializeApp() {
    orb.style.pointerEvents = "none";
    orb.style.opacity = "0.5";
    statusText.textContent = "Loading...";

    try {
      const response = await fetch("config.json");
      if (!response.ok) throw new Error("config.json not found (check path)");
      config = await response.json();

      for (let i = 0; i < 7; i++) {
        const bar = document.createElement("div");
        bar.className = "wave-bar";
        speakingIndicator.appendChild(bar);
      }

      orb.addEventListener("click", handleOrbClick);
      orb.addEventListener("touchstart", (e) => {
        // Use touchstart for faster response on mobile
        handleOrbClick(e);
      }, { passive: true });

      endCallBtn.style.display = "none"; // Hide old button

      orb.style.pointerEvents = "auto";
      orb.style.opacity = "1";
      updateUI();
    } catch (err) {
      console.error("Initialization failed:", err);
      statusText.textContent = `Error: ${err.message}`;
    }
  }

  // // --- Orb Click Handler ---
  // function handleOrbClick() {
  //   if (state.mode === "IDLE") {
  //     startSession();
  //   } else if (state.mode === "LISTENING") {
  //     console.log("[USER] Orb clicked, forcing process.");
  //     stopListeningAndProcess(); // Manually finish turn
  //   } else if (state.mode === "PROCESSING" || state.mode === "SPEAKING") {
  //     console.log("[USER] Orb clicked, showing 'please wait' message.");
  //     showTemporaryStatus("Please wait, I'm processing...");
  //   } else {
  //     // Failsafe, should not be reachable if logic is correct
  //     console.log("[USER] Orb clicked in unknown state, ending session.");
  //     endSession();
  //   }
  // }

  // --- 💥 NEW, CORRECTED Orb Click Handler ---
  /**
   * Handles all clicks/taps on the main orb.
   * - IDLE: Starts the session.
   * - ANY OTHER STATE: Ends the session.
   */
  function handleOrbClick(e) {
    console.log(`[USER-GESTURE-DEBUG-V3] Orb ${e ? e.type : "clicked"} in state: ${state.mode}`);

    // --- MOBILE FIX: Initialize/Resume AudioContext directly in the user gesture handler ---
    if (!state.audioContext) {
      try {
        state.audioContext = new (window.AudioContext ||
          window.webkitAudioContext)();
        console.log("[AUDIO] AudioContext initialized.");
      } catch (err) {
        console.error("Failed to create AudioContext:", err);
      }
    }
    if (state.audioContext && state.audioContext.state === "suspended") {
      state.audioContext.resume();
    }

    if (state.mode === "IDLE") {
      startSession();
    } else {
      console.log(`[USER] Ending session from state: ${state.mode}`);
      endSession();
    }
  }

  // --- Temporary Status Message Helper ---
  function showTemporaryStatus(message, duration = 2000) {
    if (statusTimeout) {
      clearTimeout(statusTimeout);
      statusText.textContent = originalStatusText;
      statusText.style.color = "";
    }
    originalStatusText = statusText.textContent;
    statusText.textContent = message;
    statusText.style.color = "#FCD34D"; // yellow-400

    statusTimeout = setTimeout(() => {
      statusText.textContent = originalStatusText;
      statusText.style.color = "";
      statusTimeout = null;
      originalStatusText = "";
    }, duration);
  }

  // --- SESSION MANAGEMENT ---
  const startSession = async () => {
    if (state.mode !== "IDLE") return;
    state.sessionId = `session-${Date.now()}`;
    console.log(`[SESSION] Started: ${state.sessionId}`);
    statusText.textContent = "Connecting..."; // <-- This is what you see

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const errorMsg = "Microphone access blocked: Mobile browsers REQUIRE HTTPS to access the microphone. Please use an HTTPS tunnel (like ngrok) or access from a desktop on localhost.";
        alert(errorMsg);
        throw new Error(errorMsg);
      }
      state.stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // --- MOBILE FIX: Reuse the AudioContext initialized in the click handler ---
      if (!state.audioContext) {
        state.audioContext = new (window.AudioContext ||
          window.webkitAudioContext)();
      }
      if (state.audioContext.state === "suspended") {
        await state.audioContext.resume();
      }

      const source = state.audioContext.createMediaStreamSource(state.stream);
      state.analyser = state.audioContext.createAnalyser();
      state.analyser.fftSize = 2048;
      const destination = state.audioContext.createMediaStreamDestination();
      source.connect(state.analyser);
      state.analyser.connect(destination);

      const options = { mimeType: "audio/webm" };
      if (!MediaRecorder.isTypeSupported(options.mimeType)) {
        console.warn(
          `[WARN] ${options.mimeType} not supported. Trying default.`,
        );
        delete options.mimeType;
      }
      state.mediaRecorder = new MediaRecorder(destination.stream, options);

      state.mediaRecorder.ondataavailable = (e) =>
        state.audioChunks.push(e.data);
      state.mediaRecorder.onstop = processAudio;

      startVADLoop();

      // --- 💥 FIX #1: Set state to LISTENING *before* calling startListeningTurn ---
      state.mode = "LISTENING";
      startListeningTurn(); // This function will now just start the recorder

      // This log is now just for debugging, updateUI() in startListeningTurn handles the text
      console.log(
        "[DEBUG] 12. First listening turn started. UI should update.",
      );
    } catch (err) {
      console.error("[CRITICAL ERROR] startSession failed:", err);
      if (err.name === "NotAllowedError" || err.name === "SecurityError") {
        statusText.textContent = "Error: Microphone permission was denied.";
      } else if (err.name === "NotFoundError") {
        statusText.textContent = "Error: No microphone was found.";
      } else {
        statusText.textContent = `Error: ${err.message}`;
      }
      state.mode = "IDLE";
      updateUI();
    }
  };

  const endSession = () => {
    if (state.mode === "IDLE") return;
    console.log("[SESSION] Ended");
    state.mode = "IDLE";

    cancelAnimationFrame(state.animationFrameId);
    state.animationFrameId = null;
    clearTimeout(state.silenceTimeout);
    state.silenceTimeout = null;
    stopProcessingUX();
    stopAllAudio();

    if (state.mediaRecorder && state.mediaRecorder.state === "recording") {
      state.mediaRecorder.stop();
    }
    if (state.stream) state.stream.getTracks().forEach((t) => t.stop());
    if (state.audioContext && state.audioContext.state !== "closed") {
      state.audioContext.close();
    }

    Object.assign(state, {
      stream: null,
      audioContext: null,
      analyser: null,
      mediaRecorder: null,
      audioChunks: [],
      sessionId: null,
      currentTurnId: null,
    });
    updateUI();
  };

  // --- CORE CONVERSATIONAL LOOP ---
  function startVADLoop() {
    if (!state.analyser) {
      console.error("VAD loop cannot start, analyser node is missing.");
      return;
    }
    const dataArray = new Float32Array(state.analyser.fftSize);

    const detectVoiceActivity = () => {
      // --- 💥 FIX #2: Corrected VAD loop logic ---
      if (state.mode === "IDLE") {
        state.animationFrameId = null; // Kill the loop
        return;
      }

      // Always request the next frame first
      state.animationFrameId = requestAnimationFrame(detectVoiceActivity);

      // Only perform VAD checks if we are in the LISTENING state
      if (state.mode !== "LISTENING") {
        return;
      }
      // --- End Fix ---

      try {
        state.analyser.getFloatTimeDomainData(dataArray);
        let rms = 0;
        for (let i = 0; i < dataArray.length; i++)
          rms += dataArray[i] * dataArray[i];
        rms = Math.sqrt(rms / dataArray.length);

        if (!config.vad) {
          console.error("VAD config not loaded!");
          return; // Don't loop if config is missing
        }

        const isSpeaking = rms > config.vad.voiceThreshold;

        if (isSpeaking) {
          orb.classList.add("speaking-pulse");
          clearTimeout(state.silenceTimeout);
          state.silenceTimeout = setTimeout(
            stopListeningAndProcess,
            config.vad.silenceTimeout_ms,
          );
        } else {
          orb.classList.remove("speaking-pulse");
        }
      } catch (err) {
        console.error("Error in VAD loop:", err);
      }
    };
    // Start the loop
    state.animationFrameId = requestAnimationFrame(detectVoiceActivity);
  }

  /**
   * Starts a new "turn" for the user to speak.
   */
  function startListeningTurn() {
    // --- 💥 FIX #3: Simplified this function ---
    // Removed the bad `if (state.mode === "IDLE")` check.
    // The caller is now responsible for setting the state.

    if (state.mode !== "LISTENING") {
      console.warn(`startListeningTurn called in invalid state: ${state.mode}`);
      return;
    }
    if (!state.mediaRecorder) {
      console.error("Cannot listen, mediaRecorder is not initialized.");
      return;
    }

    console.log("[TURN] Listening...");
    state.currentTurnId = `turn-${Date.now()}`;
    state.audioChunks = [];
    state.mediaRecorder.start();
    updateUI(); // This will now correctly set text to "Listening..."
  }

  function stopListeningAndProcess() {
    if (state.mode !== "LISTENING") return;
    if (state.mediaRecorder && state.mediaRecorder.state === "recording") {
      console.log("[VAD] Silence detected. Processing...");
      state.mode = "PROCESSING";
      updateUI();
      state.mediaRecorder.stop();
    }
  }

  const processAudio = async () => {
    try {
      if (!state.audioChunks || state.audioChunks.length === 0) {
        console.log("[PROCESS] No audio recorded.");
        if (state.mode !== "IDLE") startListeningTurn();
        return;
      }

      const audioBlob = new Blob(state.audioChunks, { type: "audio/webm" });
      const currentTurnId = state.currentTurnId;

      if (await isSilentAudio(audioBlob)) {
        console.log("[PROCESS] Audio rejected (silent/noise).");
        if (state.mode !== "IDLE" && state.currentTurnId === currentTurnId) {
          state.mode = "LISTENING"; // Go back to listening
          startListeningTurn();
        }
        return;
      }

      state.mode = "PROCESSING";
      updateUI();
      const rawTranscription = await runSTT(audioBlob, currentTurnId);
      if (rawTranscription === null) {
        if (state.mode !== "IDLE" && state.currentTurnId === currentTurnId)
          speakError("stt");
        return;
      }

      const transcription = handleTranscription(rawTranscription);
      if (!transcription) {
        console.log("[PROCESS] Invalid transcription. Restarting.");
        if (state.mode !== "IDLE" && state.currentTurnId === currentTurnId) {
          state.mode = "LISTENING"; // Go back to listening
          startListeningTurn();
        }
        return;
      }

      appendMessage("user", transcription);
      startProcessingUX(currentTurnId);

      const reply = await runN8N(transcription, currentTurnId);
      stopProcessingUX();

      if (reply === null) {
        if (state.mode !== "IDLE" && state.currentTurnId === currentTurnId)
          speakError("n8n");
        return;
      }

      const ttsBlob = await runTTS(reply, currentTurnId);
      if (ttsBlob === null) {
        appendSystemMessage(reply, "normal");
        if (state.mode !== "IDLE" && state.currentTurnId === currentTurnId)
          speakError("tts");
        return;
      }

      if (state.mode !== "IDLE" && state.currentTurnId === currentTurnId) {
        await speakReply(ttsBlob, reply, currentTurnId);
      }
    } catch (err) {
      console.error("[PROCESS ERROR]", err);
      if (state.mode !== "IDLE") speakError("n8n");
    } finally {
      // --- 💥 FIX #4: This is the core loop logic ---
      if (state.mode !== "IDLE" && state.mode !== "LISTENING") {
        console.log("[LOOP] Turn finished, starting new listening turn.");
        state.mode = "LISTENING"; // Set state *before* calling
        startListeningTurn();
      }
    }
  };

  // --- API CALLS ---
  // (No changes needed to runSTT, runN8N, runTTS)
  async function runSTT(audioBlob, turnId) {
    if (!config.api?.sttUrl) {
      console.error("STT URL not found in config.");
      return null;
    }
    if (state.currentTurnId !== turnId) return null;
    try {
      const formData = new FormData();
      formData.append("audio", audioBlob, "input.webm");
      const response = await fetch(config.api.sttUrl, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) throw new Error(`STT Error: ${response.statusText}`);
      const data = await response.json();
      const transcription = data.text?.trim() || data.transcription?.trim();
      console.log("[STT]:", transcription);
      return transcription;
    } catch (err) {
      console.error("STT error:", err);
      return null;
    }
  }

  async function runN8N(text, turnId) {
    if (!config.api?.n8nWebhook) {
      console.error("N8N URL not found in config.");
      return text;
      // return null;
    }
    if (state.currentTurnId !== turnId) return null;
    try {
      const response = await fetch(config.api.n8nWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, sessionId: state.sessionId }),
      });
      if (!response.ok) throw new Error(`n8n Error: ${response.statusText}`);
      const data = await response.json();
      const reply = data?.[0]?.reply || data?.reply || "";
      console.log("[Agent]:", reply);
      return reply || null;
    } catch (err) {
      console.error("n8n error:", err);
      return null;
    }
  }

  async function runTTS(text, turnId) {
    if (!config.api?.ttsUrl) {
      console.error("TTS URL not found in config.");
      return null;
    }
    if (state.currentTurnId !== turnId) return null;
    try {
      const payload = {
        text: text,
        voice: config.speech.voice,
        speed: config.speech.speed,
        emotion: config.speech.emotion,
        language: config.speech.language,
        enhance_voice: config.speech.enhance_voice,
      };
      const response = await fetch(config.api.ttsUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error("TTS API Error");
      return await response.blob();
    } catch (err) {
      console.error("TTS error:", err);
      return null;
    }
  }

  // --- "PRO" UX (Fillers & Errors) ---
  function startProcessingUX(turnId) {
    if (state.currentTurnId !== turnId) return;
    if (!config.ux?.processing?.fillers) {
      console.warn("Processing fillers not configured.");
      return;
    }

    let fillerIndex = 0;
    const playNextFiller = () => {
      if (state.mode !== "PROCESSING" || state.currentTurnId !== turnId) return;

      const filler =
        config.ux.processing.fillers[
          fillerIndex % config.ux.processing.fillers.length
        ];
      statusText.textContent = filler.text;

      if (filler.audio) {
        playAudio(filler.audio, true, () => {
          if (state.currentTurnId === turnId) {
            state.processingTimeout = setTimeout(playNextFiller, 5000);
          }
        });
      } else {
        state.processingTimeout = setTimeout(playNextFiller, 7000);
      }
      fillerIndex++;
    };
    state.processingTimeout = setTimeout(
      playNextFiller,
      config.ux.processing.initialDelay_ms || 2000,
    );
  }

  function stopProcessingUX() {
    clearTimeout(state.processingTimeout);
    state.processingTimeout = null;
    if (state.currentFillerAudio) {
      state.currentFillerAudio.pause();
      state.currentFillerAudio = null;
    }
  }

  async function speakError(errorType) {
    const turnId = state.currentTurnId;
    const errorText =
      config.ux?.errors?.[errorType] || "An unknown error occurred.";
    appendSystemMessage(errorText, "error");

    try {
      const ttsBlob = await runTTS(errorText, turnId);
      if (ttsBlob && state.currentTurnId === turnId) {
        await playAudio(ttsBlob, false);
      }
    } catch (err) {
      console.error("Failed to speak error:", err);
    } finally {
      // --- 💥 FIX #5: This is the error loop logic ---
      if (state.mode !== "IDLE" && state.currentTurnId === turnId) {
        console.log("[LOOP] Error handled, starting new listening turn.");
        state.mode = "LISTENING"; // Set state *before* calling
        startListeningTurn();
      }
    }
  }

  // --- AUDIO PLAYBACK ---
  // (No changes needed to speakReply, playAudio, stopAllAudio)
  async function speakReply(audioBlob, text, turnId) {
    if (state.currentTurnId !== turnId) return;

    state.mode = "SPEAKING";
    updateUI();
    appendMessage("agent", text);

    try {
      await playAudio(audioBlob, false);
    } catch (err) {
      console.error("Error speaking reply:", err);
    }
  }

  function playAudio(audioSrc, isFiller, onEndedCallback) {
    return new Promise((resolve) => {
      stopAllAudio();
      const audio = new Audio();
      // NOTE: Do not set crossOrigin for Blobs as it can cause silence/CORS errors in some browsers
      if (!(audioSrc instanceof Blob)) {
        audio.crossOrigin = "anonymous";
      }
      audio.src =
        audioSrc instanceof Blob ? URL.createObjectURL(audioSrc) : audioSrc;

      if (isFiller) {
        state.currentFillerAudio = audio;
      } else {
        state.currentReplyAudio = audio;
        setupAgentVisualizer(audio);
      }

      audio.onended = () => {
        if (isFiller) state.currentFillerAudio = null;
        else {
            state.currentReplyAudio = null;
            stopAgentVisualizer();
        }
        if (onEndedCallback) onEndedCallback(audio);
        resolve();
      };
      audio.onerror = (err) => {
        console.error("Audio playback error (e.g., 404 Not Found):", err);
        if (isFiller) state.currentFillerAudio = null;
        else {
            state.currentReplyAudio = null;
            stopAgentVisualizer();
        }
        resolve();
      };
      audio.play().catch((playError) => {
        console.error("Audio play() failed:", playError);
        resolve();
      });
    });
  }

  function stopAllAudio() {
    if (state.currentReplyAudio) {
      state.currentReplyAudio.pause();
      state.currentReplyAudio.onended = null;
      state.currentReplyAudio = null;
    }
    if (state.currentFillerAudio) {
      state.currentFillerAudio.pause();
      state.currentFillerAudio.onended = null;
      state.currentFillerAudio = null;
    }
    stopAgentVisualizer();
  }

  function setupAgentVisualizer(audioElement) {
      if (!state.audioContext) return;
      
      // Ensure context is running
      if (state.audioContext.state === "suspended") {
          state.audioContext.resume();
      }

      if (!state.agentAnalyser) {
          state.agentAnalyser = state.audioContext.createAnalyser();
          state.agentAnalyser.fftSize = 256;
      }
      
      let source;
      try {
          source = state.audioContext.createMediaElementSource(audioElement);
      } catch (e) {
          console.warn("Media element already connected or visualizer failed", e);
          return;
      }
      source.connect(state.agentAnalyser);
      state.agentAnalyser.connect(state.audioContext.destination);
      
      const dataArray = new Uint8Array(state.agentAnalyser.frequencyBinCount);
      
      const animateAgent = () => {
          if (state.mode !== "SPEAKING") {
              stopAgentVisualizer();
              return;
          }
          state.agentAnimFrameId = requestAnimationFrame(animateAgent);
          state.agentAnalyser.getByteFrequencyData(dataArray);
          
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
          const avg = sum / dataArray.length;
          
          const scale = 1 + (avg / 255) * 0.15;
          orb.style.transform = `scale(${scale})`;
          orb.style.boxShadow = `0 0 ${40 + avg * 0.2}px rgba(217, 70, 239, 0.8), inset 0 0 20px rgba(255, 255, 255, 0.4)`;
      };
      animateAgent();
  }

  function stopAgentVisualizer() {
      if (state.agentAnimFrameId) {
          cancelAnimationFrame(state.agentAnimFrameId);
          state.agentAnimFrameId = null;
      }
      if (orb) {
          orb.style.transform = "";
          orb.style.boxShadow = "";
      }
  }

  // --- UI & HELPERS ---
  function updateUI() {
    if (orb) {
      orb.classList.remove("listening", "processing", "speaking-pulse", "speaking");
      orb.style.transform = "";
      orb.style.boxShadow = "";
    }
    
    if (state.mode === "IDLE") {
      endCallBtn.classList.add("hidden");
    } else {
      endCallBtn.classList.remove("hidden");
    }

    switch (state.mode) {
      case "IDLE":
        statusText.textContent = "Tap the orb to begin";
        speakingIndicator.classList.remove("active");
        break;
      case "LISTENING":
        orb.classList.add("listening");
        statusText.textContent = "Listening...";
        speakingIndicator.classList.remove("active");
        break;
      case "PROCESSING":
        orb.classList.add("processing");
        statusText.textContent = "Thinking...";
        speakingIndicator.classList.remove("active");
        break;
      case "SPEAKING":
        orb.classList.add("speaking");
        statusText.textContent = "Speaking...";
        speakingIndicator.classList.add("active");
        break;
    }
  }

  // (No changes needed to appendMessage, appendSystemMessage, handleTranscription, isSilentAudio)
  function appendMessage(sender, text, type = "normal") {
    let senderClass, bubbleClass;
    if (sender === "user") {
      senderClass = "bg-violet-600 self-end";
      bubbleClass = "user";
    } else if (sender === "agent") {
      senderClass = "bg-gray-700 self-start";
      bubbleClass = "agent";
    } else {
      senderClass = "self-center";
      bubbleClass = type === "error" ? "system-error" : "system";
    }

    const div = document.createElement("div");
    div.className = `message-bubble p-3 rounded-2xl text-white max-w-sm ${senderClass} ${bubbleClass}`;
    div.textContent = text;
    conversation.appendChild(div);
    conversation.scrollTop = conversation.scrollHeight;
  }

  function appendSystemMessage(text, type = "normal") {
    appendMessage("system", text, type);
  }

  function handleTranscription(text) {
    if (!text || !config.transcription) return null;
    const cleaned = text.trim().toLowerCase();
    if (config.transcription.ignoredPhrases.includes(cleaned)) return null;
    if (cleaned.length < config.transcription.minLength) return null;
    return text.trim();
  }

  async function isSilentAudio(audioBlob) {
    let audioCtx;
    try {
      const arrayBuffer = await audioBlob.arrayBuffer();
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === "suspended") {
        await audioCtx.resume();
      }
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

      const rawData = audioBuffer.getChannelData(0);
      let sumSquares = 0;
      for (let i = 0; i < rawData.length; i++) {
        sumSquares += rawData[i] * rawData[i];
      }
      const rms = Math.sqrt(sumSquares / rawData.length);
      const duration = audioBuffer.duration;

      const lowEnergy = config.vad?.lowEnergyThreshold || 0.01;
      const coughDuration = config.vad?.coughDuration || 1.0;
      const coughEnergy = config.vad?.coughEnergyThreshold || 0.03;
      const shortDuration = config.vad?.shortDuration || 0.4;

      const isLowEnergy = rms < lowEnergy;
      const isCoughLike = rms > coughEnergy && duration < coughDuration;
      const isVeryShort = duration < shortDuration;

      if (isLowEnergy || isCoughLike || isVeryShort) {
        console.log(
          `[PROCESS] Ignored audio (rms=${rms.toFixed(
            4,
          )}, duration=${duration.toFixed(2)}s)`,
        );
        return true;
      }
      return false;
    } catch (err) {
      console.error("Error in isSilentAudio:", err);
      return false;
    } finally {
      if (audioCtx && audioCtx.state !== "closed") {
        await audioCtx.close();
      }
    }
  }

  // --- START ---
  initializeApp();
});
