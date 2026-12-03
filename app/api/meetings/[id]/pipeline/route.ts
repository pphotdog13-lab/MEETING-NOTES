import { checkPasscode } from "@/lib/auth";
import { startPipeline } from "@/lib/jobs";
import { sanitizePipeline } from "@/lib/pipeline";

// 一鍵全自動：POST { options } → 排入第一步，之後每一步完成時由伺服器自動接著排。
export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/pipeline">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as { options?: unknown } | null;
  const job = await startPipeline(id, sanitizePipeline(body?.options));
  if (!job) return Response.json({ error: "找不到這筆紀錄，或還沒有逐字稿" }, { status: 404 });
  return Response.json({ job }, { status: 201 });
}
