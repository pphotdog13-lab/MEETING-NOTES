import { checkPasscode } from "@/lib/auth";
import { MAX_GLOSSARY_CHARS } from "@/lib/glossary";
import { getGlossaryText, setGlossaryText } from "@/lib/glossary-store";

// 📚 常用詞庫：GET 讀、PUT { text } 存（所有裝置共用）。
export async function GET(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  return Response.json({ text: await getGlossaryText() });
}

export async function PUT(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (text.length > MAX_GLOSSARY_CHARS) {
    return Response.json({ error: `詞庫太長（上限 ${MAX_GLOSSARY_CHARS} 字）` }, { status: 413 });
  }
  await setGlossaryText(text);
  return Response.json({ text });
}
