// 常用詞庫存在 D1 的 meta 表（key = "glossary"），伺服器端用。
import { getDb } from "./db";
import { EMPTY_GLOSSARY, parseGlossary, type Glossary } from "./glossary";

const KEY = "glossary";

export async function getGlossaryText(): Promise<string> {
  const db = await getDb();
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(KEY).first<{ value: string }>();
  return row?.value ?? "";
}

export async function setGlossaryText(text: string): Promise<void> {
  const db = await getDb();
  await db
    .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .bind(KEY, text)
    .run();
}

/** 讀不到（例如資料庫暫時有問題）就當作空的，不要讓辨識失敗。 */
export async function getGlossary(): Promise<Glossary> {
  try {
    return parseGlossary(await getGlossaryText());
  } catch {
    return EMPTY_GLOSSARY;
  }
}
