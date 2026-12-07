import { cleanSegments } from "@/lib/hallucination";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { checkPasscode } from "@/lib/auth";
import { refineSegments } from "@/lib/segments";
import { applyFixes, whisperVocab } from "@/lib/glossary";
import { getGlossary } from "@/lib/glossary-store";
import { whisperPrompt } from "@/lib/whisper-prompt";

// 單段錄音（16 kHz 單聲道 WAV）→ Cloudflare Workers AI Whisper → 逐字稿。
// 瀏覽器負責切段，這裡一次只處理一段，避免超過請求大小與執行時間上限。

const MODEL = "@cf/openai/whisper-large-v3-turbo";
const MAX_CHUNK_BYTES = 12 * 1024 * 1024;


export async function POST(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;

  const form = await request.formData();
  // 新版瀏覽器直接送 base64（省下伺服器編碼的 CPU 時間；免費方案每次請求的 CPU 很少）；
  // 舊版送 WAV 檔，這裡再編碼。
  const b64Field = form.get("audio_b64");
  const audio = form.get("audio");
  let audioB64: string;
  let audioBytes: number;
  if (typeof b64Field === "string" && b64Field.length > 0) {
    audioB64 = b64Field;
    audioBytes = Math.floor((b64Field.length * 3) / 4);
  } else if (audio instanceof Blob && audio.size > 0) {
    audioB64 = toBase64(new Uint8Array(await audio.arrayBuffer()));
    audioBytes = audio.size;
  } else {
    return Response.json({ error: "沒有收到音訊" }, { status: 400 });
  }
  if (audioBytes > MAX_CHUNK_BYTES) {
    return Response.json({ error: "單段音訊太大" }, { status: 413 });
  }
  const language = String(form.get("language") ?? "zh");
  const context = String(form.get("context") ?? "");
  // 使用者在「補充說明」寫的人名、地名、專有名詞：放進提示，讓 Whisper 優先往這些詞辨識。
  const vocab = String(form.get("vocab") ?? "");
  const offset = Number(form.get("offset") ?? 0) || 0;

  // 📚 常用詞庫：詞放進提示，固定更正在辨識完直接套用
  const glossary = await getGlossary();
  const { env } = getCloudflareContext();
  let result: Ai_Cf_Openai_Whisper_Large_V3_Turbo_Output;
  try {
    result = await env.AI.run(MODEL, {
      audio: audioB64,
      task: "transcribe",
      ...(language === "auto" ? {} : { language }),
      vad_filter: true,
      initial_prompt: whisperPrompt(whisperVocab(vocab, glossary), context),
    });
  } catch (err) {
    console.error("whisper failed", err);
    return Response.json(
      { error: `語音辨識失敗：${err instanceof Error ? err.message : String(err)}` },
      { status: 502 },
    );
  }

  // 16 kHz、16-bit、單聲道 WAV：每秒 32000 bytes（扣掉 44 bytes 檔頭）。
  const duration = Math.max(0, (audioBytes - 44) / 32000);
  // 先清掉 Whisper 的幻覺（重複字、外語亂碼、和上一句相同），免得當成下一段的提示越錯越多
  const segments = cleanSegments(refineSegments({
    segments: (result.segments ?? []).map((s) => ({
      start: s.start ?? 0,
      end: s.end ?? 0,
      text: applyFixes(s.text ?? "", glossary.fixes),
    })),
    text: applyFixes(result.text ?? "", glossary.fixes),
    vtt: result.vtt,
    duration,
    offset,
  }), context);

  return Response.json({ text: segments.map((x) => x.text).join(" "), segments });
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}
