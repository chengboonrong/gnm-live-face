// OpenAI GPT-Live over WebRTC, behind the same session interface as Gemini Live. It is full
// duplex: it hears while it speaks and sends no turn events, so when a reply starts and ends
// is read from its words, which arrive 0.3-1.1 s before their sound, and from the sound itself.

import { CLAY } from './character';
import { createAudioLipsync, type AudioLipsync } from './lipsync/audio';
import { moodOf } from './mood';
import { MIC, type VoiceEvents, type VoiceOptions, type VoiceSession, type VoiceState } from './voice';
import { VOICES } from './voices';

const WORD_LEAD = 1400; // ms; past this, a word that was announced has been heard or never will be
const QUIET = 600;      // ms of silence that end a reply
const LINE_GAP = 2000;  // ms without a new word that end a caption
const PAUSE = 600;      // ms after the user's last word before the face starts thinking
const GIVE_UP = 4000;   // ms; no answer is coming to that

export async function startGptVoice(ctx: AudioContext, events: VoiceEvents, options: VoiceOptions = {}): Promise<VoiceSession> {
  const { voice = VOICES.gpt.find(v => v.id === CLAY.voice.gpt)! } = options;
  const remote = new MediaStream();
  const abort = new AbortController();
  const { signal } = abort;
  const audio = new Audio();
  audio.muted = true; // Prime Chromium's RTP playback. Only Web Audio reaches the speakers.
  let mic: MediaStream | undefined;
  let muted = false;
  let lips: AudioLipsync | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let state: VoiceState = 'idle';
  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let sessionId: string | undefined;
  let timeout: ReturnType<typeof setTimeout>;
  let quiet = 0;
  let note: string | undefined; // the "[sigh]" the voice is in the middle of
  const lines = { user: { text: '', at: 0 }, model: { text: '', at: 0 } }; // at: when its last word came
  const age = (who: 'user' | 'model') => performance.now() - lines[who].at;

  function setState(next: VoiceState) {
    if (state === next) return;
    state = next;
    events.onState?.(state);
  }

  function endLine(who: 'user' | 'model') {
    const text = tidy(lines[who].text);
    if (text) events.onTranscript?.(who, text, true);
    lines[who].text = '';
  }

  function finish() {
    if (signal.aborted) return;
    abort.abort();
    clearTimeout(timeout);
    mic?.getTracks().forEach(track => track.stop());
    source?.disconnect();
    audio.pause();
    audio.srcObject = null;
    lips?.close();
    endLine('user');
    endLine('model');
    // Billing stops when the server has closed the session, so let the request get out first.
    const [pc, dc] = [peer, channel];
    const hangUp = () => { dc?.close(); pc?.close(); };
    if (dc?.readyState === 'open') {
      try { dc.send(JSON.stringify({ type: 'session.close' })); } catch { /* Already closing. */ }
      const wait = setTimeout(hangUp, 2000);
      dc.onmessage = ({ data }) => {
        if (parse(data)?.type !== 'session.closed') return;
        clearTimeout(wait);
        hangUp();
      };
    } else {
      hangUp();
      if (sessionId) endSession(sessionId);
    }
    setState('idle');
  }

  function fail(message: string) {
    if (signal.aborted) return;
    finish();
    events.onError?.(message);
  }

  /** Takes out notes such as "[sigh]", which can be split across pieces; they belong on the face. */
  function spoken(delta: string) {
    let out = '';
    for (const c of delta) {
      if (c === '[') note = '';
      else if (note === undefined) out += c;
      else if (c !== ']') note += c;
      else {
        const feeling = moodOf(note);
        if (feeling) events.onMood?.(feeling.mood, 1);
        note = undefined;
      }
    }
    return out;
  }

  function hear(who: 'user' | 'model', delta: string) {
    const line = lines[who];
    if (who === 'model') {
      if (age(who) > 1000) note = undefined;
      delta = spoken(delta);
    }
    if (age(who) > 1000 && !delta.startsWith(' ')) delta = ' ' + delta; // cut off, then went on
    if (!delta) return;
    if (who === 'model') {
      const ranOn = state === 'speaking' && age(who) > LINE_GAP; // update() sleeps in a hidden tab
      if (ranOn) lips?.finish();
      if (ranOn || state !== 'speaking') {
        endLine('model');
        setState('speaking');
      }
      quiet = 0;
      lips?.say(delta);
    } else if (state === 'thinking') setState('listening'); // the user went on
    line.text += delta;
    line.at = performance.now();
    events.onTranscript?.(who, tidy(line.text), false);
  }

  function receive(data: unknown) {
    const event = parse(data);
    if (!event || signal.aborted) return;
    const { type, delta } = event;
    if (type === 'session.started') {
      clearTimeout(timeout);
      setState('listening');
    } else if (type === 'session.closed') {
      fail('GPT-Live ended the session. Start again.');
    } else if (type === 'session.delegation.created') {
      // There is no backend. Say so, or the voice waits for a result that never comes.
      channel?.send(JSON.stringify({
        type: 'session.thinking.append', delegation_id: event.delegation?.id ?? null,
        content: 'No helper is available. Answer from what you already know.',
      }));
    } else if (type === 'error' && state === 'connecting') {
      fail('GPT-Live reported an error. Start again.');
    } else if (typeof delta === 'string' && delta) {
      if (type === 'session.output_transcript.delta') hear('model', delta);
      if (type === 'session.input_transcript.delta') hear('user', delta);
    }
  }

  async function connect() {
    const pc = peer = new RTCPeerConnection();
    const dropped = () => fail('Voice connection lost. Start again.');
    timeout = setTimeout(dropped, 30_000);
    pc.addTrack(mic!.getAudioTracks()[0], mic!);
    pc.ontrack = ({ track }) => {
      if (track.kind !== 'audio' || source || signal.aborted) return;
      remote.addTrack(track);
      audio.srcObject = remote;
      void audio.play().catch(dropped);
      source = ctx.createMediaStreamSource(remote);
      source.connect(lips!.node);
      lips!.play();
    };
    pc.onconnectionstatechange = () => { // "disconnected" can recover by itself.
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropped();
    };
    channel = pc.createDataChannel('oai-events');
    channel.onmessage = ({ data }) => receive(data);
    channel.onclose = dropped;
    await pc.setLocalDescription(await pc.createOffer());
    // The offer is sent once, so it has to list every network path already.
    await new Promise<void>(resolve => {
      const check = () => { if (pc.iceGatheringState === 'complete') resolve(); };
      pc.onicegatheringstatechange = check;
      setTimeout(resolve, 3000);
      check();
    });
    if (signal.aborted) return;
    // Not aborted by Stop: the session may exist already, and only its id can end it.
    const response = await fetch(`/api/gpt-live-session?voice=${voice.id}`, {
      method: 'POST', body: pc.localDescription!.sdp, signal: AbortSignal.timeout(25_000),
    });
    if (response.status === 503) return fail('OpenAI API key is missing on the server.');
    if (!response.ok) throw new Error();
    const { id, sdp } = await response.json();
    if (signal.aborted) return endSession(id);
    sessionId = id;
    await pc.setRemoteDescription({ type: 'answer', sdp });
  }

  async function start() {
    setState('connecting');
    try {
      await ctx.resume();
      const driver = await createAudioLipsync(ctx, voice.model());
      if (signal.aborted) return driver.close();
      lips = driver;
    } catch {
      return fail('Could not start audio playback or lip sync.');
    }
    try {
      mic = await navigator.mediaDevices.getUserMedia(MIC);
      // getUserMedia cannot be aborted, even when the prompt outlives Stop.
      if (signal.aborted) return mic.getTracks().forEach(track => track.stop());
      for (const track of mic.getAudioTracks()) {
        track.enabled = !muted;
        track.onended = () => fail('Microphone disconnected. Start again.');
      }
    } catch {
      return fail('Microphone unavailable. GPT-Live needs it; allow access and start again.');
    }
    try {
      await connect();
    } catch {
      fail('Could not create a GPT-Live session.');
    }
  }

  void start();
  return {
    remote,
    sendText() { /* GPT-Live only takes speech from the user. */ },
    get lips() { return signal.aborted ? undefined : lips; },
    async stop() { finish(); },
    setMuted(value) {
      muted = value;
      for (const track of mic?.getAudioTracks() ?? []) track.enabled = !muted;
    },
    update(dtMs) {
      if (!source || !lips || signal.aborted) return;
      lips.update(dtMs);
      if (age('user') > LINE_GAP) endLine('user');
      if (state !== 'speaking') {
        const answering = lines.user.at > lines.model.at && age('user') > PAUSE && age('user') < GIVE_UP;
        if (state !== 'connecting') setState(answering ? 'thinking' : 'listening');
        return;
      }
      quiet = lips.level > 0 ? 0 : quiet + Math.min(dtMs, 100); // one long frame proves nothing
      if (quiet > QUIET && age('model') > WORD_LEAD + lips.lagSec * 1000) {
        lips.finish();
        endLine('model');
        note = undefined;
        setState('listening');
      }
    },
  };
}

function endSession(id: string) {
  void fetch('/api/gpt-live-hangup', { method: 'POST', body: id, keepalive: true }).catch(() => {});
}

/** The user's words come with loose punctuation: "Hello .What". */
const tidy = (text: string) => text.replace(/\s+([.,!?])/g, '$1').replace(/([.,!?])(?=\p{L})/gu, '$1 ').replace(/\s+/g, ' ').trim();

function parse(data: unknown): Record<string, any> | undefined {
  try {
    const event = JSON.parse(String(data));
    return typeof event === 'object' && event !== null ? event : undefined;
  } catch {
    return undefined;
  }
}
