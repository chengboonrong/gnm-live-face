import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createAudioLipsync } from './lipsync/audio';
import { startVoice, type VoiceEvents } from './voice';
import { VOICES } from './voices';

vi.mock('./lipsync/audio', () => ({ createAudioLipsync: vi.fn() }));

class Track {
  kind = 'audio';
  enabled = true;
  stop = vi.fn();
}

class Stream {
  tracks: Track[] = [];
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
  addTrack(track: Track) { this.tracks.push(track); }
  removeTrack(track: Track) { this.tracks = this.tracks.filter(t => t !== track); }
}

// Like the real service: we send on our channel, but every event arrives on a
// second channel that the server opens (delivered through ondatachannel).
class Channel {
  server?: Channel;
  readyState = 'open';
  sent: unknown[] = [];
  onmessage!: (event: { data: unknown }) => void;
  onclose!: () => void;
  send(frame: string) { this.sent.push(JSON.parse(frame)); }
  emit(event_type: string, fields = {}) {
    this.server!.onmessage({ data: JSON.stringify({ event_type, ...fields }) });
  }
  close = vi.fn(() => this.onclose());
}

const peers: Peer[] = [];
class Peer {
  constructor() { peers.push(this); }
  dc = new Channel();
  createDataChannel = vi.fn(() => this.dc);
  addTrack = vi.fn();
  addTransceiver = vi.fn();
  close = vi.fn();
  localDescription = { type: 'offer', sdp: 'offer' };
  createOffer = async () => this.localDescription;
  setLocalDescription = vi.fn();
  setRemoteDescription = vi.fn();
  ontrack!: (event: { track: Track }) => void;
  ondatachannel!: (event: { channel: Channel }) => void;
}

function node() {
  return {
    connect: vi.fn((dest: unknown) => dest),
    disconnect: vi.fn(),
    port: { close: vi.fn() },
    delayTime: { value: 0 },
  };
}

const mic = new Stream();
const getUserMedia = vi.fn(async () => mic);
const fetchFake = vi.fn(async (url: string | URL, _init: RequestInit) => {
  return Response.json(String(url).startsWith('/api/live-session?')
    ? { interactionId: 'test', authToken: 'auth_tokens/test' }
    : { answer_sdp: 'answer' });
});
const ctx = {
  resume: vi.fn(), outputLatency: 0.02, destination: {},
  createMediaStreamSource: vi.fn(node),
};
const driver = { node: node(), play: vi.fn(), silence: vi.fn(), say: vi.fn(), finish: vi.fn(), update: vi.fn(), close: vi.fn() };
const events = {
  onState: vi.fn(), onError: vi.fn(), onMood: vi.fn(), onTranscript: vi.fn(), onInterrupted: vi.fn(),
} satisfies VoiceEvents;

beforeEach(() => {
  vi.stubGlobal('MediaStream', Stream);
  vi.stubGlobal('RTCPeerConnection', Peer);
  vi.stubGlobal('Audio', class { play = async () => {}; pause() {} });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('fetch', fetchFake);
  vi.mocked(createAudioLipsync).mockResolvedValue(driver as unknown as Awaited<ReturnType<typeof createAudioLipsync>>);
  mic.tracks = [new Track()];
});

afterEach(() => {
  peers.length = 0;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function start(useMic = false) {
  return startVoice(ctx as unknown as AudioContext, events, { mic: useMic });
}

async function connected(index = 0) {
  await vi.waitFor(() => expect(peers[index]?.setRemoteDescription).toHaveBeenCalledWith({
    type: 'answer', sdp: 'answer',
  }), { interval: 1 });
  const peer = peers[index];
  peer.ontrack({ track: new Track() });
  peer.dc.server = new Channel();
  peer.ondatachannel({ channel: peer.dc.server });
  peer.dc.emit('interaction.connected');
  return peer;
}

test('receive-only SDP, queued input, statuses and interleaved transcript fragments', async () => {
  const session = await start();
  session.sendText('Hello');
  const peer = await connected();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(peer.createDataChannel).toHaveBeenCalledWith('events');
  expect(peer.addTransceiver).toHaveBeenCalledWith('audio', { direction: 'recvonly' });
  const [url, init] = fetchFake.mock.calls[1];
  expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/interactions/test:webrtc?auth_token=auth_tokens%2Ftest');
  expect(JSON.parse(String(init.body))).toEqual({ offer_sdp: 'offer' });
  const { dc } = peer;
  expect(dc.sent).toEqual([{ event_type: 'input', content: [{ type: 'text', text: 'Hello' }] }]);
  dc.server!.onmessage({ data: 'not JSON' });
  dc.emit('step.start');
  dc.server!.onmessage({ data: new TextEncoder().encode(JSON.stringify({ events: [
    { event_type: 'output.transcript.start', transcript_id: 'u', source: 'user' },
    { event_type: 'output.transcript.delta', transcript_id: 'u', text: 'He', transcription_type: 'interim' },
    { event_type: 'output.transcript.delta', transcript_id: 'u', text: 'Hello', transcription_type: 'final' },
    { event_type: 'output.transcript.start', transcript_id: 'm', source: 'model' },
    { event_type: 'output.transcript.delta', transcript_id: 'm', text: 'Hi' },
    { event_type: 'output.transcript.stop', transcript_id: 'u' },
    { event_type: 'output.transcript.delta', transcript_id: 'm', text: '!' },
    { event_type: 'output.transcript.stop', transcript_id: 'm' },
  ] })).buffer });
  dc.emit('interaction.status_update', { status: 'idle' });
  expect(events.onTranscript.mock.calls).toEqual([
    ['user', 'He', false], ['user', 'Hello', false], ['model', 'Hi', false],
    ['user', 'Hello', true], ['model', 'Hi!', false], ['model', 'Hi!', true],
  ]);
  expect(events.onState.mock.calls.flat()).toEqual(['connecting', 'listening', 'thinking', 'speaking', 'listening']);
  await session.stop();
});

test('clamps both bounds, ignores invalid mood calls and answers each known call', async () => {
  const session = await start();
  const { dc } = await connected();
  const args = [
    { mood: 'surprised', intensity: 2 }, { mood: 'neutral', intensity: -1 },
    { mood: 'amused', intensity: 0.4 }, { mood: 'angry', intensity: 1 },
    { mood: 'curious', intensity: '1' }, { mood: 'amused' }, null, [],
  ];
  args.forEach((value, i) => dc.emit('function_call', {
    call_id: String(i), name: 'set_mood', arguments: value,
  }));
  dc.emit('function_call', { name: 'set_mood', arguments: args[0] });
  dc.emit('function_call', { name: 'unknown', call_id: '9', arguments: args[0] });
  expect(events.onMood.mock.calls).toEqual([['surprised', 1], ['neutral', 0], ['amused', 0.4]]);
  expect(dc.sent).toEqual(args.map((_, i) => ({
    event_type: 'function_result', name: 'set_mood', call_id: String(i),
    is_error: i >= 3, result: { ok: i < 3 },
  })));
  await session.stop();
});

test('gives the lips the words of the reply, once each, and says when it is over', async () => {
  const session = await start();
  const { dc } = await connected();
  dc.emit('output.transcript.start', { transcript_id: 'u', source: 'user' });
  dc.emit('output.transcript.delta', { transcript_id: 'u', text: 'Who?' });
  dc.emit('output.transcript.start', { transcript_id: 'm', source: 'model' });
  dc.emit('output.transcript.delta', { transcript_id: 'm', text: 'It', transcription_type: 'interim' });
  dc.emit('output.transcript.delta', { transcript_id: 'm', text: 'It is', transcription_type: 'final' });
  dc.emit('output.transcript.delta', { transcript_id: 'm', text: ' me.' });
  expect(driver.say.mock.calls.flat()).toEqual([' ', 'It is', ' me.']);
  expect(driver.finish).not.toHaveBeenCalled();
  dc.emit('interaction.status_update', { status: 'idle' });
  expect(driver.finish).toHaveBeenCalledOnce();
  await session.stop();
});

test('interruption silences the voice at once and the next reply is heard again', async () => {
  const session = await start();
  const { dc } = await connected();
  const source = ctx.createMediaStreamSource.mock.results[0].value;
  expect(source.connect).toHaveBeenCalledWith(driver.node);
  expect(driver.play).toHaveBeenCalledOnce();
  expect(session.lips).toBe(driver);
  dc.emit('output.transcript.start', { transcript_id: 'old', source: 'model' });
  dc.emit('output.transcript.delta', { transcript_id: 'old', text: 'Cut o' });
  dc.emit('output.interrupted');
  expect(driver.silence).toHaveBeenCalledOnce();
  expect(events.onTranscript).toHaveBeenLastCalledWith('model', 'Cut o', true);
  expect(events.onInterrupted).toHaveBeenCalledOnce();
  driver.play.mockClear();
  session.update(16);
  expect(driver.update).toHaveBeenLastCalledWith(16); // what the loudspeaker still holds is still mouthed
  dc.emit('interaction.status_update', { status: 'in_progress' });
  expect(driver.play).not.toHaveBeenCalled(); // only new model output reopens the sound
  dc.emit('output.transcript.start', { transcript_id: 'next', source: 'model' });
  expect(driver.play).toHaveBeenCalled();
  await session.stop();
  expect(driver.close).toHaveBeenCalledOnce();
  expect(session.lips).toBeUndefined();
});

test('reconnects with the same muted microphone and credentials, releases on drop', async () => {
  const session = await start(true);
  const first = await connected();
  const [track] = mic.tracks;
  session.setMuted(true);
  expect(track.enabled).toBe(false);
  first.dc.emit('interaction.requires_reconnection');
  const second = await connected(1);
  expect(first.close).toHaveBeenCalledOnce();
  expect(second.addTrack).toHaveBeenCalledWith(track, mic);
  expect(track.stop).not.toHaveBeenCalled();
  expect(String(fetchFake.mock.calls[2][0])).toBe(String(fetchFake.mock.calls[1][0]));
  expect(session.remote.getTracks()).toHaveLength(1);
  first.dc.onclose();
  expect(events.onError).not.toHaveBeenCalled();
  second.dc.onclose();
  expect(events.onError).toHaveBeenCalledOnce();
  await session.stop();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(second.close).toHaveBeenCalledOnce();
  expect(events.onState).toHaveBeenLastCalledWith('idle');
});

test('stop while the permission prompt is pending disposes a late microphone', async () => {
  let grant!: (stream: Stream) => void;
  getUserMedia.mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
  const session = await start(true);
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce(), { interval: 1 });
  await session.stop();
  await session.stop();
  grant(mic);
  await vi.waitFor(() => expect(mic.tracks[0].stop).toHaveBeenCalledOnce(), { interval: 1 });
  expect(fetchFake).not.toHaveBeenCalled();
  expect(events.onError).not.toHaveBeenCalled();
});

test('denied microphone ends startup before any quota is spent', async () => {
  getUserMedia.mockRejectedValueOnce(new Error('denied'));
  await start(true);
  await vi.waitFor(() => expect(events.onError).toHaveBeenCalledWith(expect.stringMatching(/microphone/i)), { interval: 1 });
  expect(events.onState).toHaveBeenLastCalledWith('idle');
  expect(fetchFake).not.toHaveBeenCalled();
});

test('Stop during SDP exchange aborts signaling and ignores a late answer', async () => {
  let answer!: (response: Response) => void;
  fetchFake.mockResolvedValueOnce(Response.json({ interactionId: 'i', authToken: 'auth_tokens/t' }))
    .mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  const session = await start(true);
  await vi.waitFor(() => expect(fetchFake).toHaveBeenCalledTimes(2), { interval: 1 });
  await session.stop();
  expect(fetchFake.mock.calls[1][1].signal?.aborted).toBe(true);
  expect(mic.tracks[0].stop).toHaveBeenCalledOnce();
  expect(peers[0].close).toHaveBeenCalledOnce();
  answer(Response.json({ answer_sdp: 'late' }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(peers[0].setRemoteDescription).not.toHaveBeenCalled();
  expect(events.onError).not.toHaveBeenCalled();
});

test('an expired token on reconnect releases the mic without minting another session', async () => {
  await start(true);
  const peer = await connected();
  fetchFake.mockResolvedValueOnce(new Response('private upstream details', { status: 403 }));
  peer.dc.emit('interaction.requires_reconnection');
  await vi.waitFor(() => expect(events.onError).toHaveBeenCalledOnce(), { interval: 1 });
  expect(events.onError.mock.calls[0][0]).toMatch(/start again/i);
  expect(events.onError.mock.calls[0][0]).not.toContain('private');
  expect(events.onState).toHaveBeenLastCalledWith('idle');
  expect(mic.tracks[0].stop).toHaveBeenCalledOnce();
  expect(peers[1].close).toHaveBeenCalledOnce();
  expect(fetchFake).toHaveBeenCalledTimes(3);
});

test('server completion tears down without sending a cancellation', async () => {
  const session = await start(true);
  const peer = await connected();
  const [remoteTrack] = session.remote.getTracks();
  peer.dc.emit('interaction.completed');
  await session.stop();
  expect(peer.dc.sent).toEqual([]);
  expect(remoteTrack.stop).toHaveBeenCalledOnce();
  expect(mic.tracks[0].stop).toHaveBeenCalledOnce();
  expect(events.onState).toHaveBeenLastCalledWith('idle');
  expect(events.onError).not.toHaveBeenCalled();
});

test('typing while the model speaks does not change the state', async () => {
  const session = await start();
  const { dc } = await connected();
  dc.emit('output.audio.start');
  events.onState.mockClear();
  session.sendText('And then?');
  expect(events.onState).not.toHaveBeenCalled();
  expect(dc.sent).toHaveLength(1);
  await session.stop();
});

test('asks for the chosen voice, and follows it with its own lip model', async () => {
  const model = vi.fn(async () => 'the model of Kore' as never);
  await startVoice(ctx as unknown as AudioContext, events, { mic: false, voice: { ...VOICES.gemini[0], model } });
  await connected();
  expect(fetchFake.mock.calls[0][0]).toBe('/api/live-session?voice=Kore');
  expect(await vi.mocked(createAudioLipsync).mock.calls[0][1]).toBe('the model of Kore');
  await start(); // without a choice
  await connected(1);
  expect(fetchFake.mock.calls.map(c => c[0])).toContain('/api/live-session?voice=Algieba');
});
