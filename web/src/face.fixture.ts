// The real head for tests. Only the way its file is fetched is replaced; the loader is three's own.
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { vi } from 'vitest';
import { loadFace } from './face';

export async function readFace() {
  const { readFileSync } = await vi.importActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
  using _ = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(function (this: GLTFLoader, url) {
    return this.parseAsync(new Uint8Array(readFileSync(url)).buffer, '');
  });
  return await loadFace('public/gnm_head.glb');
}
