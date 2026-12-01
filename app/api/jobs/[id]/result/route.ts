import { completeJob, failJob, runnerAuthError } from "@/lib/jobs";

// POST /api/jobs/{id}/result — homeserver 交回結果。
// 驗證：Authorization: Bearer ${JOB_RUNNER_SECRET}
// 成功：{ output: "<Claude 的回覆>" }
// 失敗：{ error: "<原因>", retry: true|false }（retry=true 例如訂閱額度用完，會延後重試）

export async function POST(request: Request, ctx: RouteContext<"/api/jobs/[id]/result">) {
  const denied = runnerAuthError(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as {
    output?: unknown;
    error?: unknown;
    retry?: unknown;
  } | null;
  if (!body) return Response.json({ error: "invalid_json" }, { status: 400 });

  if (typeof body.error === "string" && body.error) {
    const job = await failJob(id, body.error, body.retry === true);
    if (!job) return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json({ ok: true, status: job.status });
  }
  if (typeof body.output !== "string" || !body.output.trim()) {
    return Response.json({ error: "missing_output" }, { status: 400 });
  }
  const job = await completeJob(id, body.output);
  if (!job) return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json({ ok: true, status: job.status });
}
