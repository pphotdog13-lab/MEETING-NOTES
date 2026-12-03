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
  outputs: MeetingOutput[];
}

/**
 * 會議的其他產出（翻譯、之後的心智圖等）。
 * kind 是種類（例如 "translation"），variant 區分同種類的不同版本（例如 "en:transcript"）。
 */
export interface MeetingOutput {
  kind: string;
  variant: string;
  content: string;
  updated_at: string;
}

export const OUTPUT_KINDS = ["translation", "mindmap", "original"] as const;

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
const OUTPUTS = `CREATE TABLE IF NOT EXISTS outputs (
  meeting_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  variant TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (meeting_id, kind, variant)
)`;
// 交給 homeserver 的工作佇列（lib/jobs.ts）
const JOBS = `CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  variant TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  not_before INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  claimed_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  claimed_at INTEGER NOT NULL DEFAULT 0,
  finished_at INTEGER NOT NULL DEFAULT 0
)`;
const JOBS_INDEX = "CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, created_at)";
const META = "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)";
// 唯讀分享連結（lib/shares.ts）：一場會議最多一個有效連結。
const SHARES = `CREATE TABLE IF NOT EXISTS shares (
  token TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL UNIQUE,
  include_transcript INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`;
// 問會議問題（lib/ask.ts）
const QUESTIONS = `CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  meeting_id TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL DEFAULT '',
  job_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
)`;

// 交給 homeserver 本機 Whisper 的錄音檔（lib/home-transcribe.ts），每塊 1 MB、base64，辨識完就刪。
const AUDIO_PARTS = `CREATE TABLE IF NOT EXISTS audio_parts (
  upload_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  meeting_id TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (upload_id, idx)
)`;

// 已經建好的資料表要加欄位：ALTER TABLE 重複執行會因「欄位已存在」失敗，忽略即可。
const MIGRATIONS = [
  "ALTER TABLE jobs ADD COLUMN chain TEXT NOT NULL DEFAULT ''", // 一鍵全自動：後續步驟（lib/pipeline.ts）
  "ALTER TABLE jobs ADD COLUMN progress REAL NOT NULL DEFAULT 0", // 本機 Whisper 的進度（0～1）
];

let schemaReady: Promise<void> | null = null;

export async function getDb(): Promise<D1Database> {
  const { env } = getCloudflareContext();
  if (!env.DB) throw new Error("找不到 D1 資料庫（wrangler.jsonc 的 DB binding）");
  if (!schemaReady) {
    schemaReady = env.DB.batch(
      [SCHEMA, INDEX, OUTPUTS, JOBS, JOBS_INDEX, META, SHARES, QUESTIONS, AUDIO_PARTS].map((sql) => env.DB.prepare(sql)),
    ).then(async () => {
      for (const sql of MIGRATIONS) await env.DB.prepare(sql).run().catch(() => {});
    });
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
              OR id IN (SELECT meeting_id FROM outputs WHERE content LIKE ?1 ESCAPE '\\')
           ORDER BY created_at DESC LIMIT 200`,
        )
        .bind(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
    : db.prepare(`SELECT ${columns} FROM meetings ORDER BY created_at DESC LIMIT 200`);
  const { results } = await stmt.all<MeetingSummary>();
  return results;
}

export async function getMeeting(id: string): Promise<Meeting | null> {
  const db = await getDb();
  const [meeting, outputs] = await db.batch([
    db.prepare("SELECT * FROM meetings WHERE id = ?").bind(id),
    db
      .prepare("SELECT kind, variant, content, updated_at FROM outputs WHERE meeting_id = ? ORDER BY updated_at")
      .bind(id),
  ]);
  const row = meeting.results[0] as Omit<Meeting, "outputs"> | undefined;
  return row ? { ...row, outputs: outputs.results as MeetingOutput[] } : null;
}

export async function saveOutput(
  meetingId: string,
  kind: string,
  variant: string,
  content: string,
): Promise<MeetingOutput | null> {
  const db = await getDb();
  const exists = await db.prepare("SELECT 1 FROM meetings WHERE id = ?").bind(meetingId).first();
  if (!exists) return null;
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO outputs (meeting_id, kind, variant, content, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (meeting_id, kind, variant) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
      )
      .bind(meetingId, kind, variant, content, now),
    db.prepare("UPDATE meetings SET updated_at = ? WHERE id = ?").bind(now, meetingId),
  ]);
  return { kind, variant, content, updated_at: now };
}

export async function deleteOutput(meetingId: string, kind: string, variant: string): Promise<boolean> {
  const db = await getDb();
  const r = await db
    .prepare("DELETE FROM outputs WHERE meeting_id = ? AND kind = ? AND variant = ?")
    .bind(meetingId, kind, variant)
    .run();
  return (r.meta.changes ?? 0) > 0;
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
  const [result] = await db.batch([
    db.prepare("DELETE FROM meetings WHERE id = ?").bind(id),
    db.prepare("DELETE FROM outputs WHERE meeting_id = ?").bind(id),
    db.prepare("DELETE FROM jobs WHERE meeting_id = ?").bind(id),
    db.prepare("DELETE FROM shares WHERE meeting_id = ?").bind(id),
    db.prepare("DELETE FROM audio_parts WHERE meeting_id = ?").bind(id),
  ]);
  return (result.meta.changes ?? 0) > 0;
}
