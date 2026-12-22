import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createAudioLipsync } from './lipsync/audio';
import { playSample } from './sample';
import { VOICES } from './voices';

vi.mock('./lipsync/audio', () => ({ createAudioLipsync: vi.fn() }));

const kore = { ...VOICES.gemini[0], model: vi.fn(async () => 'the model of Kore' as never) };
const order: string[] = [];
const note = (what: string) => vi.fn((..._: unknown[]) => { order.push(what); });
const lips = { node: {}, lagSec: 0.4, say: note('say'), finish: note('finish'), play: note('play'), update: vi.fn(), close: vi.fn() };
let source: { onended?: () => void; connect: unknown; start: unknown; stop: ReturnType<typeof vi.fn> };
const ctx = { resume: note('resume'), decodeAudioData: vi.fn(async () => 'sound') } as unknown as AudioContext;
const ended = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  order.length = 0;
  vi.mocked(createAudioLipsync).mockResolvedValue(lips as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('mp3')));
  vi.stubGlobal('AudioBufferSourceNode', class { constructor() { source = this as never; } connect = vi.fn(); start = note('start'); stop = vi.fn(); });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test('says the words with the lips of that voice, and is over once the loudspeaker is', async () => {
  const sample = (await playSample(ctx, kore, ended))!;
  expect(fetch).toHaveBeenCalledWith('/voices/gemini-Kore.mp3');
  expect(await vi.mocked(createAudioLipsync).mock.calls[0][1]).toBe('the model of Kore');
  expect(lips.say).toHaveBeenCalledWith(kore.sample!.text);
  expect(order).toEqual(['resume', 'say', 'finish', 'play', 'start']); // the words are known before their sound
  source.onended!();
  vi.advanceTimersByTime(390);
  expect(ended).not.toHaveBeenCalled();
  vi.advanceTimersByTime(20);
  sample.stop(); // too late to matter
  expect(ended).toHaveBeenCalledOnce();
  expect(lips.close).toHaveBeenCalledOnce();
});

test('ends once when it is stopped, although the source ends then too', async () => {
  const sample = (await playSample(ctx, kore, ended))!;
  sample.stop();
  source.onended!();
  vi.runAllTimers();
  expect(source.stop).toHaveBeenCalled();
  expect(ended).toHaveBeenCalledOnce();
});

test.each(['missing', 'broken', 'unplayable', 'without lips'])('ends quietly when the sound is %s', async what => {
  if (what === 'missing') vi.mocked(fetch).mockResolvedValue(new Response('', { status: 404 }));
  if (what === 'broken') vi.mocked(fetch).mockRejectedValue(new Error());
  if (what === 'unplayable') vi.mocked(ctx.decodeAudioData).mockRejectedValueOnce(new Error());
  if (what === 'without lips') vi.mocked(createAudioLipsync).mockRejectedValue(new Error());
  expect(await playSample(ctx, kore, ended)).toBeUndefined();
  expect(ended).toHaveBeenCalledOnce();
  expect(lips.close).toHaveBeenCalledTimes(what === 'without lips' ? 0 : 1);
});
