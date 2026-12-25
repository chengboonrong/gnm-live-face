// From photos to the head of the person in them, on a thread of its own, so that the page goes on moving and talking.
// The page ends it after the answer: that gives back the memory of the model. Photos do not leave the browser.

import { loadAndCompile, loadLiteRt, Tensor } from '@litertjs/core';
import plain from '../../node_modules/@litertjs/core/wasm/litert_wasm_internal.js?url';
import plainWasm from '../../node_modules/@litertjs/core/wasm/litert_wasm_internal.wasm?url';
import compat from '../../node_modules/@litertjs/core/wasm/litert_wasm_compat_internal.js?url';
import compatWasm from '../../node_modules/@litertjs/core/wasm/litert_wasm_compat_internal.wasm?url';
import { fit, readFitData, type View } from './fit';
import { around, bounds, SIZE, trace, type Look } from './landmarks';
import shift from './shift.json';

/** A photo that has been looked at: what was found in it, and the face as a small picture, as a data: address. */
export interface Shot extends View { picture: string }
export interface Question {
  /** New ones as files, and what is known of the others. */
  photos: (Blob | Shot)[];
  /** Of the catalog in faces.json. */
  vertices: number; scale: number;
}
export type Answer =
  | { doing: 'load' | 'look'; share: number }
  /** `person` as in Character; missing if there is a face in none of them. */
  | { shots: (Shot | 'no picture' | 'no face')[]; person?: number[] }
  | { failed: 'load' | 'look' };

// Google's landmark model, small, from where Google publishes it: this very file. LiteRT.js 2.6.0 would be ten times
// faster on WebGPU, but computes this one wrongly there, without an error (BATCH_MATMUL forgets adjX).
const MODEL = 'https://huggingface.co/google/glr-v4/resolve/e7139c988ea7c1c6f0fc481fc0a5d7198f0f217a/v4_0/tflite/glr_head_small/model.tflite';
const BYTES = 33_359_088, SHA256 = '3bc19356b095dd4973e9781c771eb0838787f7dc5c3e1544b56c7670d01cb174';

declare const FileReaderSync: new () => { readAsDataURL(blob: Blob): string }; // only workers have it
const tell = (answer: Answer) => postMessage(answer);
async function get(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url}`);
  return response;
}

/** From the browser's own store after the first time. A page without https has none, nor may every private window. */
async function model() {
  const store = await self.caches?.open('photo-model').catch(() => undefined), kept = await store?.match(MODEL);
  if (kept) return new Uint8Array(await kept.arrayBuffer());
  const bytes = new Uint8Array(BYTES), reader = (await get(MODEL)).body!.getReader();
  let at = 0;
  for (let part; (part = await reader.read()).value; at += part.value.length) {
    bytes.set(part.value, at);
    tell({ doing: 'load', share: at / BYTES });
  }
  const hash = crypto.subtle && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
  if (at !== BYTES || (hash && hash !== SHA256)) throw new Error('This is not the landmark model');
  await store?.put(MODEL, new Response(bytes)).catch(() => {}); // full: then it is loaded again next time
  return bytes;
}

async function looker(): Promise<Look> {
  const files: Record<string, string> = {
    'litert_wasm_internal.js': plain, 'litert_wasm_internal.wasm': plainWasm,
    'litert_wasm_compat_internal.js': compat, 'litert_wasm_compat_internal.wasm': compatWasm,
  };
  // LiteRT.js starts its own script as in a worker that is not a module, which this one is.
  Object.assign(self, {
    importScripts(name: string) {
      const request = new XMLHttpRequest();
      request.open('GET', files[name], false);
      request.send();
      (0, eval)(request.responseText);
    },
    Module: { locateFile: (name: string) => files[name], printErr: (text: string) => { if (!/^(INFO|WARNING):/.test(text)) console.warn(text); } },
  });
  const [bytes] = await Promise.all([model(), loadLiteRt('')]), compiled = await loadAndCompile(bytes, { accelerator: 'wasm' });
  return async crop => {
    const image = new Tensor(crop, [1, SIZE, SIZE, 3]), out = await compiled.run({ image }).finally(() => image.delete());
    const [points, variances] = await Promise.all([out.landmarks_pixel.data(), out.landmarks_variances.data()]);
    for (const tensor of Object.values(out)) tensor.delete();
    return { points: points as Float32Array, variances: variances as Float32Array };
  };
}

/** Phones do not give a canvas more pixels than this. */
const MOST = 4096 * 4096;

async function look(file: Blob, model: Look): Promise<Shot | 'no picture' | 'no face'> {
  const photo = await createImageBitmap(file).catch(() => undefined); // turned as its camera noted
  if (!photo) return 'no picture';
  const smaller = Math.min(1, Math.sqrt(MOST / (photo.width * photo.height)));
  const canvas = new OffscreenCanvas(Math.round(photo.width * smaller), Math.round(photo.height * smaller)), { width, height } = canvas;
  const pen = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(photo, 0, 0, width, height);
  photo.close();
  const pixels = pen.getImageData(0, 0, width, height), found = await trace(pixels, model);
  if (!found) return 'no face';
  const face = around(bounds(found.points, found.sigma, pixels)!, 0.1), size = Math.min(face.size, width, height), small = new OffscreenCanvas(152, 152);
  const inside = (at: number, long: number) => Math.max(0, Math.min(long - size, at + (face.size - size) / 2));
  small.getContext('2d')!.drawImage(canvas, inside(face.left, width), inside(face.top, height), size, size, 0, 0, 152, 152);
  return { ...found, width, height, picture: new FileReaderSync().readAsDataURL(await small.convertToBlob({ type: 'image/jpeg' })) };
}

let ready: Promise<Look> | undefined;
self.onmessage = async ({ data: { photos, vertices, scale } }: MessageEvent<Question>) => {
  let failed: 'load' | 'look' = 'load';
  try {
    const head = Promise.all(['gnm_head.glb', 'person.bin'].map(async name => (await get(import.meta.env.BASE_URL + name)).arrayBuffer()));
    const model = photos.some(p => p instanceof Blob) && await (ready ??= looker()), shots: (Shot | 'no picture' | 'no face')[] = [], [glb, people] = await head;
    failed = 'look';
    for (const photo of photos) {
      tell({ doing: 'look', share: shots.length / photos.length });
      shots.push(photo instanceof Blob ? await look(photo, model as Look) : photo);
    }
    const views = shots.filter(s => typeof s === 'object');
    tell({ shots, person: views.length ? fit(readFitData(glb, { vertices, scale }, people, shift), views).person : undefined });
  } catch (error) {
    console.warn(error);
    tell({ failed });
  }
};
