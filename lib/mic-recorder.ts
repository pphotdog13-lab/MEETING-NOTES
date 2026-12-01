// 用手機／平板／電腦的麥克風直接錄音。
// 錄音同時做兩件事：
// 1. 把聲音轉成 16 kHz 單聲道，每滿一段（預設 60 秒）就交給呼叫端去辨識（邊錄邊出逐字稿）。
// 2. 用瀏覽器內建的 MediaRecorder 另存一份壓縮過的整場錄音（Chrome 是 webm/opus、Safari 是 mp4/aac，
//    1 小時約 15～30 MB），錄完可以下載，也用來整檔送去做說話者標註。

import { TARGET_SAMPLE_RATE } from "./audio-prep";

export const LIVE_CHUNK_SECONDS = 60;

export interface MicRecorderCallbacks {
  /** 每滿一段（或停止時剩下的尾段）呼叫一次。 */
  onChunk: (pcm: Float32Array, startSeconds: number, index: number) => void;
  /** 音量（0～1），給畫面上的音量條用。 */
  onLevel?: (level: number) => void;
  /** 錄音意外中斷（例如麥克風被拔掉、權限被收回）。 */
  onInterrupted?: (reason: string) => void;
}

const WORKLET_SOURCE = `
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(4096); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(4096); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("capture-processor", CaptureProcessor);
`;

export class MicRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private paused = false;

  // 重採樣狀態（麥克風取樣率 → 16 kHz）
  private ratio = 1;
  private resamplePos = 0;
  private lastSample = 0;

  private pending: Float32Array[] = [];
  private pendingLength = 0;
  private chunkIndex = 0;
  private emittedSamples = 0;
  private mediaRecorder: MediaRecorder | null = null;
  private mediaChunks: Blob[] = [];
  private recording: Blob | null = null;

  constructor(
    private callbacks: MicRecorderCallbacks,
    private chunkSeconds = LIVE_CHUNK_SECONDS,
  ) {}

  static isSupported(): boolean {
    return (
      typeof navigator !== "undefined" &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof AudioWorkletNode !== "undefined"
    );
  }

  /** 已錄的秒數（不含暫停的時間）。 */
  get elapsedSeconds(): number {
    return (this.emittedSamples + this.pendingLength) / TARGET_SAMPLE_RATE;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false, // 會議錄音不需要消回音，開了反而會吃掉遠處的人聲
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.stream.getAudioTracks()[0]?.addEventListener("ended", () => {
      this.callbacks.onInterrupted?.("麥克風中斷了");
    });

    // 優先請瀏覽器直接用 16 kHz；不支援（例如 Firefox）就用預設取樣率，自己重採樣。
    let source: MediaStreamAudioSourceNode;
    try {
      this.ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
      source = this.ctx.createMediaStreamSource(this.stream);
    } catch {
      await this.ctx?.close().catch(() => {});
      this.ctx = new AudioContext();
      source = this.ctx.createMediaStreamSource(this.stream);
    }
    this.ratio = this.ctx.sampleRate / TARGET_SAMPLE_RATE;

    if (typeof MediaRecorder !== "undefined") {
      try {
        const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((t) =>
          MediaRecorder.isTypeSupported(t),
        );
        this.mediaRecorder = new MediaRecorder(this.stream, {
          ...(mimeType ? { mimeType } : {}),
          audioBitsPerSecond: 32000,
        });
        this.mediaRecorder.ondataavailable = (e) => e.data.size > 0 && this.mediaChunks.push(e.data);
        this.mediaRecorder.start(10_000); // 每 10 秒交一次資料，避免最後一次吐出全部
      } catch {
        this.mediaRecorder = null; // 壓縮錄音失敗不影響逐字稿
      }
    }

    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "application/javascript" }));
    try {
      await this.ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    this.node = new AudioWorkletNode(this.ctx, "capture-processor");
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.handleInput(e.data);
    source.connect(this.node);
    // Safari 要接到 destination 才會開始跑；用音量 0 的 gain 接，避免喇叭放出聲音。
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);
    if (this.ctx.state === "suspended") await this.ctx.resume();

    await this.acquireWakeLock();
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  pause() {
    this.paused = true;
    if (this.mediaRecorder?.state === "recording") this.mediaRecorder.pause();
  }

  resume() {
    this.paused = false;
    if (this.mediaRecorder?.state === "paused") this.mediaRecorder.resume();
    if (this.ctx?.state === "suspended") void this.ctx.resume();
  }

  /** 停止錄音，把最後不滿一段的尾巴也送出去。回傳總秒數。 */
  async stop(): Promise<number> {
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.recording = await this.finishMediaRecorder();
    this.node?.port.close();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    await this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    if (this.pendingLength > 0) this.emitChunk();
    return this.emittedSamples / TARGET_SAMPLE_RATE;
  }

  /** 整場錄音（壓縮過的 webm 或 mp4）。瀏覽器不支援 MediaRecorder 時是 null。 */
  getRecording(): Blob | null {
    return this.recording;
  }

  // ---- 內部 ----

  private handleInput(block: Float32Array) {
    let peak = 0;
    for (let i = 0; i < block.length; i++) peak = Math.max(peak, Math.abs(block[i]));
    this.callbacks.onLevel?.(this.paused ? 0 : Math.min(1, peak));
    if (this.paused) return;

    const resampled = this.ratio === 1 ? block : this.resample(block);
    this.pending.push(resampled);
    this.pendingLength += resampled.length;
    if (this.pendingLength >= this.chunkSeconds * TARGET_SAMPLE_RATE) this.emitChunk();
  }

  /** 線性內插降取樣（語音辨識用夠了）。 */
  private resample(input: Float32Array): Float32Array {
    const out: number[] = [];
    let pos = this.resamplePos;
    while (pos < input.length) {
      const i = Math.floor(pos);
      const frac = pos - i;
      const a = i === 0 ? this.lastSample : input[i - 1];
      const b = input[i];
      out.push(a + (b - a) * frac);
      pos += this.ratio;
    }
    this.resamplePos = pos - input.length;
    this.lastSample = input[input.length - 1];
    return Float32Array.from(out);
  }

  private emitChunk() {
    const pcm = new Float32Array(this.pendingLength);
    let off = 0;
    for (const p of this.pending) {
      pcm.set(p, off);
      off += p.length;
    }
    this.pending = [];
    this.pendingLength = 0;

    const start = this.emittedSamples / TARGET_SAMPLE_RATE;
    this.emittedSamples += pcm.length;
    this.callbacks.onChunk(pcm, start, this.chunkIndex++);
  }

  private finishMediaRecorder(): Promise<Blob | null> {
    const mr = this.mediaRecorder;
    if (!mr || mr.state === "inactive") {
      return Promise.resolve(this.mediaChunks.length ? new Blob(this.mediaChunks, { type: mr?.mimeType }) : null);
    }
    return new Promise((resolve) => {
      mr.onstop = () => {
        const type = (mr.mimeType || this.mediaChunks[0]?.type || "audio/webm").split(";")[0];
        resolve(this.mediaChunks.length ? new Blob(this.mediaChunks, { type }) : null);
      };
      mr.stop();
    });
  }

  private async acquireWakeLock() {
    try {
      this.wakeLock = (await navigator.wakeLock?.request("screen")) ?? null;
    } catch {
      this.wakeLock = null; // 不支援或被拒絕就算了，畫面上會提醒不要鎖定螢幕
    }
  }

  private onVisibilityChange = () => {
    // 切回頁面時，螢幕常亮鎖會被系統收回，要重新申請；音訊環境也可能被暫停。
    if (document.visibilityState === "visible") {
      void this.acquireWakeLock();
      if (this.ctx?.state === "suspended") void this.ctx.resume();
    }
  };
}
