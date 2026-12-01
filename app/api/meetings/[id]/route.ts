import { checkPasscode } from "@/lib/auth";
import { deleteMeeting, getMeeting, sanitizeInput, updateMeeting } from "@/lib/db";

export async function GET(request: Request, ctx: RouteContext<"/api/meetings/[id]">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const meeting = await getMeeting(id);
  if (!meeting) return Response.json({ error: "找不到這筆紀錄" }, { status: 404 });
  return Response.json({ meeting });
}

export async function PATCH(request: Request, ctx: RouteContext<"/api/meetings/[id]">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const input = sanitizeInput(await request.json().catch(() => null));
  try {
    const meeting = await updateMeeting(id, input);
    if (!meeting) return Response.json({ error: "找不到這筆紀錄" }, { status: 404 });
    return Response.json({ meeting });
  } catch (err) {
    console.error("update meeting failed", err);
    return Response.json({ error: "儲存失敗" }, { status: 500 });
  }
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/meetings/[id]">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const ok = await deleteMeeting(id);
  if (!ok) return Response.json({ error: "找不到這筆紀錄" }, { status: 404 });
  return Response.json({ ok: true });
}
