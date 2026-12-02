import { checkPasscode } from "@/lib/auth";
import { deleteShare, getShare, upsertShare } from "@/lib/shares";

// 管理這場會議的唯讀分享連結（需要通行碼）。

export async function GET(request: Request, ctx: RouteContext<"/api/meetings/[id]/share">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  return Response.json({ share: await getShare(id) });
}

export async function POST(request: Request, ctx: RouteContext<"/api/meetings/[id]/share">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as { includeTranscript?: unknown } | null;
  const share = await upsertShare(id, body?.includeTranscript === true);
  if (!share) return Response.json({ error: "找不到這筆紀錄" }, { status: 404 });
  return Response.json({ share });
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/meetings/[id]/share">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  await deleteShare(id);
  return Response.json({ ok: true });
}
