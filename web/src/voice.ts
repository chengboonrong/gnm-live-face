import { createAudioLipsync, type AudioLipsync } from './lipsync/audio';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking';
export interface VoiceEvents {
  onState?(s: VoiceState): void;
  onMood?(mood: 'neutral' | 'curious' | 'amused' | 'surprised', intensity: number): void;
  onTranscript?(source: 'user' | 'model', text: string, final: boolean): void;
  onInterrupted?(): void;
  onError?(message: string): void;
}

export interface VoiceSession {
  /** GNM weights for the mouth right now, written into `out`. */
  mouth(out: Record<string, number>): void;
  readonly remote: MediaStream;
  update(dtMs: number): void;
  sendText(text: string): void;
  setMuted(muted: boolean): void;
  stop(): Promise<void>;
}

type Frame = Record<string, unknown>;
const isObject = (value: unknown): value is Frame =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function decode(data: unknown): Frame[] {
  if (data instanceof ArrayBuffer) data = new TextDecoder().decode(data);
  if (typeof data !== 'string') return [];
  let frame: unknown;
  try { frame = JSON.parse(data); } catch { return []; }
  if (!isObject(frame)) return [];
  return Array.isArray(frame.events) ? frame.events.filter(isObject) : [frame];
}

function applyMood(args: unknown, events: VoiceEvents) {
  if (!isObject(args)) return false;
  const { mood, intensity } = args;
  if (mood !== 'neutral' && mood !== 'curious' && mood !== 'amused' && mood !== 'surprised') return false;
  if (typeof intensity !== 'number' || !Number.isFinite(intensity)) return false;
  events.onMood?.(mood, Math.max(0, Math.min(1, intensity)));
  return true;
}

// Resolve with the controls immediately. Permission and signaling can still be
// pending; onState reports readiness and onError reports startup failures.
export async function startVoice(ctx: AudioContext, events: VoiceEvents, options: { mic?: boolean } = {}): Promise<VoiceSession> {
  const remote = new MediaStream();
  const abort = new AbortController();
  const { signal } = abort;
  const audio = new Audio();
  audio.muted = true; // Prime Chromium's RTP playback. Only Web Audio reaches the speakers.
  let mic: MediaStream | undefined;
  let muted = false;
  let lips: AudioLipsync | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let delay: DelayNode | undefined;
  let interrupted = false;
  let state: VoiceState = 'idle';
  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let timeout: ReturnType<typeof setTimeout>;
  let credentials: { interactionId: string; authToken: string };
  const pending: string[] = [];
  const transcripts = new Map<string, { source: 'user' | 'model'; text: string }>();

  function setState(next: VoiceState) {
    if (state === next) return;
    state = next;
    events.onState?.(state);
  }

  function silence() {
    // Disconnect the output too: a DelayNode retains already buffered samples.
    if (delay) {
      source?.disconnect(delay);
      delay.disconnect();
      delay = undefined;
    }
    lips?.reset();
  }

  function play() {
    interrupted = false;
    if (!source || !lips || delay) return;
    delay = ctx.createDelay();
    delay.delayTime.value = Math.max(0, lips.latencySec - (ctx.outputLatency || 0));
    source.connect(delay).connect(ctx.destination);
  }

  // A reply cut off by an interruption or reconnection never gets its own stop event.
  function closeTranscripts() {
    for (const { source, text } of transcripts.values()) events.onTranscript?.(source, text, true);
    transcripts.clear();
  }

  function detach(event?: 'interaction.disconnect' | 'interaction.cancel') {
    clearTimeout(timeout);
    const old = channel;
    const oldPeer = peer;
    channel = peer = undefined; // Marks this attempt stale before its close events fire.
    if (event && old?.readyState === 'open') {
      try { old.send(JSON.stringify({ event_type: event })); } catch { /* Already closing. */ }
    }
    old?.close();
    oldPeer?.close();
    silence();
    source?.disconnect();
    source = undefined;
    audio.pause();
    audio.srcObject = null;
    for (const track of remote.getTracks()) {
      remote.removeTrack(track);
      track.stop();
    }
  }

  function finish(cancel = false) {
    if (signal.aborted) return;
    abort.abort();
    mic?.getTracks().forEach(track => track.stop());
    detach(cancel ? 'interaction.cancel' : undefined);
    lips?.close();
    setState('idle');
  }

  function fail(message: string) {
    if (signal.aborted) return;
    finish();
    events.onError?.(message);
  }

  function send(frame: Frame) {
    try {
      channel?.send(JSON.stringify(frame));
    } catch {
      fail('Could not send to Gemini Live. Start again.');
    }
  }

  function sendText(text: string) {
    if (signal.aborted || !text.trim()) return;
    if (state === 'connecting') {
      pending.push(text);
      return;
    }
    send({ event_type: 'input', content: [{ type: 'text', text }] });
    // Typed input queues behind a reply that is still playing; only speech interrupts it.
    if (!signal.aborted && state !== 'speaking') setState('thinking');
  }

  function receive(frame: Frame) {
    const { event_type, status, transcript_id: id } = frame;
    switch (event_type) {
      case 'interaction.connected':
        clearTimeout(timeout);
        setState('listening');
        for (const text of pending.splice(0)) sendText(text);
        break;
      case 'interaction.status_update':
        if (status === 'idle') {
          lips?.finish();
          setState('listening');
        }
        if (status === 'in_progress' || status === 'requires_action') {
          if (state !== 'speaking') setState('thinking');
        }
        if (status === 'failed') fail('Gemini Live failed. Start again.');
        if (status === 'completed' || status === 'cancelled') finish();
        break;
      case 'output.audio.start':
        play();
        setState('speaking');
        break;
      case 'output.transcript.start':
        if (typeof id !== 'string') break;
        if (frame.source !== 'user' && frame.source !== 'model' && frame.source !== undefined) break;
        transcripts.set(id, { source: frame.source ?? 'model', text: '' });
        if (frame.source !== 'user') {
          lips?.say(' '); // A new transcript never continues the last one's word.
          play();
          setState('speaking');
        }
        break;
      case 'output.transcript.delta':
      case 'output.transcript.stop': {
        if (typeof id !== 'string') break;
        const entry = transcripts.get(id);
        if (!entry) break;
        if (event_type === 'output.transcript.stop') {
          transcripts.delete(id);
          events.onTranscript?.(entry.source, entry.text, true);
        } else if (typeof frame.text === 'string') {
          const text = entry.text + frame.text;
          if (frame.transcription_type !== 'interim') {
            entry.text = text;
            if (entry.source === 'model') lips?.say(frame.text);
          }
          events.onTranscript?.(entry.source, text, false);
        }
        break;
      }
      case 'function_call': {
        const { name, call_id } = frame;
        if (name !== 'set_mood' || typeof call_id !== 'string' || !call_id) break;
        const ok = applyMood(frame.arguments, events);
        send({ event_type: 'function_result', call_id, name, is_error: !ok, result: { ok } });
        break;
      }
      case 'output.interrupted':
        interrupted = true;
        silence();
        closeTranscripts();
        setState('listening');
        events.onInterrupted?.();
        break;
      case 'interaction.requires_reconnection':
        detach('interaction.disconnect');
        closeTranscripts();
        interrupted = false;
        setState('connecting');
        void connect();
        break;
      case 'interaction.completed':
      case 'interaction.cancelled':
        finish();
        break;
      case 'error':
        fail('Gemini Live reported an error. Start again.');
    }
  }

  async function connect() {
    if (signal.aborted) return;
    try {
      const pc = new RTCPeerConnection();
      peer = pc;
      const dropped = () => {
        if (peer === pc) fail('Voice connection lost. Start again.');
      };
      timeout = setTimeout(dropped, 30_000);
      const attach = (dc: RTCDataChannel) => {
        dc.binaryType = 'arraybuffer';
        dc.onclose = dc.onerror = dropped;
        dc.onmessage = ({ data }) => {
          for (const frame of decode(data)) {
            if (peer !== pc) return;
            receive(frame);
          }
        };
      };
      // Undocumented but observed (and handled by Google's SDK): the server opens a
      // second "events" channel and sends every event on it. Ours is for sending.
      channel = pc.createDataChannel('events');
      attach(channel);
      pc.ondatachannel = ({ channel: dc }) => attach(dc);
      pc.onconnectionstatechange = () => { // "disconnected" can recover by itself.
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') dropped();
      };
      pc.ontrack = ({ track }) => {
        if (peer !== pc || track.kind !== 'audio' || source || !lips) return;
        track.onended = dropped;
        remote.addTrack(track);
        try {
          audio.srcObject = remote;
          void audio.play().catch(dropped);
          source = ctx.createMediaStreamSource(remote);
          source.connect(lips.node);
          if (!interrupted) play();
        } catch {
          fail('Could not play the remote audio.');
        }
      };
      if (mic) pc.addTrack(mic.getAudioTracks()[0], mic);
      else pc.addTransceiver('audio', { direction: 'recvonly' });

      const offer = await pc.createOffer();
      if (peer !== pc) return;
      await pc.setLocalDescription(offer);
      if (peer !== pc) return;
      const { interactionId, authToken } = credentials;
      const url = new URL('https://generativelanguage.googleapis.com/v1beta/interactions/' +
        encodeURIComponent(interactionId) + ':webrtc');
      url.searchParams.set('auth_token', authToken);
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offer_sdp: pc.localDescription!.sdp }),
        signal,
      });
      if (!response.ok) throw new Error();
      const { answer_sdp } = await response.json();
      if (peer === pc) await pc.setRemoteDescription({ type: 'answer', sdp: answer_sdp });
    } catch {
      fail('Could not connect to Gemini Live. Start again for a fresh token.');
    }
  }

  async function start() {
    setState('connecting');
    try {
      await ctx.resume();
      if (signal.aborted) return;
      const driver = await createAudioLipsync(ctx);
      if (signal.aborted) return driver.close();
      lips = driver;
    } catch {
      return fail('Could not start audio playback or lip sync.');
    }
    if (options.mic !== false) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        // getUserMedia cannot be aborted, even when the prompt outlives Stop.
        if (signal.aborted) return mic.getTracks().forEach(track => track.stop());
        for (const track of mic.getAudioTracks()) {
          track.enabled = !muted;
          track.onended = () => fail('Microphone disconnected. Start again.');
        }
      } catch {
        return fail('Microphone unavailable. Allow access or start with the microphone off.');
      }
    }
    try {
      const response = await fetch('/api/live-session', {
        method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      });
      if (response.status === 503) return fail('Gemini API key is missing on the server.');
      if (!response.ok) throw new Error();
      credentials = await response.json();
      if (!credentials.interactionId || !credentials.authToken) throw new Error();
    } catch {
      return fail('Could not create a Gemini Live session.');
    }
    await connect();
  }

  void start();
  return {
    remote, sendText,
    mouth(out) {
      if (source && lips && !interrupted) lips.mouth(out);
      else for (const ch in out) out[ch] = 0;
    },
    async stop() { finish(true); },
    setMuted(value) {
      muted = value;
      for (const track of mic?.getAudioTracks() ?? []) track.enabled = !muted;
    },
    update(dtMs) {
      if (!source || !lips) return;
      lips.update(dtMs); // Also while interrupted: it drains HeadAudio's hold and ramp.
    },
  };
}
