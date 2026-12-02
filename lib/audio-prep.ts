// 瀏覽器端：把使用者選的錄音檔切成小段，每段轉成 16 kHz 單聲道 WAV，
// 再逐段送到 /api/transcribe。切段可以避免長會議一次塞爆記憶體或請求大小上限。

import { isDeviceRawOpus, packetsDurationSeconds, packetsToOggOpus, splitDevicePackets } from "./device-opus";

export const TARGET_SAMPLE_RATE = 16000;
export const CHUNK_SECONDS = 120; // 每段 2 分鐘（WAV 約 3.8 MB）

export interface AudioChunk {
  index: number;
  startSeconds: number;
  durationSeconds: number;
  wav: Blob;
}

export interface PreparedAudio {
  kind: "device-opus" | "standard";
  durationSeconds: number;
  chunkCount: number;
  /** 逐段產生，避免一次把整場會議解碼進記憶體。 */
  chunks: () => AsyncGenerator<AudioChunk>;
}

export async function prepareAudio(file: File): Promise<PreparedAudio> {
  const bytes = new Uint8Array(await file.arrayBuffer());

  if (isDeviceRawOpus(bytes)) {
    // 錄音筆格式：直接以封包為單位切段，每段各自包成 Ogg 再解碼。
    const packets = splitDevicePackets(bytes);
    const total = packetsDurationSeconds(packets);
    const packetsPerChunk = Math.round(CHUNK_SECONDS / 0.02);
    const chunkCount = Math.max(1, Math.ceil(packets.length / packetsPerChunk));
    return {
      kind: "device-opus",
      durationSeconds: total,
      chunkCount,
      async *chunks() {
        // 用 WebAssembly 版的 libopus 直接解碼成 16 kHz，不依賴瀏覽器本身支不支援 Opus
        // （iPhone / iPad 的 Safari 也能用）。只在用到時才載入。
        const { OpusDecoder } = await import("opus-decoder").catch((err) => {
          throw staleBuildError(err);
        });
        const decoder = new OpusDecoder({ channels: 1, sampleRate: TARGET_SAMPLE_RATE, preSkip: 0 });
        await decoder.ready;
        try {
          let start = 0;
          for (let i = 0; i < chunkCount; i++) {
            const group = packets.slice(i * packetsPerChunk, (i + 1) * packetsPerChunk);
            const { channelData, samplesDecoded } = decoder.decodeFrames(group);
            const pcm = channelData[0].subarray(0, samplesDecoded);
            const dur = pcm.length / TARGET_SAMPLE_RATE;
            yield { index: i, startSeconds: start, durationSeconds: dur, wav: encodeWav(pcm) };
            start += dur;
          }
        } finally {
          decoder.free();
        }
      },
    };
  }

  // 一般音檔（mp3 / m4a / wav / Ogg…）：整個解碼後再切。
  const pcm = await decodeToMono16k(bytes.buffer as ArrayBuffer);
  const samplesPerChunk = CHUNK_SECONDS * TARGET_SAMPLE_RATE;
  const chunkCount = Math.max(1, Math.ceil(pcm.length / samplesPerChunk));
  return {
    kind: "standard",
    durationSeconds: pcm.length / TARGET_SAMPLE_RATE,
    chunkCount,
    async *chunks() {
      for (let i = 0; i < chunkCount; i++) {
        const slice = pcm.subarray(i * samplesPerChunk, (i + 1) * samplesPerChunk);
        yield {
          index: i,
          startSeconds: (i * samplesPerChunk) / TARGET_SAMPLE_RATE,
          durationSeconds: slice.length / TARGET_SAMPLE_RATE,
          wav: encodeWav(slice),
        };
      }
    },
  };
}

/** 解碼任何瀏覽器支援的音檔，重採樣成 16 kHz 單聲道。 */
async function decodeToMono16k(buffer: ArrayBuffer): Promise<Float32Array> {
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(buffer.slice(0));
  } catch {
    throw new Error("瀏覽器無法解碼這個音檔，請改用 Chrome 或 Edge，或換成 mp3 / m4a / wav。");
  } finally {
    void ctx.close();
  }
  const length = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
  const offline = new OfflineAudioContext(1, length, TARGET_SAMPLE_RATE);
  const src = offline.createBufferSource();
  src.buffer = decoded; // 多聲道會自動混成單聲道
  src.connect(offline.destination);
  src.start();
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

export function encodeWav(samples: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++, off += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function formatTimestamp(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

const AUDIO_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
};

/**
 * 整檔送去說話者標註用的音檔。錄音筆的裸封包會先包成標準 Ogg Opus；
 * 其他檔案原樣送，只補上正確的 Content-Type。
 */
export async function audioForDiarize(file: Blob, name = ""): Promise<Blob> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isDeviceRawOpus(bytes)) {
    const ogg = packetsToOggOpus(splitDevicePackets(bytes));
    return new Blob([ogg.buffer as ArrayBuffer], { type: "audio/ogg" });
  }
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const type = file.type.startsWith("audio/") || file.type.startsWith("video/") ? file.type : AUDIO_TYPES[ext];
  return new Blob([bytes.buffer as ArrayBuffer], { type: (type ?? "audio/mpeg").split(";")[0] });
}

/**
 * 網站重新部署後，還開著的舊頁面要載入的程式檔已經不存在（Failed to load chunk）。
 * 換成看得懂的訊息，請使用者重新整理。
 */
export function staleBuildError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (/chunk|dynamically imported module|Importing a module script failed/i.test(msg)) {
    return new Error("網站剛更新過，請重新整理頁面（電腦按 Ctrl+F5，手機下拉重新整理）後再試一次。");
  }
  return err instanceof Error ? err : new Error(msg);
}
