import { getDb } from "@/lib/db";
import { getAudioPart } from "@/lib/home-transcribe";
import { runnerAuthError } from "@/lib/jobs";

// GET /api/jobs/{id}/audio?part=N — 本機 Whisper 下載錄音檔的第 N 塊（原始 bytes）。
export async function GET(request: Request, ctx: RouteContext<"/api/jobs/[id]/audio">) {
  const denied = runnerAuthError(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const part = Number(new URL(request.url).searchParams.get("part"));
  if (!Number.isInteger(part) || part < 0) return Response.json({ error: "invalid_part" }, { status: 400 });
  const db = await getDb();
  const job = await db
    .prepare("SELECT variant FROM jobs WHERE id = ? AND kind = 'transcribe' AND status = 'claimed'")
    .bind(id)
    .first<{ variant: string }>();
  if (!job) return Response.json({ error: "not_claimed" }, { status: 409 });
  const bytes = await getAudioPart(job.variant, part);
  if (!bytes) return Response.json({ error: "not_found" }, { status: 404 });
  return new Response(bytes.buffer as ArrayBuffer, { headers: { "content-type": "application/octet-stream" } });
}
