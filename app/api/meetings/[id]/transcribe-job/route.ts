import { checkPasscode } from "@/lib/auth";
import { createTranscribeJob, MAX_AUDIO_BYTES } from "@/lib/home-transcribe";
import { sanitizePipeline } from "@/lib/pipeline";

// POST /api/meetings/{id}/transcribe-job — 音檔都傳完後，排給 homeserver 的本機 Whisper。
// { uploadId, parts, size, fileName, mime, language, pipeline? }（pipeline：辨識完接著做一鍵全自動）
export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/transcribe-job">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const parts = Number(b?.parts);
  const size = Number(b?.size);
  const uploadId = str(b?.uploadId, 36);
  if (!/^[0-9a-f-]{36}$/.test(uploadId) || !Number.isInteger(parts) || parts < 1 || !(size > 0) || size > MAX_AUDIO_BYTES) {
    return Response.json({ error: "參數錯誤" }, { status: 400 });
  }
  const result = await createTranscribeJob(
    id,
    {
      uploadId,
      parts,
      size,
      fileName: str(b?.fileName, 200) || "audio",
      mime: str(b?.mime, 100),
      language: str(b?.language, 10) || "zh",
    },
    b?.pipeline ? sanitizePipeline(b.pipeline) : null,
  );
  if ("error" in result) return Response.json({ error: result.error }, { status: 400 });
  return Response.json({ job: result.job }, { status: 201 });
}
