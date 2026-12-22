import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import type { Connect, Plugin } from 'vite';

const interactions = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const config = {
  model: 'gemini-live-1',
  store: false,
  system_instruction: 'You are a clay sculpture that just woke up and is speaking for the first time. ' +
    'Be curious, gentle and lightly funny. Speak in a calm, low voice, only in English. ' +
    'Reply in one to three short sentences. Before every reply, call set_mood exactly once ' +
    'with the feeling that fits that reply; use neutral only when nothing else fits. ' +
    'Never mention the tool or the call.',
  generation_config: { speech_config: [{ voice: 'Algieba', language: 'en-US' }] },
  tools: [{
    type: 'function',
    name: 'set_mood',
    description: 'Show your current feeling and its strength on your face.',
    parameters: {
      type: 'object',
      properties: {
        mood: { type: 'string', enum: ['neutral', 'curious', 'amused', 'surprised'] },
        intensity: { type: 'number', minimum: 0, maximum: 1 },
      },
      required: ['mood', 'intensity'],
    },
  }],
};

function readKey() {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (key) return key;
  try {
    const file = readFileSync(new URL('../../.env', import.meta.url), 'utf8');
    return parseEnv(file).GEMINI_API_KEY?.trim();
  } catch {
    return undefined;
  }
}

function localRequest(req: Connect.IncomingMessage) {
  const { remoteAddress } = req.socket;
  const { host, origin } = req.headers;
  const scheme = 'encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http';
  return (remoteAddress === '::1' || /^(?:::ffff:)?127\.\d+\.\d+\.\d+$/.test(remoteAddress ?? ''))
    && /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/.test(host ?? '')
    && origin === `${scheme}://${host}`
    && !req.headers.forwarded && !req.headers['x-forwarded-for'];
}

async function createSession(key: string) {
  async function post(path: string, body: object, field: string): Promise<string> {
    const response = await fetch(interactions + path, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error();
    const value = (await response.json())[field];
    if (typeof value !== 'string' || !value || value.includes(key)) throw new Error();
    return value;
  }

  const interactionId = await post('', config, 'id');
  const authToken = await post('/' + encodeURIComponent(interactionId) + '/auth_tokens', {
    // Reconnection reuses this token, so it must outlive the conversation, not just the start.
    expire_time: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
  }, 'auth_token');
  return { interactionId, authToken };
}

export function liveSession(getKey = readKey): Connect.NextHandleFunction {
  return async (req, res, next) => {
    if (req.url?.split('?')[0] !== '/api/live-session') return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    function reply(status: number, data: object) {
      res.statusCode = status;
      res.end(JSON.stringify(data));
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return reply(405, { error: 'POST required.' });
    }
    if (!localRequest(req)) return reply(403, { error: 'Local same-origin requests only.' });
    const key = getKey();
    if (!key) return reply(503, { error: 'Gemini API key is missing on the server.' });
    try {
      reply(200, await createSession(key));
    } catch {
      reply(502, { error: 'Could not create a Gemini Live session.' });
    }
  };
}

export function liveToken(): Plugin {
  return {
    name: 'live-token',
    configureServer(server) { server.middlewares.use(liveSession()); },
    configurePreviewServer(server) { server.middlewares.use(liveSession()); },
  };
}
