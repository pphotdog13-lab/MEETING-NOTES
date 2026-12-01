// 逐字稿的「重點標記」：在時間戳後面加上 ⭐，例如 "[00:12] ⭐ 說話者 1：下週五前交報價"。
// 標記直接存在逐字稿文字裡，所以存檔、複製給 Claude、翻譯都會一起帶著走。

export const STAR = "⭐";
const TIMESTAMP = /^\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s?/;

export function isStarred(line: string): boolean {
  const ts = line.match(TIMESTAMP);
  const rest = ts ? line.slice(ts[0].length) : line;
  return rest.startsWith(STAR);
}

/** 切換一行的重點標記（加在時間戳後面）。 */
export function toggleStar(line: string): string {
  const ts = line.match(TIMESTAMP);
  const head = ts ? ts[0].trimEnd() + " " : "";
  const rest = ts ? line.slice(ts[0].length) : line;
  if (rest.startsWith(STAR)) return head + rest.slice(STAR.length).trimStart();
  return `${head}${STAR} ${rest}`;
}

/** 這一行的時間戳（秒）；沒有時間戳回傳 null。 */
export function lineSeconds(line: string): number | null {
  const m = line.match(TIMESTAMP);
  if (!m) return null;
  return m[3] !== undefined
    ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
    : Number(m[1]) * 60 + Number(m[2]);
}

export function countStars(transcript: string): number {
  return transcript.split("\n").filter(isStarred).length;
}

/**
 * 錄音時按下「標記」的時間點 → 標在那一刻正在說的那一行（開始時間 ≤ 標記時間的最後一行）。
 * 回傳新的行，以及這批行裡對應不到、要留給下一批的標記時間。
 */
export function applyMarks(lines: string[], marks: number[], chunkEnd: number): { lines: string[]; remaining: number[] } {
  const out = [...lines];
  const remaining: number[] = [];
  for (const t of marks) {
    if (t > chunkEnd) {
      remaining.push(t);
      continue;
    }
    let target = -1;
    for (let i = 0; i < out.length; i++) {
      const s = lineSeconds(out[i]);
      if (s !== null && s <= t + 0.5) target = i;
    }
    if (target === -1 && out.length > 0) target = 0;
    if (target >= 0 && !isStarred(out[target])) out[target] = toggleStar(out[target]);
  }
  return { lines: out, remaining };
}
