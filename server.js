require('dotenv').config();

const http = require('http');
const https = require('https');
const path = require('path');
const fs = require('fs');
const { URL } = require('url');

const DEFAULT_PORT = Number(process.env.PORT || 8000);
const GROQ_MODEL = 'meta-llama/llama-4-scout-17b-16e-instruct';
const GEMINI_MODEL = process.env.GEMINI_MODEL || '';

function cleanEnvValue(value) {
    if (typeof value !== 'string') return '';
    return value.trim().replace(/^"|"$/g, '');
}

function getEnvByTrimmedName(name) {
    const direct = cleanEnvValue(process.env[name]);
    if (direct) return direct;
    const matchedKey = Object.keys(process.env).find((k) => k.trim() === name);
    if (!matchedKey) return '';
    return cleanEnvValue(process.env[matchedKey]);
}

const GROQ_API_KEY = getEnvByTrimmedName('GROQ_API_KEY');

const GEMINI_KEYS = [
    getEnvByTrimmedName('GEMINI_API_KEY'),
    getEnvByTrimmedName('GEMINI_API_KEY_2'),
    getEnvByTrimmedName('GOOGLE_API_KEY'),
    getEnvByTrimmedName('GOOGLE_API_KEY_2')
].filter(Boolean);

let baseGeminiModel = (GEMINI_MODEL || '').trim();
const currentGeminiModelByKeyIndex = new Map();

function normalizeModelName(name) {
    if (typeof name !== 'string') return '';
    const trimmed = name.trim();
    if (trimmed.startsWith('models/')) return trimmed.slice('models/'.length);
    return trimmed;
}

baseGeminiModel = normalizeModelName(baseGeminiModel);
if (baseGeminiModel === 'gemini-1.5-flash-latest') {
    baseGeminiModel = 'gemini-1.5-flash-8b';
}
if (baseGeminiModel === 'gemini-1.5-flash') {
    baseGeminiModel = 'gemini-1.5-flash-8b';
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', (chunk) => {
            data += chunk;
            if (data.length > 2_000_000) {
                reject(new Error('Body too large'));
                req.destroy();
            }
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(data || '{}'));
            } catch (e) {
                reject(e);
            }
        });
        req.on('error', reject);
    });
}

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(payload));
}

function sendFile(res, filePath) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = ext === '.html'
        ? 'text/html; charset=utf-8'
        : ext === '.css'
            ? 'text/css; charset=utf-8'
            : ext === '.js'
                ? 'text/javascript; charset=utf-8'
                : 'application/octet-stream';

    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        res.end(data);
    });
}

async function groqRequest(payload, timeoutMs = 8000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${GROQ_API_KEY}`
            },
            body: JSON.stringify(payload),
            signal: controller.signal
        });

        const status = res.status;
        const text = await res.text();
        let json = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }

        return { ok: res.ok, status, json, text };
    } finally {
        clearTimeout(timeoutId);
    }
}

function modelForKeyIndex(keyIndex) {
    const explicit = normalizeModelName(currentGeminiModelByKeyIndex.get(keyIndex) || '');
    if (explicit) return explicit;
    const base = normalizeModelName(baseGeminiModel);
    if (base) return base;
    return 'gemini-1.5-flash-8b';
}

function geminiRequest(payload, apiKey, keyIndex) {
    return new Promise((resolve, reject) => {
        const model = modelForKeyIndex(keyIndex);
        const pathWithKey = `/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const req = https.request(
            {
                method: 'POST',
                hostname: 'generativelanguage.googleapis.com',
                path: pathWithKey,
                headers: {
                    'Content-Type': 'application/json'
                }
            },
            (res) => {
                let data = '';
                res.on('data', (chunk) => (data += chunk));
                res.on('end', () => {
                    const statusCode = res.statusCode || 0;
                    let json = null;
                    try {
                        json = JSON.parse(data);
                    } catch {
                        json = null;
                    }
                    resolve({
                        ok: statusCode >= 200 && statusCode < 300,
                        status: statusCode,
                        json,
                        text: data
                    });
                });
            }
        );

        req.on('error', reject);
        req.setTimeout(10000, () => {
            req.destroy(new Error('Gemini request timeout'));
        });
        req.write(JSON.stringify(payload));
        req.end();
    });
}

function geminiListModels(apiKey) {
    return new Promise((resolve, reject) => {
        const pathWithKey = `/v1beta/models?key=${encodeURIComponent(apiKey)}`;
        const req = https.request(
            {
                method: 'GET',
                hostname: 'generativelanguage.googleapis.com',
                path: pathWithKey,
                headers: {
                    'Content-Type': 'application/json'
                }
            },
            (res) => {
                let data = '';
                res.on('data', (chunk) => (data += chunk));
                res.on('end', () => {
                    const statusCode = res.statusCode || 0;
                    let json = null;
                    try {
                        json = JSON.parse(data);
                    } catch {
                        json = null;
                    }
                    resolve({
                        ok: statusCode >= 200 && statusCode < 300,
                        status: statusCode,
                        json,
                        text: data
                    });
                });
            }
        );

        req.on('error', reject);
        req.setTimeout(10000, () => {
            req.destroy(new Error('Gemini list models timeout'));
        });
        req.end();
    });
}

function chooseModelFromList(models) {
    if (!Array.isArray(models)) return '';
    const candidates = models
        .filter((m) => m && typeof m.name === 'string')
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => m.name);

    const normalized = candidates.map((n) => normalizeModelName(n)).filter(Boolean);

    const prefer = (needle) => normalized.find((n) => n.toLowerCase().includes(needle));
    return (
        prefer('flash') ||
        prefer('pro') ||
        normalized[0] ||
        ''
    );
}

function scoreModelName(name) {
    const n = String(name || '').toLowerCase();
    let score = 0;
    if (n.includes('flash')) score += 50;
    if (n.includes('pro')) score += 30;
    if (n.includes('vision')) score += 40;
    if (n.includes('latest')) score += 10;
    if (n.includes('1.5')) score += 20;
    if (n.includes('2.0')) score += 20;
    return score;
}

function rankedGenerateContentModels(models) {
    if (!Array.isArray(models)) return [];
    const names = models
        .filter((m) => m && typeof m.name === 'string')
        .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => normalizeModelName(m.name))
        .filter(Boolean);

    const unique = Array.from(new Set(names));
    unique.sort((a, b) => scoreModelName(b) - scoreModelName(a));
    return unique;
}

async function ensureValidGeminiModel() {
    return;
}

function extractInlineData(dataUrl) {
    if (typeof dataUrl !== 'string') return null;
    const match = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    if (!match) return null;
    const mimeType = match[1];
    const data = match[2];
    if (!mimeType || !data) return null;
    return { mimeType, data };
}

function parseJsonFromText(text) {
    if (typeof text !== 'string') return null;
    try {
        return JSON.parse(text);
    } catch {
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start >= 0 && end > start) {
            const candidate = text.slice(start, end + 1);
            try {
                return JSON.parse(candidate);
            } catch {
                return null;
            }
        }
        return null;
    }
}

function cleanModelText(text) {
    if (typeof text !== 'string') return '';
    let t = text.trim();
    t = t.replace(/^\uFEFF/, '');
    t = t.replace(/^```(?:json)?\s*/i, '');
    t = t.replace(/```$/i, '');
    return t.trim();
}

function repairJsonText(text) {
    if (typeof text !== 'string') return '';
    let t = cleanModelText(text);
    t = t.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    t = t.replace(/,\s*([}\]])/g, '$1');

    t = t.replace(/'([^']+)'\s*:/g, '"$1":');
    t = t.replace(/:\s*'([^']*)'/g, ':"$1"');

    return t;
}

const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

        if (req.method === 'GET' && url.pathname === '/api/health') {
            sendJson(res, 200, {
                ok: true,
                provider: 'groq+gemini',
                model: baseGeminiModel || null,
                hasGroqKey: Boolean(GROQ_API_KEY),
                keyCount: GEMINI_KEYS.length,
                hasKey: GEMINI_KEYS.length > 0
            });
            return;
        }

        if (req.method === 'POST' && url.pathname === '/api/analyze') {
            try {
                const body = await readJson(req);
                const image = body.image;
                const context = typeof body.context === 'string' ? body.context : '';

                const inline = extractInlineData(image);
                if (!inline) {
                    sendJson(res, 400, {
                        description: 'Invalid image data provided.',
                        urgency: 0,
                        hazard: false
                    });
                    return;
                }

                const instruction = `You are an AI assistant helping a blind person understand their environment. Describe the scene in 1-2 sentences focusing on: people and their emotions, objects and their positions, any text visible, potential hazards. Rate urgency 0-10. Respond ONLY in JSON: {\"description\": string, \"urgency\": number, \"hazard\": boolean}.${context ? ` Previous context: ${context}` : ''}`;

                const groqImageUrl = `data:${inline.mimeType};base64,${inline.data}`;

                if (GROQ_API_KEY) {
                    const startedAt = new Date().toISOString();
                    console.log(`[${startedAt}] Groq analyze start`);
                    try {
                        const groqPayload = {
                            model: GROQ_MODEL,
                            messages: [
                                {
                                    role: 'user',
                                    content: [
                                        { type: 'text', text: instruction },
                                        { type: 'image_url', image_url: { url: groqImageUrl } }
                                    ]
                                }
                            ],
                            max_tokens: 300
                        };

                        const groqRes = await groqRequest(groqPayload, 8000);
                        const finishedAt = new Date().toISOString();
                        console.log(`[${finishedAt}] Groq analyze end status=${groqRes.status}`);

                        if (groqRes.status === 429) {
                            sendJson(res, 429, {
                                description: 'Analyzing...',
                                urgency: 0,
                                hazard: false,
                                retryAfterMs: 15000
                            });
                            return;
                        }

                        if (groqRes.ok) {
                            const content = groqRes.json?.choices?.[0]?.message?.content;
                            const cleaned = cleanModelText(typeof content === 'string' ? content : '');
                            const parsed = parseJsonFromText(cleaned) || parseJsonFromText(repairJsonText(cleaned));
                            if (parsed) {
                                sendJson(res, 200, {
                                    description: String(parsed.description || ''),
                                    urgency: Number.isFinite(parsed.urgency) ? parsed.urgency : Number(parsed.urgency || 0),
                                    hazard: Boolean(parsed.hazard)
                                });
                                return;
                            }
                        } else {
                            const groqMsg =
                                (groqRes.json && groqRes.json.error && typeof groqRes.json.error.message === 'string' && groqRes.json.error.message) ||
                                (typeof groqRes.text === 'string' && groqRes.text.slice(0, 300)) ||
                                'Unknown error';
                            console.error(`[${new Date().toISOString()}] Groq analyze error (${groqRes.status}). ${groqMsg}`);
                        }
                    } catch (e) {
                        const msg = e && typeof e.message === 'string' ? e.message : 'Unknown error';
                        console.error(`[${new Date().toISOString()}] Groq analyze failed. ${msg}`);
                    }
                }

                if (GEMINI_KEYS.length === 0) {
                    sendJson(res, 200, {
                        description: 'AI analysis is not configured. Set GEMINI_API_KEY in your server environment (Gemini fallback) or configure GROQ_API_KEY.',
                        urgency: 0,
                        hazard: false,
                        retryAfterMs: 5000
                    });
                    return;
                }

                const keySlotRaw = url.searchParams.get('keySlot') || '1';
                const keySlot = Number.parseInt(keySlotRaw, 10);
                const keyIndex = Number.isFinite(keySlot) ? keySlot - 1 : 0;
                const apiKey = GEMINI_KEYS[keyIndex];

                if (!apiKey) {
                    sendJson(res, 400, {
                        description: 'Requested API key slot is not configured.',
                        urgency: 0,
                        hazard: false
                    });
                    return;
                }

                if (!currentGeminiModelByKeyIndex.get(keyIndex) && !baseGeminiModel) {
                    const list = await geminiListModels(apiKey);
                    if (list.ok) {
                        const chosen = chooseModelFromList(list.json && list.json.models);
                        if (chosen) currentGeminiModelByKeyIndex.set(keyIndex, chosen);
                    }
                }

                const payload = {
                    contents: [
                        {
                            role: 'user',
                            parts: [
                                { text: instruction },
                                { inlineData: { mimeType: inline.mimeType, data: inline.data } }
                            ]
                        }
                    ],
                    generationConfig: {
                        temperature: 0.1,
                        maxOutputTokens: 200,
                        responseMimeType: 'application/json'
                    }
                };

                console.log(`[${new Date().toISOString()}] /api/analyze start keySlot=${keySlot} model=${modelForKeyIndex(keyIndex)}`);
                let result = await geminiRequest(payload, apiKey, keyIndex);

                if (!result.ok) {
                    const message =
                        (result.json && result.json.error && typeof result.json.error.message === 'string' && result.json.error.message) ||
                        (typeof result.text === 'string' && result.text.slice(0, 500)) ||
                        'Unknown error';

                    const canRetryModels = result.status === 404 || result.status === 400;
                    if (canRetryModels) {
                        const list = await geminiListModels(apiKey);
                        if (list.ok) {
                            const ranked = rankedGenerateContentModels(list.json && list.json.models);
                            for (const model of ranked.slice(0, 8)) {
                                currentGeminiModelByKeyIndex.set(keyIndex, model);
                                result = await geminiRequest(payload, apiKey, keyIndex);
                                if (result.ok) break;
                            }
                        }
                    }
                }

                if (!result.ok) {
                    const message =
                        (result.json && result.json.error && typeof result.json.error.message === 'string' && result.json.error.message) ||
                        (typeof result.text === 'string' && result.text.slice(0, 500)) ||
                        'Unknown error';
                    console.error(`[${new Date().toISOString()}] Gemini request failed keySlot=${keySlot} (${result.status}). ${message}`);
                    const lower = typeof message === 'string' ? message.toLowerCase() : '';
                    const retryAfterMs =
                        result.status === 429 ? 15000 :
                            (lower.includes('wait') || lower.includes('retry') || lower.includes('resource_exhausted')) ? 8000 :
                                5000;

                    if (result.status === 429) {
                        sendJson(res, 429, {
                            description: 'Analyzing...',
                            urgency: 0,
                            hazard: false,
                            retryAfterMs
                        });
                        return;
                    }

                    sendJson(res, 200, {
                        description: 'Camera is active. Point it at the scene you want described and hold steady.',
                        urgency: 0,
                        hazard: false,
                        retryAfterMs
                    });
                    return;
                }

                const text = result.json?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join('') || '';
                console.log(`[${new Date().toISOString()}] /api/analyze done keySlot=${keySlot} model=${modelForKeyIndex(keyIndex)}`);

                if (!text) {
                    sendJson(res, 502, {
                        description: 'AI analysis returned an unexpected response.',
                        urgency: 0,
                        hazard: false
                    });
                    return;
                }

                const cleaned = cleanModelText(text);
                const parsed =
                    parseJsonFromText(cleaned) ||
                    parseJsonFromText(repairJsonText(cleaned));

                if (!parsed) {
                    console.error('Gemini returned non-JSON response (truncated):', cleaned.slice(0, 400));
                    sendJson(res, 200, {
                        description: 'Camera is active. Move slowly and try again for a clearer view.',
                        urgency: 0,
                        hazard: false,
                        retryAfterMs: 5000
                    });
                    return;
                }

                sendJson(res, 200, {
                    description: String(parsed.description || ''),
                    urgency: Number.isFinite(parsed.urgency) ? parsed.urgency : Number(parsed.urgency || 0),
                    hazard: Boolean(parsed.hazard)
                });
                return;
            } catch (e) {
                const msg = e && typeof e.message === 'string' ? e.message : 'Unknown error';
                console.error('Analysis server error:', msg);
                sendJson(res, 200, { description: 'AI analysis encountered a server error, but the app is still running.', urgency: 0, hazard: false });
                return;
            }
        }

        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Method Not Allowed');
            return;
        }

        const safePath = url.pathname === '/' ? '/index.html' : url.pathname;
        const filePath = path.join(__dirname, safePath);

        if (!filePath.startsWith(__dirname)) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden');
            return;
        }

        sendFile(res, filePath);
    } catch (e) {
        sendJson(res, 500, { error: 'Server error' });
    }
});

function listenWithFallback(startPort, maxAttempts = 20) {
    let port = startPort;

    const tryListen = () => {
        server.once('error', (err) => {
            if (err && err.code === 'EADDRINUSE' && port < startPort + maxAttempts) {
                port += 1;
                tryListen();
                return;
            }
            console.error('Server error:', err);
            process.exit(1);
        });

        server.listen(port, () => {
            console.log(`Visionary-OS server running at http://localhost:${port}/`);
        });
    };

    tryListen();
}

listenWithFallback(DEFAULT_PORT);
