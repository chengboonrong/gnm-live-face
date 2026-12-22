// Expression mixer: named layers (lips now; mood / idle / blink in M4), each
// smoothed toward its target with its own time constant, summed, clamped, and
// written to the face once per frame. Allocation-free in update().

import type { Face } from './face';

interface Layer { target: Record<string, number>; state: Record<string, number>; tauSec: number }

export class Mixer {
  private layers = new Map<string, Layer>();
  private out: Record<string, number> = {};
  private channels = new Set<string>();

  constructor(private face: Face) {}

  /**
   * Point a layer at a target object. The caller may keep mutating that object
   * every frame (no need to call again), but its key set is fixed here: keys
   * added later are ignored. tauSec: smoothing time constant (~0.03 for lips,
   * slower for mood).
   */
  setLayer(name: string, target: Record<string, number>, tauSec: number): void {
    for (const ch in target) {
      if (!this.face.names.includes(ch)) throw new Error(`Unknown morph in layer ${name}: ${ch}`);
    }
    const state = this.layers.get(name)?.state ?? {};
    for (const ch in target) {
      state[ch] ??= 0;
      this.channels.add(ch);
    }
    this.layers.set(name, { target, state, tauSec });
  }

  update(dtSec: number): void {
    const dt = dtSec > 0 ? dtSec : 0; // also rejects NaN
    for (const ch of this.channels) this.out[ch] = 0;
    for (const layer of this.layers.values()) {
      const a = layer.tauSec > 0 ? 1 - Math.exp(-dt / layer.tauSec) : 1;
      for (const ch in layer.state) {
        const t = layer.target[ch];
        const s = layer.state[ch] + ((Number.isFinite(t) ? t : 0) - layer.state[ch]) * a; // NaN target must not poison state
        layer.state[ch] = s;
        this.out[ch] += s;
      }
    }
    this.face.setWeights(this.out); // Face clamps to 0..1
  }
}
