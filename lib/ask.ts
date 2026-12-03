// 問會議問題：把相關會議的內容和問題一起交給 homeserver（Claude 訂閱）回答。
//
// 範圍：
// - 單場會議：會議紀錄＋完整逐字稿（還有翻譯以外的補充說明）
// - 所有會議：由新到舊放每場的會議紀錄（沒有紀錄的放逐字稿開頭），放到字數上限為止
// 回答存在 questions 表；工作完成時（lib/jobs.ts 的 completeJob）寫回答案。

import { getDb } from "./db";
import { createJob, type JobRow } from "./jobs";

export interface QuestionRow {
  id: string;
  question: string;
  meeting_id: string;
  /** 範圍說明，例如「這場會議：週會」或「最近 12 場會議」 */
  scope: string;
  answer: string;
  created_at: number;
  /** 對應工作的狀態（pending / claimed / done / error），沒有工作時是空字串 */
  status: string;
  error: string;
}

const MAX_CONTEXT_CHARS = 180_000; // 約 10 萬 token 以內，留空間給回答
const TRANSCRIPT_EXCERPT = 4_000; // 所有會議模式下，沒有會議紀錄的會議放多少逐字稿

interface MeetingForAsk {
  id: string;
  title: string;
  meeting_date: string;
  notes: string;
  transcript: string;
  minutes: string;
  created_at: string;
}

function header(m: MeetingForAsk): string {
  return `## ${m.title || "（未命名）"}（${m.meeting_date || m.created_at.slice(0, 10)}）`;
}

export async function buildAskPrompt(
  question: string,
  meetingId: string | null,
): Promise<{ prompt: string; scope: string } | null> {
  const db = await getDb();
  const cols = "id, title, meeting_date, notes, transcript, minutes, created_at";
  let blocks: string[] = [];
  let scope: string;
  if (meetingId) {
    const m = await db.prepare(`SELECT ${cols} FROM meetings WHERE id = ?`).bind(meetingId).first<MeetingForAsk>();
    if (!m) return null;
    scope = `這場會議：${m.title || "（未命名）"}`;
    blocks = [
      [
        header(m),
        m.notes.trim() && `補充說明：${m.notes.trim()}`,
        m.minutes.trim() && `### 會議紀錄\n${m.minutes.trim()}`,
        m.transcript.trim() && `### 逐字稿\n${m.transcript.trim().slice(0, MAX_CONTEXT_CHARS)}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
    ];
  } else {
    const { results } = await db
      .prepare(`SELECT ${cols} FROM meetings ORDER BY COALESCE(NULLIF(meeting_date, ''), created_at) DESC, created_at DESC LIMIT 300`)
      .all<MeetingForAsk>();
    let used = 0;
    for (const m of results) {
      const body = m.minutes.trim()
        ? m.minutes.trim()
        : m.transcript.trim()
          ? `（沒有會議紀錄，以下是逐字稿開頭）\n${m.transcript.trim().slice(0, TRANSCRIPT_EXCERPT)}`
          : "";
      if (!body) continue;
      const block = `${header(m)}\n\n${body}`;
      if (used + block.length > MAX_CONTEXT_CHARS) break;
      blocks.push(block);
      used += block.length;
    }
    if (blocks.length === 0) return null;
    scope = `最近 ${blocks.length} 場會議`;
  }

  const prompt = `你是我的會議助理。下面是我的會議資料（${scope}），請根據這些資料回答最後的問題。

規則：
- 用繁體中文（台灣用語）回答，簡潔、直接，可以用條列。
- 只根據下面的資料回答；資料裡找不到的，請直接說「會議資料裡沒有提到」，不要猜。
- 每個重點後面用括號註明出自哪一場會議，例如（週會 2026-11-20）。
- 如果問題問的是待辦、決議或時間，請盡量列出負責人與日期。
- 只輸出回答本身，不要重複問題，也不要前言。

=== 會議資料開始 ===

${blocks.join("\n\n---\n\n")}

=== 會議資料結束 ===

問題：${question}`;
  return { prompt, scope };
}

const SELECT = `SELECT q.id, q.question, q.meeting_id, q.scope, q.answer, q.created_at,
  COALESCE(j.status, '') AS status, COALESCE(j.error, '') AS error
  FROM questions q LEFT JOIN jobs j ON j.id = q.job_id`;

export async function listQuestions(): Promise<QuestionRow[]> {
  const db = await getDb();
  const { results } = await db.prepare(`${SELECT} ORDER BY q.created_at DESC LIMIT 30`).all<QuestionRow>();
  return results;
}

export async function askQuestion(question: string, meetingId: string | null): Promise<QuestionRow | null> {
  const built = await buildAskPrompt(question, meetingId);
  if (!built) return null;
  const db = await getDb();
  const id = crypto.randomUUID();
  // 工作的 meeting_id 留空（不屬於任何一場會議），variant 放問題的 id，完成時用來寫回答案。
  const job: JobRow | null = await createJob("", "ask", id, built.prompt);
  if (!job) return null;
  await db
    .prepare("INSERT INTO questions (id, question, meeting_id, scope, job_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, question, meetingId ?? "", built.scope, job.id, Date.now())
    .run();
  return db.prepare(`${SELECT} WHERE q.id = ?`).bind(id).first<QuestionRow>();
}

export async function saveAnswer(questionId: string, answer: string) {
  const db = await getDb();
  await db.prepare("UPDATE questions SET answer = ? WHERE id = ?").bind(answer, questionId).run();
}

export async function deleteQuestion(id: string): Promise<boolean> {
  const db = await getDb();
  const q = await db.prepare("SELECT job_id FROM questions WHERE id = ?").bind(id).first<{ job_id: string }>();
  if (!q) return false;
  await db.batch([
    db.prepare("DELETE FROM questions WHERE id = ?").bind(id),
    // 還在排隊的工作一起取消；已被 homeserver 領走的讓它做完（答案寫不回去也沒關係）
    db.prepare("DELETE FROM jobs WHERE id = ? AND status != 'claimed'").bind(q.job_id),
  ]);
  return true;
}
