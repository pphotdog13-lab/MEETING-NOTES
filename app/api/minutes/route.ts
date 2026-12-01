import Anthropic from "@anthropic-ai/sdk";
import { checkPasscode } from "@/lib/auth";

// 逐字稿 → Claude → 會議紀錄（Markdown），以串流方式回傳純文字。

const MAX_TRANSCRIPT_CHARS = 400_000;

const SYSTEM_PROMPT = `你是專業的會議記錄秘書。使用者會給你一份由語音辨識產生的會議逐字稿（可能中英夾雜，每行前面有 [時:分:秒] 時間戳）。請整理成一份清楚、可直接寄給與會者的會議紀錄。

輸出規則：
- 使用繁體中文，英文專有名詞、產品名、縮寫維持英文原文。
- 只輸出 Markdown 格式的會議紀錄本身，不要前言或結語。
- 語音辨識可能有錯字或同音字，請依上下文推斷正確意思；真的無法判斷的地方標註「（聽不清楚）」，不要自己編造內容。
- 逐字稿沒有標示說話者。只有在內容明確提到名字時才寫出人名，否則用「與會者」等中性稱呼。
- 沒有內容的段落寫「無」，不要硬湊。

格式：
# {根據內容擬一個簡短的會議主題}

**日期**：{使用者提供的日期，沒有就寫「未提供」}　**長度**：{依時間戳估算}

## 摘要
3～5 句話說明這場會議討論了什麼、得到什麼結論。

## 討論重點
依主題分段，每個主題用 ### 小標，底下用條列寫重點；重要的數字、日期、金額要保留。必要時附上時間戳方便回聽，例如（12:34）。

## 決議事項
條列已經拍板的決定。

## 待辦事項
| 事項 | 負責人 | 期限 |
|---|---|---|
負責人或期限沒提到就寫「未指定」。

## 待確認／未解決問題
條列還沒有結論、需要後續追蹤的問題。`;

export async function POST(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "伺服器尚未設定 ANTHROPIC_API_KEY，請先在 Cloudflare 後台設定。" },
      { status: 500 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    transcript?: string;
    date?: string;
    notes?: string;
  } | null;
  const transcript = body?.transcript?.trim() ?? "";
  if (!transcript) {
    return Response.json({ error: "逐字稿是空的" }, { status: 400 });
  }
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    return Response.json({ error: "逐字稿太長，請分段處理" }, { status: 413 });
  }

  const userContent = [
    `會議日期：${body?.date?.trim() || "未提供"}`,
    body?.notes?.trim() ? `補充說明（與會者、背景等）：${body.notes.trim()}` : "",
    "",
    "<transcript>",
    transcript,
    "</transcript>",
  ]
    .filter((line, i) => line !== "" || i > 1)
    .join("\n");

  const client = new Anthropic({ apiKey });
  const stream = client.beta.messages.stream({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    // 若 Claude 因安全分類器拒答，由伺服器自動改用建議的備援模型重跑。
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: userContent }],
  });

  const encoder = new TextEncoder();
  const readable = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            controller.enqueue(encoder.encode(event.delta.text));
          }
        }
        const final = await stream.finalMessage();
        if (final.stop_reason === "refusal") {
          controller.enqueue(encoder.encode("\n\n⚠️ 這份逐字稿無法產生會議紀錄（模型拒絕處理）。"));
        } else if (final.stop_reason === "max_tokens") {
          controller.enqueue(encoder.encode("\n\n⚠️ 會議紀錄太長，被截斷了。"));
        }
      } catch (err) {
        console.error("minutes failed", err);
        const message =
          err instanceof Anthropic.AuthenticationError
            ? "Anthropic API key 無效"
            : err instanceof Anthropic.RateLimitError
              ? "Anthropic API 流量上限，請稍後再試"
              : err instanceof Anthropic.APIError
                ? `Anthropic API 錯誤 ${err.status}：${err.message}`
                : err instanceof Error
                  ? err.message
                  : String(err);
        controller.enqueue(encoder.encode(`\n\n⚠️ 產生失敗：${message}`));
      } finally {
        controller.close();
      }
    },
    cancel() {
      stream.abort();
    },
  });

  return new Response(readable, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
