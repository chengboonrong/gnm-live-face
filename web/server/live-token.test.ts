import { afterEach, expect, test, vi } from 'vitest';
import type { Connect } from 'vite';
import { VOICES } from '../src/voices';
import { gptLiveHangUp, gptLiveSession, liveSession } from './live-token';

const secret = 'fake-server-secret';
const upstream = vi.fn();
const host = 'localhost:5173';

async function request({ method = 'POST', origin = 'http://' + host, address = '::1',
  hostname = host, key = secret, forwarded = '', query = '' } = {}) {
  vi.stubGlobal('fetch', upstream);
  const req = {
    method, url: '/api/live-session' + query, socket: { remoteAddress: address },
    headers: { origin, host: hostname, 'x-forwarded-for': forwarded },
    body: { model: 'other', system_instruction: 'override', tools: [] },
  };
  const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
  const next = vi.fn();
  type Args = Parameters<Connect.NextHandleFunction>;
  await liveSession(() => key)(req as unknown as Args[0], res as unknown as Args[1], next);
  expect(next).not.toHaveBeenCalled();
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  expect(JSON.stringify(res.end.mock.calls)).not.toContain(secret);
  return { status: res.statusCode, body: JSON.parse(res.end.mock.calls[0][0]) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  upstream.mockReset();
});

test('creates a fixed live interaction and only returns scoped credentials', async () => {
  const start = Date.now();
  upstream.mockResolvedValueOnce(Response.json({ id: 'i-1', debug: secret }))
    .mockResolvedValueOnce(Response.json({ auth_token: 'auth_tokens/abc', debug: secret }));
  expect(await request({ address: '::ffff:127.0.0.1' })).toEqual({
    status: 200, body: { interactionId: 'i-1', authToken: 'auth_tokens/abc' },
  });
  const [[url, first], [tokenUrl, second]] = upstream.mock.calls;
  expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
  expect(tokenUrl).toBe(url + '/i-1/auth_tokens');
  for (const init of [first, second]) {
    expect(init.method).toBe('POST');
    expect(init.headers['x-goog-api-key']).toBe(secret);
    expect(init.body).not.toContain(secret);
    expect(init.redirect).toBe('error');
  }
  const config = JSON.parse(first.body);
  expect(config).toMatchObject({
    model: 'gemini-live-1', store: false,
    generation_config: { speech_config: [{ voice: 'Algieba', language: 'en-US' }] },
    tools: [{ type: 'function', name: 'set_mood' }],
  });
  expect(config.system_instruction).toContain('clay sculpture');
  expect(config.system_instruction).not.toMatch(/low voice/); // half of the voices are not low
  expect(config.generation_config).not.toHaveProperty('thinking_level');
  const expiry = Date.parse(JSON.parse(second.body).expire_time);
  expect(expiry - start).toBeGreaterThan(60 * 60_000); // reconnecting an hour in must still work
  expect(expiry - start).toBeLessThan(3 * 60 * 60_000);
});

test.each([
  [{ method: 'GET' }, 405], [{ method: 'OPTIONS' }, 405], [{ origin: '' }, 403],
  [{ origin: 'https://' + host }, 403], [{ origin: 'http://localhost:3000' }, 403],
  [{ origin: 'http://evil.example', hostname: 'evil.example' }, 403],
  [{ address: '192.168.1.4' }, 403], [{ forwarded: '192.168.1.4' }, 403],
  [{ address: '127.0.0.1', key: '' }, 503],
] as const)('rejects %o before contacting Google', async (options, status) => {
  const result = await request(options);
  expect(result.status).toBe(status);
  if (status === 503) expect(result.body.error).toMatch(/key is missing/i);
  expect(upstream).not.toHaveBeenCalled();
});

test('never forwards upstream errors, exceptions, or reflected keys', async () => {
  upstream.mockResolvedValueOnce(new Response(secret, { status: 401 }))
    .mockRejectedValueOnce(new Error(secret))
    .mockResolvedValueOnce(Response.json({ id: secret }))
    .mockResolvedValueOnce(Response.json({ id: 'ok' }))
    .mockResolvedValueOnce(Response.json({ auth_token: 'prefix-' + secret }))
    .mockResolvedValueOnce(Response.json({ id: 'ok' }))
    .mockResolvedValueOnce(new Response(secret, { status: 429 }));
  for (let i = 0; i < 5; i++) expect((await request()).status).toBe(502);
});

async function gpt(sdp: string, { key = secret, origin = 'http://' + host, hangUp = false, gone = false, query = '' } = {}) {
  vi.stubGlobal('fetch', upstream);
  const req = {
    method: 'POST', url: (hangUp ? '/api/gpt-live-hangup' : '/api/gpt-live-session') + query, socket: { remoteAddress: '::1' }, headers: { origin, host },
    async *[Symbol.asyncIterator]() { yield sdp; },
  };
  const res = { destroyed: gone, statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
  await (hangUp ? gptLiveHangUp : gptLiveSession)(() => key)(req as never, res as never, vi.fn());
  expect(JSON.stringify(res.end.mock.calls)).not.toContain(secret);
  return { status: res.statusCode, body: JSON.parse(res.end.mock.calls[0][0]) };
}

test('trades an SDP offer for an answer with a fixed GPT-Live session', async () => {
  upstream.mockResolvedValueOnce(Response.json({ session: { id: 's', debug: secret }, transport: { sdp: 'v=0 answer' } }));
  expect(await gpt('v=0 offer')).toEqual({ status: 200, body: { id: 's', sdp: 'v=0 answer' } });
  const [url, init] = upstream.mock.calls[0];
  expect(url).toBe('https://api.openai.com/v1/live/sessions');
  expect(init.headers.Authorization).toBe('Bearer ' + secret);
  expect(JSON.parse(init.body)).toMatchObject({
    session: { model: 'gpt-live-1.2', store: false, audio: { output: { voice: 'vesper' } } },
    transport: { type: 'webrtc', sdp: 'v=0 offer' },
  });
});

test('rejects bad offers, foreign pages and missing keys before contacting OpenAI, and hides its errors', async () => {
  expect((await gpt('hello')).status).toBe(502);
  expect((await gpt('v=0' + 'x'.repeat(70_000))).status).toBe(502);
  expect((await gpt('v=0', { origin: 'http://evil.example' })).status).toBe(403);
  expect(await gpt('v=0', { key: '' })).toMatchObject({ status: 503, body: { error: 'OpenAI API key is missing on the server.' } });
  expect(upstream).not.toHaveBeenCalled();
  upstream.mockResolvedValueOnce(new Response(secret, { status: 401 }));
  expect(await gpt('v=0')).toEqual({ status: 502, body: { error: 'The request to OpenAI failed.' } });
});

test('hangs up a session by id, and one whose page has gone', async () => {
  upstream.mockImplementation(async () => Response.json({ session: { id: 'live_1' }, transport: { sdp: 'v=0 answer' } }));
  expect((await gpt('live_1', { hangUp: true })).status).toBe(200);
  expect(upstream.mock.calls.map(c => c[0])).toEqual(['https://api.openai.com/v1/live/sessions/live_1/hangup']);
  expect((await gpt('../x', { hangUp: true })).status).toBe(502);
  expect(upstream).toHaveBeenCalledTimes(1);
  await gpt('v=0 offer', { gone: true });
  expect(upstream.mock.calls.at(-1)![0]).toBe('https://api.openai.com/v1/live/sessions/live_1/hangup');
});

test('starts every voice of its own service, and only those', async () => {
  upstream.mockImplementation(async () => Response.json({ id: 'i', auth_token: 't', session: { id: 's' }, transport: { sdp: 'v=0 answer' } }));
  for (const { id } of VOICES.gemini) {
    upstream.mockClear();
    expect((await request({ query: '?voice=' + id })).status).toBe(200);
    expect(JSON.parse(upstream.mock.calls[0][1].body).generation_config.speech_config).toEqual([{ voice: id, language: 'en-US' }]);
  }
  for (const { id } of VOICES.gpt) {
    upstream.mockClear();
    expect((await gpt('v=0 offer', { query: '?voice=' + id })).status).toBe(200);
    expect(JSON.parse(upstream.mock.calls[0][1].body).session.audio).toEqual({ output: { voice: id } });
  }
  upstream.mockClear();
  for (const query of ['vesper', '', 'kore', 'Kore%20', ' Kore', 'Kore%00', 'Kore,Puck', 'constructor', '__proto__', '0', '%', 'x&voice=Kore'].map(v => '?voice=' + v)) {
    expect(await request({ query }), query).toEqual({ status: 400, body: { error: 'Gemini has no such voice.' } });
  }
  for (const query of ['?voice=Kore', '?voice=marin', '?voice=', '?voice=vesper%22']) {
    expect(await gpt('v=0 offer', { query }), query).toEqual({ status: 400, body: { error: 'OpenAI has no such voice.' } });
  }
  expect((await request({ query: '?voice=x', origin: 'http://evil.example' })).status).toBe(403); // tells others nothing
  expect(upstream).not.toHaveBeenCalled();
});
