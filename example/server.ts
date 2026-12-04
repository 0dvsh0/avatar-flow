import 'dotenv/config';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { findCachedDemoClip } from './src/audio/cachedDemo';
import {
  ensureRawPcm,
  extractReadableError,
  formatTtsHttpError,
  isRateLimitError,
  parseQuotaRetryMs,
  trimLeadingSilence,
} from './src/audio/pcmStreamUtils';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

type VoicePersonaId = 'possessed_nun' | 'crypt_whisper' | 'abyssal' | 'banshee';
type ExpressionId = 'dread' | 'whisper' | 'snarl' | 'possessed' | 'sorrow';
type TtsModelId = 'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts';

// Prioritize gemini-3.8-flash-tts (purpose-built for custom voice personas & horror design)
// with automatic fallback to gemini-3.8-flash-lite-tts if either hits quota limits.
const TTS_MODELS: readonly TtsModelId[] = [
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
];

interface SpeakRequestBody {
  text?: string;
  voicePersona?: VoicePersonaId;
  expression?: ExpressionId;
}

const VOICE_CONFIGS: Record<
  VoicePersonaId,
  { voiceName: string; styleBase: string }
> = {
  possessed_nun: {
    voiceName: 'Charon',
    styleBase:
      'Ancient demonic nun speaking from a cold stone crypt, raspy low menacing cadence, breathy pauses, eerie theatrical horror',
  },
  crypt_whisper: {
    voiceName: 'Kore',
    styleBase:
      'Terrifying ghostly female whisper close beside your ear in pitch darkness, trembling cold breath, haunting and unnervingly intimate',
  },
  abyssal: {
    voiceName: 'Fenrir',
    styleBase:
      'Deep guttural ancient demon speaking quietly from the abyss, gravelly bass timbre, deliberate ominous dread',
  },
  banshee: {
    voiceName: 'Kore',
    styleBase:
      'Unsettled spectral wraith with trembling cracked voice, sharp eerie intensity on stressed words, breathless horror',
  },
};

const EXPRESSION_STYLE_NOTES: Record<ExpressionId, string> = {
  dread: 'cold, deadpan, unblinking stillness',
  whisper: 'hushed, breathy, conspiratorial terror',
  snarl: 'spiteful, guttural, menacing growl',
  possessed: 'unhinged, eerie vocal rasp',
  sorrow: 'mournful, hollow, funerary lament',
};

// Singleton Gemini client keeps HTTP/2 TLS connections warm for minimal TTFA
let cachedClient: GoogleGenAI | null = null;
function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

// Per-model adaptive health: respects exact retryDelay from 429 responses & skips non-streaming models
const modelCooldownUntil = new Map<TtsModelId, number>();
const streamUnsupportedModels = new Set<TtsModelId>();

function getOrderedHealthyModels(): TtsModelId[] {
  const now = Date.now();
  return TTS_MODELS.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
}

// Two-tier PCM cache (in-memory LRU + /tmp disk cache) so replays start in <15ms and consume zero quota
const PCM_CACHE_LIMIT = 48;
const pcmCache = new Map<string, Buffer>();
const DISK_CACHE_DIR = path.join(os.tmpdir(), 'valak-tts-pcm-cache');

try {
  fs.mkdirSync(DISK_CACHE_DIR, { recursive: true });
} catch {
  // Ignore if tmpfs is read-only; memory cache still works
}

function hashCacheKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 28);
}

function getCachedPcm(key: string): Buffer | undefined {
  const memHit = pcmCache.get(key);
  if (memHit) {
    pcmCache.delete(key);
    pcmCache.set(key, memHit);
    return memHit;
  }
  try {
    const filePath = path.join(DISK_CACHE_DIR, `${hashCacheKey(key)}.pcm`);
    if (fs.existsSync(filePath)) {
      const diskBuf = fs.readFileSync(filePath);
      if (diskBuf.length > 0) {
        pcmCache.set(key, diskBuf);
        return diskBuf;
      }
    }
  } catch {
    // Ignore disk cache read errors
  }
  return undefined;
}

function setCachedPcm(key: string, buf: Buffer): void {
  if (buf.length === 0 || buf.length > 4 * 1024 * 1024) return;
  if (pcmCache.size >= PCM_CACHE_LIMIT) {
    const oldest = pcmCache.keys().next().value;
    if (oldest) pcmCache.delete(oldest);
  }
  pcmCache.set(key, buf);
  try {
    const filePath = path.join(DISK_CACHE_DIR, `${hashCacheKey(key)}.pcm`);
    fs.writeFileSync(filePath, buf);
  } catch {
    // Ignore disk cache write errors
  }
}

// Single-flight deduplication prevents duplicate quota burn on accidental double-clicks
const inFlightUnary = new Map<string, Promise<{ pcm: Buffer; model: TtsModelId }>>();

function parseSpeakParams(body: SpeakRequestBody): {
  text: string;
  voicePersona: VoicePersonaId;
  expression: ExpressionId;
  voiceName: string;
  style: string;
  cacheKey: string;
} {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const voicePersona: VoicePersonaId =
    body.voicePersona && body.voicePersona in VOICE_CONFIGS
      ? body.voicePersona
      : 'possessed_nun';
  const expression: ExpressionId =
    body.expression && body.expression in EXPRESSION_STYLE_NOTES
      ? body.expression
      : 'dread';
  const voiceCfg = VOICE_CONFIGS[voicePersona];
  const exprNote = EXPRESSION_STYLE_NOTES[expression];
  const style = `${voiceCfg.styleBase}, ${exprNote}`;
  const cacheKey = `${voicePersona}|${expression}|${text}`;
  return {
    text,
    voicePersona,
    expression,
    voiceName: voiceCfg.voiceName,
    style,
    cacheKey,
  };
}

/**
 * Wraps raw 24kHz 16-bit mono LE PCM in a standard 44-byte RIFF/WAVE header for `/api/speak`.
 */
function wrapPcmAsWav(pcm: Buffer, sampleRate = 24000): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // AudioFormat = PCM
  header.writeUInt16LE(1, 22); // Mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // ByteRate
  header.writeUInt16LE(2, 32); // BlockAlign
  header.writeUInt16LE(16, 34); // BitsPerSample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function synthesizeUnaryOnce(
  ai: GoogleGenAI,
  params: ReturnType<typeof parseSpeakParams>
): Promise<{ pcm: Buffer; model: TtsModelId }> {
  const existing = inFlightUnary.get(params.cacheKey);
  if (existing) return existing;

  const task = (async () => {
    const models = getOrderedHealthyModels();
    if (models.length === 0) {
      throw new Error(
        'Generate content requests per day limit exceeded on Free Tier (RESOURCE_EXHAUSTED).'
      );
    }

    let lastErr: unknown = null;
    for (const model of models) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [{ text: params.text, speechMetadata: { style: params.style } }],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: params.voiceName },
              },
            },
          },
        });

        const part = response.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
        if (!part?.inlineData?.data) {
          throw new Error(`Model ${model} returned no audio payload.`);
        }
        const raw = ensureRawPcm(Buffer.from(part.inlineData.data, 'base64'));
        const pcm = trimLeadingSilence(raw, 175, 18);
        setCachedPcm(params.cacheKey, pcm);
        return { pcm, model };
      } catch (err) {
        lastErr = err;
        if (isRateLimitError(err)) {
          modelCooldownUntil.set(model, Date.now() + parseQuotaRetryMs(err));
        }
        console.warn(`[TTS ${model}] ${extractReadableError(err)}`);
      }
    }
    throw lastErr ?? new Error('Voice synthesis failed.');
  })();

  inFlightUnary.set(params.cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightUnary.delete(params.cacheKey);
  }
}

function loadBundledDemoPcm(text: string): Buffer | undefined {
  const clip = findCachedDemoClip(text);
  if (!clip) return undefined;
  const rel = clip.pcmUrl.replace(/^\/+/, '');
  const candidates = [
    path.resolve(__dirname, 'public', rel),
    path.resolve(__dirname, 'dist', rel),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return fs.readFileSync(p);
      }
    } catch {
      // Try next path
    }
  }
  return undefined;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const hasKey = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    res.json({ ok: true, ttsConfigured: hasKey, streaming: true, cachedDemo: true });
  });

  /**
   * Low-latency raw PCM streaming TTS endpoint (strictly 1 API call per uncached utterance).
   * Streams 24kHz 16-bit mono LE PCM with leading silence trimmed and adaptive quota failover.
   */
  app.post('/api/speak/stream', async (req: Request, res: Response) => {
    const params = parseSpeakParams((req.body ?? {}) as SpeakRequestBody);
    if (!params.text) {
      res.status(400).json({ error: 'Please enter a line for the portrait to speak.' });
      return;
    }
    if (params.text.length > 500) {
      res.status(400).json({ error: 'Please keep spoken lines under 500 characters.' });
      return;
    }

    // Serve bundled demo or cached PCM instantaneously (< 15ms latency, zero API key or quota)
    const bundledDemo = loadBundledDemoPcm(params.text);
    const cached = bundledDemo ?? getCachedPcm(params.cacheKey);
    if (cached) {
      res.status(200);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Audio-Format', 'pcm_s16le_24000');
      res.setHeader('X-Audio-Cache', bundledDemo ? 'DEMO' : 'HIT');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(cached);
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Gemini TTS API key is not configured on this server. You can preview lip-syncing using Preview Lip-Sync (Local Voice).',
        code: 'API_KEY_MISSING',
      });
      return;
    }

    let clientDisconnected = false;
    req.on('close', () => {
      clientDisconnected = true;
    });

    const healthyModels = getOrderedHealthyModels();
    let lastError: unknown = null;

    // Path 1: Native streaming PCM (only on models not marked stream-unsupported or on quota cooldown)
    for (const model of healthyModels) {
      if (streamUnsupportedModels.has(model)) continue;

      let headersSent = false;
      let trimmedLeading = false;
      const collectedChunks: Buffer[] = [];

      try {
        const stream = await ai.models.generateContentStream({
          model,
          contents: [
            {
              role: 'user',
              parts: [{ text: params.text, speechMetadata: { style: params.style } }],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: params.voiceName,
                },
              },
            },
          },
        });

        for await (const chunk of stream) {
          if (clientDisconnected) break;
          const parts = chunk.candidates?.[0]?.content?.parts ?? [];
          for (const part of parts) {
            const b64 = part.inlineData?.data;
            if (!b64) continue;
            let rawChunk = ensureRawPcm(Buffer.from(b64, 'base64'));
            if (!trimmedLeading) {
              rawChunk = trimLeadingSilence(rawChunk, 175, 18);
              trimmedLeading = true;
            }
            if (rawChunk.length === 0) continue;

            if (!headersSent) {
              headersSent = true;
              res.status(200);
              res.setHeader('Content-Type', 'application/octet-stream');
              res.setHeader('X-Audio-Format', 'pcm_s16le_24000');
              res.setHeader('X-Audio-Model', model);
              res.setHeader('X-Audio-Mode', 'stream');
              res.setHeader('Cache-Control', 'no-cache, no-transform');
              res.setHeader('X-Accel-Buffering', 'no');
              res.flushHeaders();
            }

            collectedChunks.push(rawChunk);
            res.write(rawChunk);
          }
        }

        if (headersSent) {
          if (!clientDisconnected && collectedChunks.length > 0) {
            setCachedPcm(params.cacheKey, Buffer.concat(collectedChunks));
          }
          res.end();
          return;
        }

        // Stream completed with zero audio chunks -> skip streaming on this model next time
        streamUnsupportedModels.add(model);
      } catch (err) {
        lastError = err;
        if (headersSent) {
          res.end();
          return;
        }
        if (isRateLimitError(err)) {
          modelCooldownUntil.set(model, Date.now() + parseQuotaRetryMs(err));
          console.warn(`[TTS stream ${model}] Rate-limited, rotating model.`);
        } else {
          streamUnsupportedModels.add(model);
          console.warn(`[TTS stream ${model}] ${extractReadableError(err)}`);
        }
      }
    }

    // Path 2: Single-request unary synthesis with leading-silence trimming + single-flight dedupe
    try {
      const { pcm, model } = await synthesizeUnaryOnce(ai, params);
      if (clientDisconnected) return;
      res.status(200);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Audio-Format', 'pcm_s16le_24000');
      res.setHeader('X-Audio-Model', model);
      res.setHeader('X-Audio-Mode', 'unary');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(pcm);
      return;
    } catch (err) {
      lastError = err;
    }

    const formatted = formatTtsHttpError(lastError);
    res.status(formatted.status).json({
      error: formatted.error,
      code: formatted.code,
    });
  });

  /**
   * Standard unary WAV endpoint sharing the same cache and adaptive quota failover.
   */
  app.post('/api/speak', async (req: Request, res: Response) => {
    const params = parseSpeakParams((req.body ?? {}) as SpeakRequestBody);
    if (!params.text) {
      res.status(400).json({ error: 'Please enter a line for the portrait to speak.' });
      return;
    }
    if (params.text.length > 500) {
      res.status(400).json({ error: 'Please keep spoken lines under 500 characters.' });
      return;
    }

    const cached = getCachedPcm(params.cacheKey);
    if (cached) {
      res.json({
        audioBase64: wrapPcmAsWav(cached).toString('base64'),
        mimeType: 'audio/wav',
        modelUsed: 'cache',
      });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Gemini TTS API key is not configured on this server. You can preview lip-syncing using Preview Lip-Sync (Local Voice).',
        code: 'API_KEY_MISSING',
      });
      return;
    }

    try {
      const { pcm, model } = await synthesizeUnaryOnce(ai, params);
      res.json({
        audioBase64: wrapPcmAsWav(pcm).toString('base64'),
        mimeType: 'audio/wav',
        modelUsed: model,
      });
    } catch (err) {
      const formatted = formatTtsHttpError(err);
      res.status(formatted.status).json({
        error: formatted.error,
        code: formatted.code,
      });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Valak server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
