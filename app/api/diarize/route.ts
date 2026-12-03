import { getCloudflareContext } from "@opennextjs/cloudflare";
import { checkPasscode } from "@/lib/auth";
import { toSegments, type DgResponse } from "@/lib/diarize-format";
import { applyFixes } from "@/lib/glossary";
import { getGlossary } from "@/lib/glossary-store";

// 整場錄音 → Cloudflare Workers AI 的 Deepgram Nova-3 → 含「說話者」的逐字稿。
// 說話者編號只在同一次請求內一致，所以這裡一定是整檔一次送，不切段。
// 請求本體就是音檔本身（Content-Type 為音檔格式），參數放在網址上。

const MODEL = "@cf/deepgram/nova-3";
/** 試出來可以用的中文代碼（見下方說明）。 */
let workingZhCode: string | undefined;
const MAX_BYTES = 95 * 1024 * 1024; // Workers 請求本體上限約 100 MB

export async function POST(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.startsWith("audio/") && !contentType.startsWith("video/")) {
    return Response.json({ error: "請直接上傳音檔（Content-Type 要是 audio/*）" }, { status: 400 });
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) {
    return Response.json({ error: "錄音檔太大（上限約 95 MB），請改用 Whisper 分段辨識。" }, { status: 413 });
  }
  if (!request.body) return Response.json({ error: "沒有收到音訊" }, { status: 400 });

  const language = new URL(request.url).searchParams.get("language") ?? "zh";
  // Nova-3 支援的中文代碼沒有公開清單（zh-TW 會回 8007「No such model/language」），
  // 所以依序試，記住第一個成功的（同一個 Worker 執行個體之後直接用）。
  const candidates: (string | undefined)[] =
    language === "zh"
      ? [...new Set([workingZhCode, "zh-TW", "zh", "zh-CN", "zh-Hant", "multi"].filter(Boolean))]
      : [language === "auto" ? undefined : language];

  // 要能重試就得把音檔先讀進記憶體（串流只能讀一次）
  const audio = new Uint8Array(await new Response(request.body).arrayBuffer());

  const { env } = getCloudflareContext();
  let raw: DgResponse | null = null;
  let lastError = "";
  for (const code of candidates) {
    try {
      raw = (await env.AI.run(MODEL, {
        audio: { body: new Response(audio).body!, contentType },
        diarize: true,
        punctuate: true,
        smart_format: true,
        utterances: true,
        ...(code ? { language: code } : { detect_language: true }),
      })) as DgResponse;
      if (language === "zh" && code) workingZhCode = code;
      break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.error(`nova-3 failed (language=${code ?? "detect"})`, lastError);
      if (!/8007|No such model\/language/i.test(lastError)) break; // 不是語言代碼的問題，就不用再試
    }
  }
  if (!raw) {
    const unsupported = /8007|No such model\/language/i.test(lastError);
    return Response.json(
      {
        error: unsupported
          ? "說話者辨識（Nova-3）目前不支援這個語言。請把辨識引擎改回 Whisper（沒有說話者標籤，但中文比較準）。"
          : `說話者辨識失敗：${lastError}`,
      },
      { status: 502 },
    );
  }

  const segments = toSegments(raw);
  if (segments.length === 0) {
    return Response.json({ error: "沒有辨識到任何語音內容" }, { status: 422 });
  }
  const { fixes } = await getGlossary();
  return Response.json({ segments: segments.map((s) => ({ ...s, text: applyFixes(s.text, fixes) })) });
}
