// 邊錄邊辨識的切段器：16 kHz PCM 一點一點推進來，滿一段就交出去辨識。
//
// 段落越短，字幕越即時，但硬切在固定秒數上很容易把一個詞切成兩半（兩邊都辨識錯）。
// 所以到了目標長度時，在這段的後 40% 裡找最安靜的 0.2 秒，從那裡切；剩下的留給下一段。

import { TARGET_SAMPLE_RATE } from "./audio-prep";

export const LIVE_CHUNK_OPTIONS = [15, 20, 30, 60] as const;
export const DEFAULT_LIVE_CHUNK_SECONDS = 20;
export const LIVE_CHUNK_KEY = "meeting-notes:live-chunk";

export function parseLiveChunkSeconds(raw: string): number {
  const n = Number(raw);
  return (LIVE_CHUNK_OPTIONS as readonly number[]).includes(n) ? n : DEFAULT_LIVE_CHUNK_SECONDS;
}

const WINDOW = Math.round(TARGET_SAMPLE_RATE * 0.2);

export class LiveChunker {
  private parts: Float32Array[] = [];
  private length = 0;
  private emitted = 0;
  private index = 0;

  constructor(
    private chunkSeconds: number,
    private onChunk: (pcm: Float32Array, startSeconds: number, index: number) => void,
  ) {}

  /** 已推進來的總秒數（含還沒交出去的）。 */
  get totalSeconds(): number {
    return (this.emitted + this.length) / TARGET_SAMPLE_RATE;
  }

  push(pcm: Float32Array) {
    if (pcm.length === 0) return;
    this.parts.push(pcm);
    this.length += pcm.length;
    const target = this.chunkSeconds * TARGET_SAMPLE_RATE;
    while (this.length >= target) {
      const all = this.take();
      const cut = quietestCut(all, Math.floor(target * 0.6), target);
      this.emit(all.subarray(0, cut));
      this.parts = [all.slice(cut)];
      this.length = all.length - cut;
    }
  }

  /** 停止時把剩下不滿一段的尾巴交出去。 */
  flush() {
    if (this.length === 0) return;
    this.emit(this.take());
    this.parts = [];
    this.length = 0;
  }

  private take(): Float32Array {
    if (this.parts.length === 1) return this.parts[0];
    const all = new Float32Array(this.length);
    let off = 0;
    for (const p of this.parts) {
      all.set(p, off);
      off += p.length;
    }
    return all;
  }

  private emit(pcm: Float32Array) {
    const start = this.emitted / TARGET_SAMPLE_RATE;
    this.emitted += pcm.length;
    this.onChunk(pcm.slice(), start, this.index++);
  }
}

/** 在 [from, to) 之間找能量最小的 0.2 秒窗口，回傳窗口中間的位置。 */
export function quietestCut(pcm: Float32Array, from: number, to: number): number {
  to = Math.min(to, pcm.length);
  if (to - from < WINDOW) return to;
  let energy = 0;
  for (let i = from; i < from + WINDOW; i++) energy += pcm[i] * pcm[i];
  let best = energy;
  let bestStart = from;
  for (let i = from + WINDOW; i < to; i++) {
    energy += pcm[i] * pcm[i] - pcm[i - WINDOW] * pcm[i - WINDOW];
    if (energy < best) {
      best = energy;
      bestStart = i - WINDOW + 1;
    }
  }
  return bestStart + Math.floor(WINDOW / 2);
}
