// 整理會議紀錄的指示（貼到 claude.ai 用；homeserver 自動整理也共用這一份）。
// 有三種模板：一般會議、業務拜訪、Seminar／講座。每種都有「待辦事項」表與「下次會議」，
// 期限和日期一律寫成 YYYY-MM-DD，網頁才能把它們變成「加到 Google 日曆」的按鈕（lib/calendar.ts）。

export const MINUTES_TEMPLATES = [
  { id: "general", label: "一般會議" },
  { id: "sales", label: "業務拜訪" },
  { id: "seminar", label: "Seminar／講座" },
] as const;
export type MinutesTemplate = (typeof MINUTES_TEMPLATES)[number]["id"];

const COMMON_RULES = `輸出規則：
- 使用繁體中文，英文專有名詞、產品名、縮寫維持英文原文。
- 只輸出 Markdown 格式的內容本身，不要前言或結語，也不要用程式碼區塊包起來。
- 語音辨識可能有錯字或同音字，請依上下文推斷正確意思；真的無法判斷的地方標註「（聽不清楚）」，不要自己編造內容。
- 逐字稿可能有標示說話者（例如「說話者 1：」或人名）。有標示時，請註明重要觀點、決議與待辦是誰說的、誰負責；「說話者 N」是機器自動分辨的，偶爾會把同一人分成兩個或把兩人併成一個；人名、「發言者 A」這類標籤可能是依內容推測的，「（不確定）」表示不知道是誰。請依內容判斷，不確定的不要硬寫人名。沒有標示時，只有內容明確提到名字才寫出人名，否則用「與會者」等中性稱呼。
- 逐字稿中時間戳後面有 ⭐ 的行，是使用者特別標記的重點：請在「重點標記」段落逐條整理（附時間戳），並確保這些內容也反映在其他段落裡。逐字稿沒有 ⭐ 就省略「重點標記」這一段。
- 日期一律寫成 YYYY-MM-DD。「下週五」「月底」這類相對說法，請依會議日期換算成具體日期；換算不出來（或沒有提供會議日期）就照原話寫，不要猜。
- 沒有內容的段落寫「無」，不要硬湊。`;

// 待辦事項與下次會議：三種模板共用，格式固定，網頁會解析它們。
const TODO_AND_NEXT = `## 待辦事項
| 事項 | 負責人 | 期限 |
|---|---|---|
每列一件事。期限能確定就寫 YYYY-MM-DD；負責人或期限沒提到就寫「未指定」。

## 下次會議
有約定下次開會／拜訪／聯絡的時間，寫成一行：YYYY-MM-DD HH:MM（主題），沒有時間只寫日期；沒有約定就寫「無」。`;

const STARRED = `## 重點標記
（只有逐字稿有 ⭐ 時才寫）每條一行：（時間）重點內容。`;

const FORMATS: Record<MinutesTemplate, { role: string; format: string }> = {
  general: {
    role: "你是專業的會議記錄秘書。請把會議逐字稿整理成一份清楚、可直接寄給與會者的會議紀錄。",
    format: `# {根據內容擬一個簡短的會議主題}

**日期**：{會議日期，沒有就寫「未提供」}　**長度**：{依時間戳估算}

## 摘要
3～5 句話說明這場會議討論了什麼、得到什麼結論。

${STARRED}

## 討論重點
依主題分段，每個主題用 ### 小標，底下用條列寫重點；重要的數字、日期、金額要保留。必要時附上時間戳方便回聽，例如（12:34）。

## 決議事項
條列已經拍板的決定。

${TODO_AND_NEXT}

## 待確認／未解決問題
條列還沒有結論、需要後續追蹤的問題。`,
  },
  sales: {
    role: "你是資深業務助理。請把業務拜訪（或客戶通話）的逐字稿整理成拜訪紀錄，讓業務主管一眼看懂客戶狀況和下一步。",
    format: `# {客戶名稱}－{拜訪主題}

**日期**：{會議日期，沒有就寫「未提供」}　**長度**：{依時間戳估算}

## 客戶資訊
- 公司／單位：
- 出席者與職稱：
- 決策者／影響者：{有提到才寫}

## 拜訪摘要
3～5 句話：這次談了什麼、客戶態度如何、結論是什麼。

${STARRED}

## 客戶需求與痛點
條列客戶提到的需求、問題、目標，盡量保留客戶的原話重點與數字（預算、數量、時程）。

## 我方提案／報價
條列我方介紹的方案、價格、條件。

## 客戶疑慮與回應
| 疑慮 | 我方回應 | 是否已解決 |
|---|---|---|

## 競爭對手與市場資訊
{有提到才寫，否則寫「無」}

## 成交機會評估
**溫度**：高／中／低（擇一）
**理由**：1～3 點，依對話內容判斷，不要誇大。

${TODO_AND_NEXT}`,
  },
  seminar: {
    role: "你是專業的學習筆記整理者。請把講座／研討會／課程的逐字稿整理成重點筆記，讓沒到場的人也能快速掌握內容。",
    format: `# {講座主題}

**日期**：{會議日期，沒有就寫「未提供」}　**長度**：{依時間戳估算}　**講者**：{有提到才寫}

## 一句話總結
用一句話說明這場講座最核心的觀點。

${STARRED}

## 核心觀點
3～7 點，每點一句粗體標題＋1～2 句說明。

## 內容整理
依講座段落分段，每段用 ### 小標，條列重點；保留重要的數據、案例、框架，必要時附時間戳，例如（12:34）。

## 金句
2～5 句值得記下的原話（可略為修飾語句通順，但不要改變意思）。

## Q&A
| 提問 | 回答重點 |
|---|---|
沒有問答就寫「無」。

## 提到的資源
書、網站、工具、人名等，有提到才寫。

## 可以應用的行動
條列聽完可以做的事。

${TODO_AND_NEXT}`,
  },
};

export function minutesSystemPrompt(template: MinutesTemplate = "general"): string {
  const t = FORMATS[template] ?? FORMATS.general;
  return `${t.role}使用者會給你一份由語音辨識產生的逐字稿（可能中英夾雜，每行前面有 [時:分:秒] 時間戳）。

${COMMON_RULES}

格式：
${t.format}`;
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

export function buildUserContent({
  transcript,
  date,
  notes,
  glossary,
}: {
  transcript: string;
  date?: string;
  notes?: string;
  glossary?: string;
}): string {
  // 附上星期幾，Claude 換算「下週五」之類的日期才不會算錯。
  const d = date?.trim() ?? "";
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`) : null;
  const dateLine = parsed ? `${d}（星期${WEEKDAYS[parsed.getUTCDay()]}）` : d || "未提供";
  return [
    `會議日期：${dateLine}`,
    notes?.trim() ? `補充說明（與會者、背景等）：${notes.trim()}` : null,
    glossary?.trim() ? `專有名詞（逐字稿裡發音相近的請照這個寫法）：\n${glossary.trim()}` : null,
    "",
    "<transcript>",
    transcript.trim(),
    "</transcript>",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

/** 完整的指示文字（貼到 claude.ai，或交給 homeserver）：指示 + 會議資訊 + 逐字稿。 */
export function buildMinutesPrompt(input: {
  transcript: string;
  date?: string;
  notes?: string;
  glossary?: string;
  template?: MinutesTemplate;
}): string {
  return `${minutesSystemPrompt(input.template)}\n\n---\n\n${buildUserContent(input)}`;
}
