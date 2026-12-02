// 唯讀分享連結：/share/{token}，拿到網址的人不用通行碼就能看這場會議的紀錄。
// token 是 32 個隨機位元組（無法猜到）；停止分享就刪掉 token，舊網址立刻失效。

import { getDb, getMeeting, type Meeting } from "./db";

export interface ShareInfo {
  token: string;
  include_transcript: number;
  created_at: string;
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function getShare(meetingId: string): Promise<ShareInfo | null> {
  const db = await getDb();
  return db
    .prepare("SELECT token, include_transcript, created_at FROM shares WHERE meeting_id = ?")
    .bind(meetingId)
    .first<ShareInfo>();
}

/** 建立分享連結；已經有就更新「是否包含逐字稿」，網址不變。 */
export async function upsertShare(meetingId: string, includeTranscript: boolean): Promise<ShareInfo | null> {
  const db = await getDb();
  const exists = await db.prepare("SELECT 1 FROM meetings WHERE id = ?").bind(meetingId).first();
  if (!exists) return null;
  await db
    .prepare(
      `INSERT INTO shares (token, meeting_id, include_transcript, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (meeting_id) DO UPDATE SET include_transcript = excluded.include_transcript`,
    )
    .bind(newToken(), meetingId, includeTranscript ? 1 : 0, new Date().toISOString())
    .run();
  return getShare(meetingId);
}

export async function deleteShare(meetingId: string): Promise<void> {
  const db = await getDb();
  await db.prepare("DELETE FROM shares WHERE meeting_id = ?").bind(meetingId).run();
}

/** 公開頁面用：用 token 找會議；沒有包含逐字稿時把逐字稿和逐字稿翻譯拿掉。 */
export async function getSharedMeeting(token: string): Promise<Meeting | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const db = await getDb();
  const share = await db
    .prepare("SELECT meeting_id, include_transcript FROM shares WHERE token = ?")
    .bind(token)
    .first<{ meeting_id: string; include_transcript: number }>();
  if (!share) return null;
  const meeting = await getMeeting(share.meeting_id);
  if (!meeting) return null;
  if (share.include_transcript) return meeting;
  return {
    ...meeting,
    transcript: "",
    outputs: meeting.outputs.filter((o) => !(o.kind === "translation" && o.variant.endsWith(":transcript"))),
  };
}
