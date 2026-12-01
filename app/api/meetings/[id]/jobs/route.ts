import { checkPasscode } from "@/lib/auth";
import { cancelJob, createJob, JOB_KINDS, listJobs, type JobKind } from "@/lib/jobs";

// 網頁建立／查詢／取消「交給 homeserver」的工作。

const MAX_PROMPT_CHARS = 600_000;

export async function GET(request: Request, ctx: RouteContext<"/api/meetings/[id]/jobs">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  return Response.json({ jobs: await listJobs(id) });
}

export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/jobs">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as {
    kind?: unknown;
    variant?: unknown;
    prompt?: unknown;
  } | null;
  const kind = body?.kind as JobKind;
  const variant = typeof body?.variant === "string" ? body.variant : "";
  const prompt = typeof body?.prompt === "string" ? body.prompt : "";
  if (!JOB_KINDS.includes(kind) || variant.length > 100 || !prompt.trim()) {
    return Response.json({ error: "格式不正確" }, { status: 400 });
  }
  if (prompt.length > MAX_PROMPT_CHARS) return Response.json({ error: "內容太長" }, { status: 413 });
  const job = await createJob(id, kind, variant, prompt);
  if (!job) return Response.json({ error: "找不到這筆紀錄" }, { status: 404 });
  return Response.json({ job }, { status: 201 });
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/meetings/[id]/jobs">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const jobId = new URL(request.url).searchParams.get("job") ?? "";
  const ok = await cancelJob(id, jobId);
  if (!ok) return Response.json({ error: "這筆工作已經在處理中，或不存在" }, { status: 409 });
  return Response.json({ ok: true });
}
