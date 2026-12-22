import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createAudioLipsync } from './lipsync/audio';
import type { VoiceEvents } from './voice';
import { startGptVoice } from './voice-gpt';
import { VOICES } from './voices';

vi.mock('./lipsync/audio', () => ({ createAudioLipsync: vi.fn() }));

const track = () => ({ kind: 'audio', enabled: true, stop: vi.fn(), onended: undefined as undefined | (() => void) });
class Stream {
  tracks = [track()];
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
  addTrack() {}
}
class Channel {
  readyState = 'open';
  sent: Record<string, unknown>[] = [];
  onmessage!: (event: { data: unknown }) => void;
  onclose!: () => void;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  emit(type: string, fields = {}) { this.onmessage({ data: JSON.stringify({ type, ...fields }) }); }
  close = vi.fn(() => this.onclose());
}
const peers: Peer[] = [];
class Peer {
  constructor() { peers.push(this); }
  dc = new Channel();
  iceGatheringState = 'complete';
  connectionState = 'connected';
  localDescription = { type: 'offer', sdp: 'v=0 offer' };
  createDataChannel = () => this.dc;
  addTrack = vi.fn();
  createOffer = async () => this.localDescription;
  setLocalDescription = vi.fn();
  setRemoteDescription = vi.fn();
  close = vi.fn();
  ontrack!: (event: { track: unknown }) => void;
  onconnectionstatechange!: () => void;
}
const node = () => ({ connect: vi.fn((to: unknown) => to), disconnect: vi.fn(), delayTime: { value: 0 } });
const ctx = {
  resume: vi.fn(), outputLatency: 0.02, destination: {},
  createMediaStreamSource: vi.fn(node),
};
const driver = {
  node: node(), level: 0, lagSec: 0, play: vi.fn(), say: vi.fn(), finish: vi.fn(), update: vi.fn(), close: vi.fn(),
};
const events = { onState: vi.fn(), onError: vi.fn(), onMood: vi.fn(), onTranscript: vi.fn() } satisfies VoiceEvents;
const fetchFake = vi.fn();
let mic: Stream;
let now = 0;
function frames(session: { update(ms: number): void }, ms: number) {
  for (let t = 0; t < ms; t += 50) { now += 50; session.update(50); }
}

beforeEach(() => {
  now = 5000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  mic = new Stream();
  driver.level = driver.lagSec = 0;
  fetchFake.mockImplementation(async () => Response.json({ id: 's1', sdp: 'v=0 answer' }));
  vi.stubGlobal('MediaStream', Stream);
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('Audio', class { play = async () => {}; pause() {} });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => mic } });
  vi.stubGlobal('fetch', fetchFake);
  vi.mocked(createAudioLipsync).mockResolvedValue(driver as never);
});
afterEach(() => {
  peers.length = 0;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function connected() {
  const session = await startGptVoice(ctx as never, events);
  await vi.waitFor(() => expect(peers[0]?.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'v=0 answer' }), { interval: 1 });
  peers[0].ontrack({ track: track() });
  peers[0].dc.emit('session.started');
  return { session, dc: peers[0].dc, say: (delta: string) => peers[0].dc.emit('session.output_transcript.delta', { delta }) };
}
const states = () => events.onState.mock.calls.flat();

test('posts the offer, then follows a reply from its words and its silence', async () => {
  const { session, dc, say } = await connected();
  expect(fetchFake.mock.calls[0]).toMatchObject(['/api/gpt-live-session?voice=vesper', { method: 'POST', body: 'v=0 offer' }]);
  dc.emit('session.input_transcript.delta', { delta: ' Hello .What' });
  say(' Oh,');
  dc.emit('session.input_transcript.delta', { delta: ' now' }); // the user's last word can come after
  expect(events.onTranscript).toHaveBeenCalledWith('user', 'Hello. What now', false);
  say(' [s'); say('igh]'); say(' hel'); say('lo.');
  expect(driver.say.mock.calls.flat()).toEqual([' Oh,', ' ', ' hel', 'lo.']);
  expect(states()).toEqual(['connecting', 'listening', 'speaking']);
  expect(events.onMood.mock.calls).toEqual([['sad', 1]]); // the sigh is not heard as a word, but it shows
  expect(driver.play).toHaveBeenCalledOnce();
  frames(session, 1000); // quiet, but the last word may still be on its way
  driver.level = 0.5; frames(session, 300);
  driver.level = 0; frames(session, 550);
  expect(driver.finish).not.toHaveBeenCalled();
  frames(session, 200);
  expect(driver.finish).toHaveBeenCalledOnce();
  expect(events.onTranscript).toHaveBeenCalledWith('model', 'Oh, hello.', true);
  expect(states().at(-1)).toBe('listening');
});

test('a late loudspeaker does not end a reply before it is heard', async () => {
  const { session, say } = await connected();
  driver.lagSec = 0.5;
  say(' Hi.');
  frames(session, 1600); // the sound can be 1.1 s behind its word, and is heard another 0.5 s later
  expect(states().at(-1)).toBe('speaking');
  driver.level = 0.5; frames(session, 300);
  driver.level = 0; frames(session, 700);
  expect(states().at(-1)).toBe('listening');
});

test('thinks between the last word of the user and the reply, but not for ever', async () => {
  const { session, dc, say } = await connected();
  const hear = (delta: string) => dc.emit('session.input_transcript.delta', { delta });
  hear('Well'); frames(session, 700);
  expect(states().at(-1)).toBe('thinking');
  hear(' then'); // only a pause
  expect(states().at(-1)).toBe('listening');
  frames(session, 700);
  say(' Yes.');
  expect(states().slice(-2)).toEqual(['thinking', 'speaking']);
  frames(session, 3000);
  expect(states().at(-1)).toBe('listening');
  hear('Hm'); frames(session, 5000);
  expect(states().slice(-2)).toEqual(['thinking', 'listening']);
});

test('separates words when a reply is cut off and another starts at once', async () => {
  const { session, say } = await connected();
  driver.level = 0.5;
  say(' packing [si'); now += 1100; say("I'm");
  expect(driver.say).toHaveBeenLastCalledWith(" I'm");
});

test('splits replies that ran on while the tab was hidden', async () => {
  const { session, say } = await connected();
  say(' First.'); now += 4000; say(' Second.');
  expect(driver.finish).toHaveBeenCalledOnce();
  expect(events.onTranscript).toHaveBeenCalledWith('model', 'First.', true);
  expect(events.onTranscript).toHaveBeenLastCalledWith('model', 'Second.', false);
  now += 4000; session.update(8000);
  expect(states().at(-1)).toBe('speaking'); // one long frame is not a silence
});

test('ends the billed session when stopped before the channel is open', async () => {
  let answer!: (r: Response) => void;
  fetchFake.mockImplementationOnce(() => new Promise(r => { answer = r; }));
  const early = await startGptVoice(ctx as never, events);
  await vi.waitFor(() => expect(fetchFake).toHaveBeenCalled(), { interval: 1 });
  await early.stop();
  answer(Response.json({ id: 's1', sdp: 'v=0 answer' }));
  const hungUp = ['/api/gpt-live-hangup', { method: 'POST', body: 's1', keepalive: true }];
  await vi.waitFor(() => expect(fetchFake.mock.calls.at(-1)).toEqual(hungUp), { interval: 1 });
  expect(peers[0].setRemoteDescription).not.toHaveBeenCalled();
  peers.length = 0;
  fetchFake.mockClear();
  const { session, dc } = await connected();
  dc.readyState = 'connecting';
  await session.stop();
  expect(fetchFake.mock.calls.at(-1)).toEqual(hungUp);
  expect(peers[0].close).toHaveBeenCalled();
});

test('answers a delegation, since nothing else will', async () => {
  const { dc } = await connected();
  dc.emit('session.delegation.created', { delegation: { id: 'd1' } });
  expect(dc.sent).toMatchObject([{ type: 'session.thinking.append', delegation_id: 'd1' }]);
});

test('stop silences at once, asks the server to close, then hangs up', async () => {
  const { session, dc } = await connected();
  await session.stop();
  expect(session.lips).toBeUndefined();
  expect(mic.tracks[0].stop).toHaveBeenCalled();
  expect(driver.close).toHaveBeenCalled(); // that cuts the way to the loudspeaker
  expect(dc.sent).toEqual([{ type: 'session.close' }]);
  expect(peers[0].close).not.toHaveBeenCalled();
  dc.emit('session.closed');
  expect(peers[0].close).toHaveBeenCalledOnce();
  expect(states().at(-1)).toBe('idle');
  expect(events.onError).not.toHaveBeenCalled();
});

test('mutes the microphone, and reports a dropped connection and a missing key', async () => {
  const { session } = await connected();
  session.setMuted(true);
  expect(mic.tracks[0].enabled).toBe(false);
  peers[0].connectionState = 'failed';
  peers[0].onconnectionstatechange();
  expect(events.onError).toHaveBeenCalledWith(expect.stringMatching(/connection lost/i));
  events.onError.mockClear();
  fetchFake.mockImplementation(async () => new Response('', { status: 503 }));
  await startGptVoice(ctx as never, events);
  await vi.waitFor(() => expect(events.onError).toHaveBeenCalledWith(expect.stringMatching(/OpenAI API key is missing/)), { interval: 1 });
});

test('asks for the chosen voice, and follows it with its own lip model', async () => {
  const model = vi.fn(async () => 'the model of Halo' as never);
  await startGptVoice(ctx as never, events, { voice: { ...VOICES.gpt[0], model } });
  await vi.waitFor(() => expect(fetchFake).toHaveBeenCalled(), { interval: 1 });
  expect(fetchFake.mock.calls[0][0]).toBe('/api/gpt-live-session?voice=halo');
  expect(await vi.mocked(createAudioLipsync).mock.calls[0][1]).toBe('the model of Halo');
});
