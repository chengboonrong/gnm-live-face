import { afterEach, expect, test, vi } from 'vitest';
import type { Connect } from 'vite';
import { liveSession } from './live-token';

const secret = 'fake-server-secret';
const upstream = vi.fn();
const host = 'localhost:5173';

async function request({ method = 'POST', origin = 'http://' + host, address = '::1',
  hostname = host, key = secret, forwarded = '' } = {}) {
  vi.stubGlobal('fetch', upstream);
  const req = {
    method, url: '/api/live-session', socket: { remoteAddress: address },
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
