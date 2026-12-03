// 把 Whisper 的辨識結果整理成「一句一行、各自有時間」的逐字稿片段。
// Workers AI 的 Whisper 有時不給 segments，或給一段幾十秒、好幾句話的長段落；
// 這裡把長段落依句尾標點拆開，時間依字數比例估算。

export interface Segment {
  start: number;
  end: number;
  text: string;
}

const MAX_SEGMENT_SECONDS = 15;

/** 逐字稿的時間標記：mm:ss，超過一小時是 h:mm:ss。 */
export function formatTimestamp(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}
// 句尾：中文全形標點、英文 .!? 後面接空白或結尾
const SENTENCE = /[^。！？!?；;]+?(?:[。！？!?；;]+|\.(?=\s|$)|$)/g;

function splitSentences(text: string): string[] {
  const parts = (text.match(SENTENCE) ?? [text]).map((s) => s.trim()).filter(Boolean);
  // 太短的句子（例如「OK。」）併到前一句，避免一字一行。
  const merged: string[] = [];
  for (const p of parts) {
    if (merged.length > 0 && p.replace(/[。！？!?；;.\s]/g, "").length <= 2) merged[merged.length - 1] += p;
    else merged.push(p);
  }
  return merged;
}

/** 依字數比例把一段拆成多句。 */
function splitSegment(seg: Segment): Segment[] {
  const sentences = splitSentences(seg.text);
  const tooLong = seg.end - seg.start > MAX_SEGMENT_SECONDS;
  if (sentences.length <= 1 || (!tooLong && sentences.length <= 2)) return [seg];
  const total = sentences.reduce((n, s) => n + s.length, 0) || 1;
  const span = Math.max(0, seg.end - seg.start);
  const out: Segment[] = [];
  let t = seg.start;
  for (const s of sentences) {
    const d = (span * s.length) / total;
    out.push({ start: t, end: t + d, text: s });
    t += d;
  }
  return out;
}

/** 解析 WebVTT 字幕（Workers AI 的 vtt 欄位）。 */
export function parseVtt(vtt: string): Segment[] {
  const out: Segment[] = [];
  const toSec = (t: string) => {
    const parts = t.trim().split(":").map(Number);
    return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  };
  const blocks = vtt.replace(/\r/g, "").split(/\n\n+/);
  for (const b of blocks) {
    const lines = b.split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i === -1) continue;
    const [a, z] = lines[i].split("-->").map((x) => x.trim().split(/\s/)[0]);
    const text = lines.slice(i + 1).join(" ").trim();
    if (text) out.push({ start: toSec(a), end: toSec(z), text });
  }
  return out;
}

/**
 * segments：Whisper 的 segments（時間相對於這一段音訊開頭）
 * text / vtt：備用
 * duration：這一段音訊的長度（秒）
 * offset：這一段在整場錄音裡的開始時間（秒）
 */
export function refineSegments(input: {
  segments: Segment[];
  text: string;
  vtt?: string;
  duration: number;
  offset: number;
}): Segment[] {
  let base = input.segments.filter((s) => s.text.trim());
  if (base.length === 0 && input.vtt) base = parseVtt(input.vtt);
  if (base.length === 0 && input.text.trim()) base = [{ start: 0, end: input.duration, text: input.text.trim() }];
  // 只有一段、而且沒有可用的結束時間時，用整段音訊長度。
  base = base.map((s) => ({ ...s, end: s.end > s.start ? s.end : Math.max(s.start, input.duration) }));
  return base.flatMap(splitSegment).map((s) => ({
    start: input.offset + s.start,
    end: input.offset + s.end,
    text: s.text.trim(),
  }));
}
