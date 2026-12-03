import { askQuestion, buildAskPrompt, deleteQuestion, listQuestions } from "@/lib/ask";
import { checkPasscode } from "@/lib/auth";

// 問會議問題：GET 列出最近的問答；POST { question, meetingId?, copyOnly? } 排給 homeserver
// （copyOnly 只回傳指示，給沒有 homeserver 時複製到 claude.ai）；DELETE ?id= 刪除。

export async function GET(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  return Response.json({ questions: await listQuestions() });
}

export async function POST(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as
    | { question?: unknown; meetingId?: unknown; copyOnly?: unknown }
    | null;
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  const meetingId = typeof body?.meetingId === "string" && body.meetingId ? body.meetingId : null;
  if (!question || question.length > 2000) return Response.json({ error: "請輸入問題（2000 字以內）" }, { status: 400 });
  if (body?.copyOnly) {
    const built = await buildAskPrompt(question, meetingId);
    if (!built) return Response.json({ error: "還沒有可以問的會議內容" }, { status: 404 });
    return Response.json({ prompt: built.prompt, scope: built.scope });
  }
  const q = await askQuestion(question, meetingId);
  if (!q) return Response.json({ error: "還沒有可以問的會議內容" }, { status: 404 });
  return Response.json({ question: q }, { status: 201 });
}

export async function DELETE(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!(await deleteQuestion(id))) return Response.json({ error: "找不到這個問題" }, { status: 404 });
  return Response.json({ ok: true });
}
