import Anthropic from "@anthropic-ai/sdk";
import { checkPasscode } from "@/lib/auth";
import { buildUserContent, SYSTEM_PROMPT } from "@/lib/minutes-prompt";

// 逐字稿 → Claude → 會議紀錄（Markdown），以串流方式回傳純文字。

const MAX_TRANSCRIPT_CHARS = 400_000;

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

  const userContent = buildUserContent({ transcript, date: body?.date, notes: body?.notes });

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
