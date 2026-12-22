import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import type { ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import { CLAY } from '../src/character.ts';
import { MOODS } from '../src/mood.ts';
import { VOICES, type Service } from '../src/voices.ts';

const interactions = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const PERSONA = 'You are a clay sculpture that just woke up and is speaking for the first time. ' +
  'Be curious, gentle and lightly funny. Speak calmly, in your natural voice and only in English. ' +
  'Reply in one to three short sentences. ';
const gemini = (voice: string) => ({
  model: 'gemini-live-1',
  store: false,
  system_instruction: PERSONA + 'Before every reply, call set_mood exactly once ' +
    'with the feeling that fits that reply; use neutral only when nothing else fits. ' +
    'Never mention the tool or the call.',
  generation_config: { speech_config: [{ voice, language: 'en-US' }] },
  tools: [{
    type: 'function',
    name: 'set_mood',
    description: 'Show your current feeling and its strength on your face.',
    parameters: {
      type: 'object',
      properties: {
        mood: { type: 'string', enum: MOODS },
        intensity: { type: 'number', minimum: 0, maximum: 1 },
      },
      required: ['mood', 'intensity'],
    },
  }],
});

function readKey(name: string) {
  const key = process.env[name]?.trim();
  if (key) return key;
  try {
    const file = readFileSync(new URL('../../.env', import.meta.url), 'utf8');
    return parseEnv(file)[name]?.trim();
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

async function createSession(key: string, voice: string) {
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

  const interactionId = await post('', gemini(voice), 'id');
  const authToken = await post('/' + encodeURIComponent(interactionId) + '/auth_tokens', {
    // Reconnection reuses this token, so it must outlive the conversation, not just the start.
    expire_time: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
  }, 'auth_token');
  return { interactionId, authToken };
}

const gptLive = (voice: string) => ({
  model: 'gpt-live-1.2',
  store: false,
  audio: { output: { voice } },
  instructions: PERSONA + 'Never delegate; answer everything yourself.',
});

const sessions = 'https://api.openai.com/v1/live/sessions';

async function body(req: Connect.IncomingMessage) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 65_536) throw new Error();
  }
  return text;
}

/** For a session the page never got to talk to, and so cannot close itself. It bills until closed. */
async function hangUpGpt(key: string, id: string) {
  if (!/^[\w-]{1,200}$/.test(id)) throw new Error();
  const response = await fetch(`${sessions}/${id}/hangup`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key }, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error();
  return {};
}

/** The key stays here: the browser sends its SDP offer and gets only the answer back. */
async function createGptSession(key: string, voice: string, req: Connect.IncomingMessage, res: ServerResponse) {
  const sdp = await body(req);
  if (!sdp.startsWith('v=0')) throw new Error();
  const response = await fetch(sessions, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: gptLive(voice), transport: { type: 'webrtc', sdp } }),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error();
  const { session, transport } = await response.json();
  const id = session?.id, answer = transport?.sdp;
  if (typeof id !== 'string' || typeof answer !== 'string' || !answer || (id + answer).includes(key)) throw new Error();
  if (res.destroyed) await hangUpGpt(key, id); // the page was closed while this was starting
  return { id, sdp: answer };
}

function endpoint(path: string, label: string, service: Service, getKey: () => string | undefined,
  create: (key: string, voice: string, req: Connect.IncomingMessage, res: ServerResponse) => Promise<object>): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const [at, query] = (req.url ?? '').split('?');
    if (at !== path) return next();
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
    const voice = new URLSearchParams(query).get('voice') ?? CLAY.voice[service];
    if (!VOICES[service].some(v => v.id === voice)) return reply(400, { error: `${label} has no such voice.` });
    const key = getKey();
    if (!key) return reply(503, { error: `${label} API key is missing on the server.` });
    try {
      reply(200, await create(key, voice, req, res));
    } catch {
      reply(502, { error: `The request to ${label} failed.` });
    }
  };
}

export const liveSession = (getKey = () => readKey('GEMINI_API_KEY')) =>
  endpoint('/api/live-session', 'Gemini', 'gemini', getKey, createSession);
export const gptLiveSession = (getKey = () => readKey('OPENAI_API_KEY')) =>
  endpoint('/api/gpt-live-session', 'OpenAI', 'gpt', getKey, createGptSession);
export const gptLiveHangUp = (getKey = () => readKey('OPENAI_API_KEY')) =>
  endpoint('/api/gpt-live-hangup', 'OpenAI', 'gpt', getKey, async (key, _voice, req) => hangUpGpt(key, await body(req)));

export function liveToken(): Plugin {
  return {
    name: 'live-token',
    configureServer(server) { server.middlewares.use(liveSession()).use(gptLiveSession()).use(gptLiveHangUp()); },
    configurePreviewServer(server) { server.middlewares.use(liveSession()).use(gptLiveSession()).use(gptLiveHangUp()); },
  };
}
