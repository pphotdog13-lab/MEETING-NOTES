import { getCloudflareContext } from "@opennextjs/cloudflare";

// 會議歷史紀錄，存在 Cloudflare D1。
// 資料表在第一次使用時自動建立，所以部署後不需要手動跑 migration。

export interface MeetingSummary {
  id: string;
  title: string;
  meeting_date: string;
  file_name: string;
  duration_seconds: number;
  has_minutes: number;
  created_at: string;
  updated_at: string;
}

export interface Meeting extends Omit<MeetingSummary, "has_minutes"> {
  language: string;
  notes: string;
  transcript: string;
  minutes: string;
}

/** 可以由前端修改的欄位。 */
export const EDITABLE_FIELDS = [
  "title",
  "meeting_date",
  "file_name",
  "duration_seconds",
  "language",
  "notes",
  "transcript",
  "minutes",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export type MeetingInput = Partial<Pick<Meeting, EditableField>>;

const SCHEMA = `CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  meeting_date TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  duration_seconds REAL NOT NULL DEFAULT 0,
  language TEXT NOT NULL DEFAULT 'zh',
  notes TEXT NOT NULL DEFAULT '',
  transcript TEXT NOT NULL DEFAULT '',
  minutes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;
const INDEX = "CREATE INDEX IF NOT EXISTS meetings_created_at ON meetings (created_at DESC)";

let schemaReady: Promise<void> | null = null;

async function getDb(): Promise<D1Database> {
  const { env } = getCloudflareContext();
  if (!env.DB) throw new Error("找不到 D1 資料庫（wrangler.jsonc 的 DB binding）");
  if (!schemaReady) {
    schemaReady = env.DB.batch([env.DB.prepare(SCHEMA), env.DB.prepare(INDEX)]).then(() => undefined);
    schemaReady.catch(() => {
      schemaReady = null; // 下次請求再試一次
    });
  }
  await schemaReady;
  return env.DB;
}

/** 只留下允許的欄位，並把型別整理好。 */
export function sanitizeInput(raw: unknown): MeetingInput {
  const out: MeetingInput = {};
  if (!raw || typeof raw !== "object") return out;
  const src = raw as Record<string, unknown>;
  for (const key of EDITABLE_FIELDS) {
    if (!(key in src)) continue;
    const value = src[key];
    if (key === "duration_seconds") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) out.duration_seconds = n;
    } else if (typeof value === "string") {
      out[key] = value;
    }
  }
  return out;
}

export async function listMeetings(query: string): Promise<MeetingSummary[]> {
  const db = await getDb();
  const columns = `id, title, meeting_date, file_name, duration_seconds,
    (minutes != '') AS has_minutes, created_at, updated_at`;
  const q = query.trim();
  const stmt = q
    ? db
        .prepare(
          `SELECT ${columns} FROM meetings
           WHERE title LIKE ?1 ESCAPE '\\' OR transcript LIKE ?1 ESCAPE '\\'
              OR minutes LIKE ?1 ESCAPE '\\' OR notes LIKE ?1 ESCAPE '\\'
           ORDER BY created_at DESC LIMIT 200`,
        )
        .bind(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    : db.prepare(`SELECT ${columns} FROM meetings ORDER BY created_at DESC LIMIT 200`);
  const { results } = await stmt.all<MeetingSummary>();
  return results;
}

export async function getMeeting(id: string): Promise<Meeting | null> {
  const db = await getDb();
  return db.prepare("SELECT * FROM meetings WHERE id = ?").bind(id).first<Meeting>();
}

export async function createMeeting(input: MeetingInput): Promise<Meeting> {
  const db = await getDb();
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const fields = Object.keys(input) as EditableField[];
  const cols = ["id", "created_at", "updated_at", ...fields];
  const values = [id, now, now, ...fields.map((f) => input[f] ?? null)];
  await db
    .prepare(`INSERT INTO meetings (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
    .bind(...values)
    .run();
  return (await getMeeting(id))!;
}

export async function updateMeeting(id: string, input: MeetingInput): Promise<Meeting | null> {
  const db = await getDb();
  const fields = Object.keys(input) as EditableField[];
  if (fields.length > 0) {
    const sets = [...fields.map((f) => `${f} = ?`), "updated_at = ?"];
    await db
      .prepare(`UPDATE meetings SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...fields.map((f) => input[f] ?? null), new Date().toISOString(), id)
      .run();
  }
  return getMeeting(id);
}

export async function deleteMeeting(id: string): Promise<boolean> {
  const db = await getDb();
  const result = await db.prepare("DELETE FROM meetings WHERE id = ?").bind(id).run();
  return (result.meta.changes ?? 0) > 0;
}
