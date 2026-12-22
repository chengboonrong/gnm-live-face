export class LipsyncEn {
  preProcessText(s: string): string;
  wordsToVisemes(w: string): { words: string; visemes: string[]; times: number[]; durations: number[] };
}
