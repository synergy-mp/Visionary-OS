/**
 * app.js - Main entry point for Visionary-OS
 * 
 * This file handles:
 * 1. Camera access and live feed display.
 * 2. Frame capture and buffering for AI processing.
 * 3. Start/Stop application control flow.
 * 4. Scene analysis using Gemini API
 */

import { contextEngine } from './context.js';
import { tts } from './tts.js';

// Configuration
const CAPTURE_INTERVAL_MS = 3000;
const MAX_FRAME_SIZE = 512;
const JPEG_QUALITY = 0.7;
const MAX_BUFFER_SIZE = 3;

// DOM Elements
const videoElement = document.getElementById('camera-feed');
const startStopBtn = document.getElementById('start-stop-btn');
const narrationText = document.getElementById('narration-text');
const urgencyAlert = document.getElementById('urgency-alert');
const loadingIndicator = document.getElementById('loading');
const historyList = document.getElementById('history-list');
const offlineBanner = document.getElementById('offline-banner');

// State
let stream = null;
let loopTimer = null;
let frameBuffer = [];
let isRunning = false;
let isAnalyzing = false;
let nextLoopDelayMs = CAPTURE_INTERVAL_MS;
let narrationHistory = [];
let isOfflineMode = !navigator.onLine;
let cocoModel = null;
let cocoModelPromise = null;
let lastOfflineSpoken = '';

function setOfflineMode(enabled) {
    isOfflineMode = enabled;
    if (offlineBanner) offlineBanner.hidden = !enabled;
    if (enabled) {
        document.body.classList.add('is-offline');
    } else {
        document.body.classList.remove('is-offline');
    }
}

window.addEventListener('offline', () => {
    setOfflineMode(true);
});

window.addEventListener('online', () => {
    setOfflineMode(false);
});

setOfflineMode(isOfflineMode);

if (navigator.onLine) {
    ensureCocoModel().catch(() => {});
}

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const existing = document.querySelector(`script[src="${src}"]`);
        if (existing) {
            resolve();
            return;
        }

        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.crossOrigin = 'anonymous';
        script.onload = () => resolve();
        script.onerror = () => reject(new Error(`Failed to load ${src}`));
        document.head.appendChild(script);
    });
}

async function ensureCocoModel() {
    if (cocoModel) return cocoModel;
    if (cocoModelPromise) return cocoModelPromise;

    cocoModelPromise = (async () => {
        await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
        await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.2/dist/coco-ssd.min.js');
        if (!window.cocoSsd || typeof window.cocoSsd.load !== 'function') {
            throw new Error('COCO-SSD not available after loading scripts');
        }
        cocoModel = await window.cocoSsd.load();
        return cocoModel;
    })();

    try {
        return await cocoModelPromise;
    } catch (e) {
        cocoModelPromise = null;
        throw e;
    }
}

function formatObjectList(items) {
    const unique = Array.from(new Set(items)).slice(0, 6);
    if (unique.length === 0) return '';
    if (unique.length === 1) return unique[0];
    if (unique.length === 2) return `${unique[0]} and ${unique[1]}`;
    return `${unique.slice(0, -1).join(', ')}, and ${unique[unique.length - 1]}`;
}

function formatTime(date) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function renderHistory() {
    if (!historyList) return;
    historyList.innerHTML = '';
    for (const item of narrationHistory) {
        const li = document.createElement('li');
        li.className = 'history-item';

        const time = document.createElement('div');
        time.className = 'history-time';
        time.textContent = item.time;

        const text = document.createElement('div');
        text.className = 'history-text';
        text.textContent = item.text;

        li.appendChild(time);
        li.appendChild(text);
        historyList.appendChild(li);
    }
}

function pushHistory(text) {
    if (!text) return;
    narrationHistory.unshift({ time: formatTime(new Date()), text });
    narrationHistory = narrationHistory.slice(0, 3);
    renderHistory();
}

function setNarration(text) {
    if (!narrationText) return;
    narrationText.classList.remove('narration-animate');
    narrationText.textContent = text;
    void narrationText.offsetWidth;
    narrationText.classList.add('narration-animate');
}

/**
 * Sends a base64 image to the local analysis server (Gemini-backed) for scene analysis.
 * @param {string} base64Image - The image data in base64 format.
 * @returns {Promise<Object>} - The analysis result {description, urgency, hazard}.
 */
async function analyzeScene(base64Image) {
    const contextSummary = contextEngine.getContextSummary();

    try {
        loadingIndicator.hidden = false;
        const runAttempt = async (keySlot) => {
            const startedAt = new Date().toISOString();
            console.log(`[${startedAt}] analyzeScene start keySlot=${keySlot}`);

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10000);
            try {
                const response = await fetch(`/api/analyze?keySlot=${keySlot}`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        image: base64Image,
                        context: contextSummary
                    }),
                    signal: controller.signal
                });

                const finishedAt = new Date().toISOString();
                console.log(`[${finishedAt}] analyzeScene end keySlot=${keySlot} status=${response.status}`);

                return response;
            } finally {
                clearTimeout(timeoutId);
            }
        };

        let response;
        try {
            response = await runAttempt(1);
        } catch (err) {
            if (err && err.name === 'AbortError') {
                response = await runAttempt(2);
            } else {
                throw err;
            }
        }

        const contentType = response.headers.get('content-type') || '';
        const isJson = contentType.includes('application/json');
        const data = isJson ? await response.json().catch(() => null) : null;

        if (response.status === 429) {
            return {
                description: "Analyzing...",
                urgency: 0,
                hazard: false,
                retryAfterMs: 15000,
                rateLimited: true
            };
        }

        if (!response.ok) {
            if (data && typeof data.description === 'string') {
                return data;
            }
            if (response.status === 404) {
                return {
                    description: "Analysis server is not running. Start the Node server with: npm start (not python http.server), then open http://localhost:8000/.",
                    urgency: 0,
                    hazard: false
                };
            }
            return {
                description: `Analysis server error (${response.status}). Check that the server is running and GEMINI_API_KEY is set.`,
                urgency: 0,
                hazard: false
            };
        }

        if (data) return data;

        return {
            description: "Analysis server returned an unexpected response. Make sure you're running the Node server (npm start).",
            urgency: 0,
            hazard: false,
            retryAfterMs: 5000
        };

    } catch (err) {
        console.error("Analysis failed:", err);
        if (err && err.name === 'AbortError') {
            return {
                description: "Scene analysis slow - retrying...",
                urgency: 0,
                hazard: false,
                retryAfterMs: CAPTURE_INTERVAL_MS,
                skipFrame: true
            };
        }
        if (err instanceof TypeError) {
            return {
                description: "Can't reach the analysis server. Start it with npm start and open the app at http://localhost:8000/.",
                urgency: 0,
                hazard: false,
                retryAfterMs: 5000
            };
        }
        return {
            description: "I'm having trouble connecting to the analysis server, but I'm still watching for you.",
            urgency: 0,
            hazard: false,
            retryAfterMs: 5000
        };
    } finally {
        loadingIndicator.hidden = true;
    }
}

/**
 * Main application loop that connects everything.
 */
async function mainLoop() {
    if (isAnalyzing || !isRunning) return;

    const frame = captureFrameData();
    if (!frame) return;

    isAnalyzing = true;
    try {
        if (isOfflineMode) {
            let narration = 'Offline mode — basic detection active.';
            try {
                if (!cocoModel) {
                    setNarration('Loading offline model...');
                }

                const model = await ensureCocoModel();
                const predictions = await model.detect(videoElement);
                console.log('[offline] coco-ssd predictions:', predictions);

                const videoWidth = videoElement.videoWidth || 0;
                const leftMax = videoWidth / 3;
                const rightMin = (2 * videoWidth) / 3;

                const positioned = predictions
                    .filter((p) => p && typeof p.class === 'string' && typeof p.score === 'number' && p.score > 0.5)
                    .map((p) => {
                        const bbox = Array.isArray(p.bbox) ? p.bbox : null;
                        const x = bbox ? Number(bbox[0]) : NaN;
                        const w = bbox ? Number(bbox[2]) : NaN;
                        const cx = Number.isFinite(x) && Number.isFinite(w) ? x + w / 2 : NaN;

                        let position = 'in front of you';
                        if (Number.isFinite(cx) && videoWidth > 0) {
                            if (cx < leftMax) position = 'on your left';
                            else if (cx >= rightMin) position = 'on your right';
                        }

                        return { label: p.class, position };
                    });

                const seen = new Set();
                const unique = [];
                for (const item of positioned) {
                    const key = `${item.label}|${item.position}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    unique.push(item);
                }

                const parts = unique.map((o) => `a ${o.label} ${o.position}`);
                const list = formatObjectList(parts);

                if (!list) {
                    narration = 'No objects detected clearly — move the camera slowly';
                } else {
                    const currentKey = unique.map((o) => `${o.label}@${o.position}`).sort().join(',');
                    if (currentKey && currentKey === lastOfflineSpoken) {
                        narration = `Still seeing: ${list}`;
                    } else {
                        narration = `I can see ${list}`;
                    }
                    lastOfflineSpoken = currentKey;
                }
            } catch (e) {
                narration = "Offline mode is active, but local detection isn't ready yet.";
            }

            nextLoopDelayMs = CAPTURE_INTERVAL_MS;
            urgencyAlert.hidden = true;
            document.body.classList.remove('is-urgent');
            setNarration(narration);
            pushHistory(narration);

            tts.speak(narration);
            return;
        }

        const analysis = await analyzeScene(frame.base64);

        if (analysis && analysis.rateLimited) {
            setNarration("Analyzing...");
            nextLoopDelayMs = 15000;
            return;
        }
        if (analysis && analysis.skipFrame) {
            setNarration("Scene analysis slow - retrying...");
            nextLoopDelayMs = CAPTURE_INTERVAL_MS;
            return;
        }

        if (analysis && typeof analysis.retryAfterMs === 'number' && Number.isFinite(analysis.retryAfterMs)) {
            nextLoopDelayMs = Math.max(CAPTURE_INTERVAL_MS, Math.floor(analysis.retryAfterMs));
        } else {
            nextLoopDelayMs = CAPTURE_INTERVAL_MS;
        }

        contextEngine.addScene(analysis);
        
        let textToSpeak = "";

        if (contextEngine.isUrgent(analysis)) {
            urgencyAlert.hidden = false;
            urgencyAlert.querySelector('p').textContent = `URGENCY ALERT: ${analysis.description}`;
            textToSpeak = "WARNING: " + analysis.description;
            tts.speakUrgent(textToSpeak);
            document.body.classList.add('is-urgent');
        } else {
            urgencyAlert.hidden = true;
            const changeNarrative = contextEngine.getChangeNarrative();
            textToSpeak = changeNarrative || analysis.description;
            tts.speak(textToSpeak);
            document.body.classList.remove('is-urgent');
        }

        setNarration(textToSpeak);
        pushHistory(textToSpeak);
    } finally {
        isAnalyzing = false;
    }
}

function scheduleNextLoop(delayMs) {
    if (!isRunning) return;
    if (loopTimer) {
        clearTimeout(loopTimer);
        loopTimer = null;
    }

    loopTimer = setTimeout(async () => {
        if (!isRunning) return;
        try {
            await mainLoop();
        } finally {
            if (!isRunning) return;
            if (nextLoopDelayMs > CAPTURE_INTERVAL_MS) {
                setNarration("Analyzing...");
            }
            scheduleNextLoop(nextLoopDelayMs);
        }
    }, Math.max(0, delayMs));
}

 

function captureFrameData() {
    if (!videoElement || videoElement.paused || videoElement.ended) return null;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    let width = videoElement.videoWidth;
    let height = videoElement.videoHeight;

    if (width > height) {
        if (width > MAX_FRAME_SIZE) {
            height *= MAX_FRAME_SIZE / width;
            width = MAX_FRAME_SIZE;
        }
    } else {
        if (height > MAX_FRAME_SIZE) {
            width *= MAX_FRAME_SIZE / height;
            height = MAX_FRAME_SIZE;
        }
    }

    canvas.width = width;
    canvas.height = height;

    ctx.drawImage(videoElement, 0, 0, width, height);
    const base64 = canvas.toDataURL('image/jpeg', JPEG_QUALITY);

    frameBuffer.push(base64);
    if (frameBuffer.length > MAX_BUFFER_SIZE) {
        frameBuffer.shift();
    }

    console.log(`Frame captured. Buffer size: ${frameBuffer.length}`);
    return { base64, canvas };
}

/**
 * Start the camera feed and main application loop.
 */
async function start() {
    try {
        if (!window.isSecureContext) {
            const msg = 'Camera access requires a secure origin. Open this app using http://localhost/... or https://';
            setNarration(msg);
            tts.speak(msg);
            return;
        }

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            const msg = 'This browser does not support camera access (getUserMedia). Try a modern browser like Chrome or Edge.';
            setNarration(msg);
            tts.speak(msg);
            return;
        }

        setNarration("Requesting camera access...");
        tts.speak("Visionary-OS is starting. Requesting camera access.");
        
        stream = await navigator.mediaDevices.getUserMedia({
            video: { 
                facingMode: 'environment', // Prefer rear camera on mobile
                width: { ideal: 1280 },
                height: { ideal: 720 }
            },
            audio: false
        });

        videoElement.srcObject = stream;
        
        // Wait for video to be ready before starting loop
        videoElement.onloadedmetadata = () => {
            videoElement.play();
            isRunning = true;
            document.body.classList.add('is-live');
            nextLoopDelayMs = CAPTURE_INTERVAL_MS;
            scheduleNextLoop(0);
        };

        startStopBtn.textContent = "Stop";
        console.log("Visionary-OS started.");

    } catch (err) {
        console.error("Error accessing camera:", err);
        let errorMsg = "Unable to access the camera. ";
        
        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
            errorMsg += "Please grant camera permissions to use Visionary-OS.";
        } else if (err.name === 'SecurityError') {
            errorMsg += "Camera access is blocked. Open the site on http://localhost/ or https:// and try again.";
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
            errorMsg += "No camera device found on your system.";
        } else {
            errorMsg += "An unexpected error occurred: " + err.message;
        }
        
        setNarration(errorMsg);
        tts.speak(errorMsg);
        isRunning = false;
        startStopBtn.textContent = "Start";
    }
}

/**
 * Stop the camera feed and capture loop.
 */
function stop() {
    isRunning = false;

    if (loopTimer) {
        clearTimeout(loopTimer);
        loopTimer = null;
    }

    if (stream) {
        stream.getTracks().forEach(track => track.stop());
        stream = null;
    }

    videoElement.srcObject = null;
    isAnalyzing = false;
    startStopBtn.textContent = "Start";
    setNarration("Visionary-OS stopped. Press start to resume.");
    tts.speak("Visionary-OS stopped.");
    urgencyAlert.hidden = true;
    loadingIndicator.hidden = true;
    document.body.classList.remove('is-live');
    document.body.classList.remove('is-urgent');
    console.log("Visionary-OS stopped.");
}

// Event Listeners
startStopBtn.addEventListener('click', () => {
    if (isRunning) {
        stop();
    } else {
        start();
    }
});

console.log("Visionary-OS app.js initialized.");
