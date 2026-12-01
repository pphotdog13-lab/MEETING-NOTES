import { checkPasscode } from "@/lib/auth";
import { createMeeting, listMeetings, sanitizeInput } from "@/lib/db";

export async function GET(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  try {
    return Response.json({ meetings: await listMeetings(q) });
  } catch (err) {
    console.error("list meetings failed", err);
    return Response.json({ error: "讀取歷史紀錄失敗" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const input = sanitizeInput(await request.json().catch(() => null));
  try {
    return Response.json({ meeting: await createMeeting(input) }, { status: 201 });
  } catch (err) {
    console.error("create meeting failed", err);
    return Response.json({ error: "儲存失敗" }, { status: 500 });
  }
}
