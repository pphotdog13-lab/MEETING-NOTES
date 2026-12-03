// Whisper 聽到很小聲、很吵或不是設定語言的聲音時，常會「腦補」出亂碼：
// 同一個字重複幾十次、冒出韓文／俄文、或同一句話連續出現好幾次。
// 這裡在辨識完先清掉這些明顯的垃圾，免得它們被當成下一段的提示，越錯越多。

import type { Segment } from "./segments";

/** 中英文會議裡幾乎不會出現的文字（韓文、俄文、泰文、阿拉伯文、印度文）和亂碼符號。 */
const FOREIGN = /[\u0400-\u04ff\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u0e00-\u0e7f\u0600-\u06ff\u0900-\u097f\ufffd]+/g;

/** 同一個字連續重複 8 次以上（例如「抵抵抵抵抵抵抵抵」）：幾乎一定是幻覺。 */
const RUN = /(.)\1{7,}/u;

const normalize = (t: string) => t.replace(/[\s，。、！？,.!?；;：:「」"'…]/g, "");

/** 清掉一段文字裡的外語亂碼；整段是幻覺就回傳空字串。 */
export function cleanText(text: string): string {
  if (RUN.test(text)) return "";
  return text.replace(FOREIGN, "").replace(/\s{2,}/g, " ").trim();
}

/**
 * 清理辨識結果：去掉重複字串的段落、外語亂碼，以及和上一句一模一樣的句子。
 * previous：前一段的文字（邊錄邊轉時跨段比對用）。
 */
export function cleanSegments(segments: Segment[], previous = ""): Segment[] {
  const out: Segment[] = [];
  let last = normalize(lastSentence(previous));
  for (const s of segments) {
    const text = cleanText(s.text);
    const key = normalize(text);
    if (!key || key === last) continue;
    out.push({ ...s, text });
    last = key;
  }
  return out;
}

function lastSentence(text: string): string {
  const parts = text.trim().split(/(?<=[。！？!?])/);
  return parts[parts.length - 1] ?? "";
}
