import { checkPasscode } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { AUDIO_PART_BYTES, putAudioPart } from "@/lib/home-transcribe";

// PUT /api/meetings/{id}/audio?upload=<uuid>&part=N — 上傳錄音檔的第 N 塊（最多 1 MB），給 homeserver 的本機 Whisper。
export async function PUT(request: Request, ctx: RouteContext<"/api/meetings/[id]/audio">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const url = new URL(request.url);
  const uploadId = url.searchParams.get("upload") ?? "";
  const part = Number(url.searchParams.get("part"));
  if (!/^[0-9a-f-]{36}$/.test(uploadId) || !Number.isInteger(part) || part < 0 || part > 1000) {
    return Response.json({ error: "參數錯誤" }, { status: 400 });
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > AUDIO_PART_BYTES) return Response.json({ error: "每塊最多 1 MB" }, { status: 413 });
  const db = await getDb();
  if (!(await db.prepare("SELECT 1 FROM meetings WHERE id = ?").bind(id).first())) {
    return Response.json({ error: "找不到這筆紀錄" }, { status: 404 });
  }
  await putAudioPart(id, uploadId, part, bytes);
  return Response.json({ ok: true });
}
