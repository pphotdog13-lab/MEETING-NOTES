// 📚 常用詞庫：一次設定，每場會議都適用（存在 D1 的 meta 表，所有裝置共用）。
//
// 寫法（用換行、逗號或頓號分隔）：
//   首都機場、桃園機場、長榮航空        → 一般詞：給 Whisper 當提示、給 Claude 校正時當正確寫法
//   首途 → 首都                        → 固定更正：語音辨識一出來就直接取代（不用等 Claude）
// 箭頭可以用 → -> => 任一種。

export interface Glossary {
  terms: string[];
  fixes: { from: string; to: string }[];
}

export const EMPTY_GLOSSARY: Glossary = { terms: [], fixes: [] };
export const MAX_GLOSSARY_CHARS = 4000;

const ARROW = /\s*(?:→|->|=>|＞|>)\s*/;

export function parseGlossary(text: string): Glossary {
  const terms: string[] = [];
  const fixes: { from: string; to: string }[] = [];
  for (const raw of text.split(/[\n,，、;；]+/)) {
    const item = raw.trim();
    if (!item || item.startsWith("#")) continue;
    const parts = item.split(ARROW);
    if (parts.length === 2 && parts[0] && parts[1]) {
      const [from, to] = parts.map((p) => p.trim());
      if (from !== to && !fixes.some((f) => f.from === from)) fixes.push({ from, to });
      if (!terms.includes(to)) terms.push(to);
    } else if (!item.match(ARROW) && !terms.includes(item)) {
      terms.push(item);
    }
  }
  // 長的先換，避免「首途機場→首都機場」被「首途→…」搶先換掉一半
  fixes.sort((a, b) => b.from.length - a.from.length);
  return { terms, fixes };
}

/** 套用固定更正。 */
export function applyFixes(text: string, fixes: Glossary["fixes"]): string {
  let out = text;
  for (const f of fixes) out = out.split(f.from).join(f.to);
  return out;
}

/** 給 Whisper 的提示詞：這場會議的補充說明在前，詞庫在後，總長有上限（Whisper 的提示很短）。 */
export function whisperVocab(notes: string, g: Glossary, max = 150): string {
  const n = notes.replace(/\s+/g, " ").trim();
  let out = n.slice(0, max);
  for (const t of g.terms) {
    if (out.includes(t)) continue;
    const next = out ? `${out}、${t}` : t;
    if (next.length > max) break;
    out = next;
  }
  return out;
}

/** 給 Claude（校正、會議紀錄）的說明。 */
export function glossaryForClaude(g: Glossary): string {
  if (!g.terms.length && !g.fixes.length) return "";
  const lines: string[] = [];
  if (g.terms.length) lines.push(`常用詞的正確寫法：${g.terms.join("、")}`);
  if (g.fixes.length) lines.push(`常見的辨識錯誤：${g.fixes.map((f) => `「${f.from}」應為「${f.to}」`).join("、")}`);
  return lines.join("\n");
}
