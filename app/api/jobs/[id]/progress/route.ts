import { reportProgress, runnerAuthError } from "@/lib/jobs";

// POST /api/jobs/{id}/progress — 本機 Whisper 回報進度 { progress: 0～1 }（也當作「還活著」）。
export async function POST(request: Request, ctx: RouteContext<"/api/jobs/[id]/progress">) {
  const denied = runnerAuthError(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as { progress?: unknown } | null;
  const progress = Number(body?.progress);
  if (!Number.isFinite(progress)) return Response.json({ error: "invalid_progress" }, { status: 400 });
  // 工作被取消或已被別人接手時回 409，worker 可以停下來
  if (!(await reportProgress(id, progress))) return Response.json({ error: "not_claimed" }, { status: 409 });
  return Response.json({ ok: true });
}
