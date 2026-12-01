import { checkPasscode } from "@/lib/auth";

// 告訴前端伺服器有哪些功能可用（目前只有：有沒有設定 Anthropic API key）。
export async function GET(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  return Response.json({ claudeApi: Boolean(process.env.ANTHROPIC_API_KEY) });
}
