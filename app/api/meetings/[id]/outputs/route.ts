import { checkPasscode } from "@/lib/auth";
import { deleteOutput, OUTPUT_KINDS, saveOutput } from "@/lib/db";

// 會議的其他產出（翻譯等）：PUT 新增或取代，DELETE 刪除。

function parseKey(raw: { kind?: unknown; variant?: unknown } | null) {
  const kind = typeof raw?.kind === "string" ? raw.kind : "";
  const variant = typeof raw?.variant === "string" ? raw.variant : "";
  if (!(OUTPUT_KINDS as readonly string[]).includes(kind) || variant.length > 100) return null;
  return { kind, variant };
}

export async function PUT(request: Request, ctx: RouteContext<"/api/meetings/[id]/outputs">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = (await request.json().catch(() => null)) as {
    kind?: unknown;
    variant?: unknown;
    content?: unknown;
  } | null;
  const key = parseKey(body);
  if (!key || typeof body?.content !== "string" || !body.content.trim()) {
    return Response.json({ error: "格式不正確" }, { status: 400 });
  }
  const output = await saveOutput(id, key.kind, key.variant, body.content);
  if (!output) return Response.json({ error: "找不到這筆紀錄" }, { status: 404 });
  return Response.json({ output });
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/meetings/[id]/outputs">) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const { id } = await ctx.params;
  const url = new URL(request.url);
  const key = parseKey({ kind: url.searchParams.get("kind"), variant: url.searchParams.get("variant") });
  if (!key) return Response.json({ error: "格式不正確" }, { status: 400 });
  const ok = await deleteOutput(id, key.kind, key.variant);
  if (!ok) return Response.json({ error: "找不到這筆產出" }, { status: 404 });
  return Response.json({ ok: true });
}
