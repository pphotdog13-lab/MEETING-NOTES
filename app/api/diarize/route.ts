import { getCloudflareContext } from "@opennextjs/cloudflare";
import { checkPasscode } from "@/lib/auth";
import { toSegments, type DgResponse } from "@/lib/diarize-format";
import { applyFixes } from "@/lib/glossary";
import { getGlossary } from "@/lib/glossary-store";

// 整場錄音 → Cloudflare Workers AI 的 Deepgram Nova-3 → 含「說話者」的逐字稿。
// 說話者編號只在同一次請求內一致，所以這裡一定是整檔一次送，不切段。
// 請求本體就是音檔本身（Content-Type 為音檔格式），參數放在網址上。

const MODEL = "@cf/deepgram/nova-3";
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
  const dgLanguage = language === "zh" ? "zh-TW" : language === "auto" ? undefined : language;

  const { env } = getCloudflareContext();
  let raw: DgResponse;
  try {
    raw = (await env.AI.run(MODEL, {
      audio: { body: request.body, contentType },
      diarize: true,
      punctuate: true,
      smart_format: true,
      utterances: true,
      ...(dgLanguage ? { language: dgLanguage } : { detect_language: true }),
    })) as DgResponse;
  } catch (err) {
    console.error("nova-3 failed", err);
    return Response.json(
      { error: `說話者辨識失敗：${err instanceof Error ? err.message : String(err)}` },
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
