// Hands the main thread every consecutive 5 ms of sound (HOP in follow.ts), and when each block ended.
registerProcessor('blocks', class extends AudioWorkletProcessor {
  block = new Float32Array(Math.round(sampleRate / 200));
  filled = 0;
  process([[input]]) {
    for (let i = 0; i < 128; i++) {
      this.block[this.filled++] = input ? input[i] : 0; // no input: nothing is playing
      if (this.filled < this.block.length) continue;
      this.port.postMessage({ block: this.block.slice(), end: currentTime + (i + 1) / sampleRate });
      this.filled = 0;
    }
    return true;
  }
});
