declare module '@met4citizen/headaudio/dist/headaudio.min.mjs' {
  export class HeadAudio extends AudioWorkletNode {
    constructor(ctx: BaseAudioContext, options?: Record<string, unknown>);
    loadModel(url: string, reset?: boolean): Promise<void>;
    update(dtMs: number): void;
    visemeActive: number;
    onvalue: ((key: string, value: number) => void) | null;
  }
}
