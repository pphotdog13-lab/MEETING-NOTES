// 把 Deepgram Nova-3 的回應整理成「一行一句、標好說話者」的逐字稿片段。

// Deepgram 實際回傳的欄位比 Cloudflare 型別檔多（speaker、punctuated_word、utterances），
// 所以自己定義需要用到的部分，並且每個欄位都當成可能不存在。
interface DgWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  speaker?: number;
}
interface DgUtterance {
  start?: number;
  end?: number;
  speaker?: number;
  transcript?: string;
}
export interface DgResponse {
  results?: {
    channels?: { alternatives?: { transcript?: string; words?: DgWord[] }[] }[];
    utterances?: DgUtterance[];
  };
}

export interface DiarizedSegment {
  start: number;
  end: number;
  speaker: number | null;
  text: string;
}

/** 優先用 Deepgram 的 utterances（已依說話者分好句）；沒有就自己用逐字結果組。 */
export function toSegments(raw: DgResponse): DiarizedSegment[] {
  const utterances = raw.results?.utterances ?? [];
  if (utterances.length > 0) {
    return utterances
      .filter((u) => (u.transcript ?? "").trim())
      .map((u) => ({
        start: u.start ?? 0,
        end: u.end ?? u.start ?? 0,
        speaker: typeof u.speaker === "number" ? u.speaker : null,
        text: tidy(u.transcript ?? ""),
      }));
  }

  const words = raw.results?.channels?.[0]?.alternatives?.[0]?.words ?? [];
  const out: DiarizedSegment[] = [];
  let cur: DiarizedSegment | null = null;
  for (const w of words) {
    const token = w.punctuated_word ?? w.word ?? "";
    if (!token) continue;
    const speaker = typeof w.speaker === "number" ? w.speaker : null;
    const start: number = w.start ?? cur?.end ?? 0;
    const gap = cur ? start - cur.end : 0;
    // 換人、停頓超過 1.5 秒、或一句太長，就開新的一行。
    if (!cur || speaker !== cur.speaker || gap > 1.5 || cur.end - cur.start > 30) {
      cur = { start, end: w.end ?? start, speaker, text: token };
      out.push(cur);
    } else {
      cur.text = joinToken(cur.text, token);
      cur.end = w.end ?? cur.end;
    }
  }
  if (out.length > 0) return out.map((s) => ({ ...s, text: tidy(s.text) }));

  const transcript = raw.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";
  return transcript.trim() ? [{ start: 0, end: 0, speaker: null, text: tidy(transcript) }] : [];
}

const CJK = /[　-〿぀-ヿ㐀-鿿가-힯＀-￯]/;

/** 兩個中日韓文字之間不要空格，其他（英文單字、中英交界）保留空格。 */
function joinToken(prev: string, token: string): string {
  return CJK.test(prev.slice(-1)) && CJK.test(token[0]) ? prev + token : `${prev} ${token}`;
}

function tidy(text: string): string {
  // Deepgram 對中文有時會在字與字之間留空格；只拿掉兩個中日韓文字中間的空格。
  return text
    .replace(new RegExp(`(?<=${CJK.source})\\s+(?=${CJK.source})`, "g"), "")
    .replace(/\s+(?=[\u3000-\u303f\uff00-\uffef])/g, "") // 全形標點前不要空格
    .trim();
}
