import { getCloudflareContext } from "@opennextjs/cloudflare";
import { checkPasscode } from "@/lib/auth";
import { refineSegments } from "@/lib/segments";

// 單段錄音（16 kHz 單聲道 WAV）→ Cloudflare Workers AI Whisper → 逐字稿。
// 瀏覽器負責切段，這裡一次只處理一段，避免超過請求大小與執行時間上限。

const MODEL = "@cf/openai/whisper-large-v3-turbo";
const MAX_CHUNK_BYTES = 12 * 1024 * 1024;

// Whisper 預設常輸出簡體字；用繁體中文、中英夾雜的提示把它導向正確的寫法。
const BASE_PROMPT =
  "以下是一段會議錄音的逐字稿，使用繁體中文，中英夾雜，英文專有名詞保留英文。例如：我們這週要 review 一下 Q3 的 budget，deadline 是下週五。";

export async function POST(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;

  const form = await request.formData();
  const audio = form.get("audio");
  if (!(audio instanceof Blob) || audio.size === 0) {
    return Response.json({ error: "沒有收到音訊" }, { status: 400 });
  }
  if (audio.size > MAX_CHUNK_BYTES) {
    return Response.json({ error: "單段音訊太大" }, { status: 413 });
  }
  const language = String(form.get("language") ?? "zh");
  const context = String(form.get("context") ?? "").slice(-150);
  // 使用者在「補充說明」寫的人名、地名、專有名詞：放進提示，讓 Whisper 優先往這些詞辨識。
  const vocab = String(form.get("vocab") ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const offset = Number(form.get("offset") ?? 0) || 0;

  const { env } = getCloudflareContext();
  let result: Ai_Cf_Openai_Whisper_Large_V3_Turbo_Output;
  try {
    result = await env.AI.run(MODEL, {
      audio: toBase64(new Uint8Array(await audio.arrayBuffer())),
      task: "transcribe",
      ...(language === "auto" ? {} : { language }),
      vad_filter: true,
      initial_prompt: [BASE_PROMPT, vocab && `這次會提到：${vocab}。`, context].filter(Boolean).join("\n"),
    });
  } catch (err) {
    console.error("whisper failed", err);
    return Response.json(
      { error: `語音辨識失敗：${err instanceof Error ? err.message : String(err)}` },
      { status: 502 },
    );
  }

  // 16 kHz、16-bit、單聲道 WAV：每秒 32000 bytes（扣掉 44 bytes 檔頭）。
  const duration = Math.max(0, (audio.size - 44) / 32000);
  const segments = refineSegments({
    segments: (result.segments ?? []).map((s) => ({ start: s.start ?? 0, end: s.end ?? 0, text: s.text ?? "" })),
    text: result.text ?? "",
    vtt: result.vtt,
    duration,
    offset,
  });

  return Response.json({ text: result.text?.trim() ?? "", segments });
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}
