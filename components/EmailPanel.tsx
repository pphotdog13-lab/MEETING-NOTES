"use client";

// ✉️ 寄給與會者：開 Gmail 撰寫視窗或郵件 App，主旨、內文、收件人都填好；可附上唯讀線上版本連結。
// 信是從使用者自己的信箱寄出，網站不經手。最近用過的收件人記在這台裝置。

import { useEffect, useState } from "react";
import { copyText } from "@/components/ClaudeHandoff";
import { meetingsApi } from "@/lib/client-api";
import { buildEmail, gmailComposeUrl, mailtoUrl, MAX_URL_BODY, parseRecipients, RECIPIENTS_KEY } from "@/lib/email";

interface Props {
  passcode: string;
  meetingId: string;
  title: string;
  date: string;
  minutes: string;
  /** 為了附連結而新建了分享連結時通知（讓分享面板重新整理） */
  onShareCreated: () => void;
}

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECIPIENTS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 12) : [];
  } catch {
    return [];
  }
}

function saveRecent(list: string[]) {
  try {
    localStorage.setItem(RECIPIENTS_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {
    /* 無痕模式等情況存不了，沒關係 */
  }
}

export default function EmailPanel({ passcode, meetingId, title, date, minutes, onShareCreated }: Props) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const [withLink, setWithLink] = useState(true);
  const [shareUrl, setShareUrl] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage 只能在瀏覽器端讀
    setRecent(readRecent());
    let cancelled = false;
    meetingsApi
      .getShare(passcode, meetingId)
      .then((s) => !cancelled && setShareUrl(s ? `${window.location.origin}/share/${s.token}` : ""))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, passcode, meetingId]);

  const { valid, invalid } = parseRecipients(to);
  const fullDraft = buildEmail({ title, date, minutes, shareUrl: withLink ? shareUrl || "（寄出時建立）" : "" });
  const willTruncate = buildEmail({ title, date, minutes, shareUrl: withLink ? shareUrl : "", maxBody: MAX_URL_BODY }).truncated;

  function addRecipient(addr: string) {
    if (valid.some((v) => v.toLowerCase() === addr.toLowerCase())) return;
    setTo((t) => (t.trim() ? `${t.trim().replace(/[,，]$/, "")}, ${addr}` : addr));
  }

  async function ensureLink(): Promise<string> {
    if (!withLink) return "";
    if (shareUrl) return shareUrl;
    const s = await meetingsApi.share(passcode, meetingId, false);
    const url = `${window.location.origin}/share/${s.token}`;
    setShareUrl(url);
    onShareCreated();
    return url;
  }

  async function send(via: "gmail" | "mail") {
    setError("");
    setMessage("");
    if (invalid.length) {
      setError(`這些看起來不是信箱：${invalid.join("、")}`);
      return;
    }
    // Gmail 開新分頁：先在點擊當下開好視窗，等連結建好再導過去（否則會被擋彈出視窗）
    const win = via === "gmail" ? window.open("", "_blank") : null;
    try {
      const link = await ensureLink();
      const draft = buildEmail({ title, date, minutes, shareUrl: link, maxBody: MAX_URL_BODY });
      const url = via === "gmail" ? gmailComposeUrl(valid, draft.subject, draft.body) : mailtoUrl(valid, draft.subject, draft.body);
      if (win) win.location.href = url;
      else window.location.assign(url);
      if (valid.length) {
        const merged = [...valid, ...readRecent().filter((r) => !valid.some((v) => v.toLowerCase() === r.toLowerCase()))];
        saveRecent(merged);
        setRecent(merged.slice(0, 12));
      }
      setMessage(
        draft.truncated
          ? "已開啟撰寫視窗。內容較長，信裡只放了前面一部分；要放全文可以按「複製全文」再貼進信裡。"
          : "已開啟撰寫視窗，確認後按寄出。",
      );
    } catch (err) {
      win?.close();
      setError((err as Error).message);
    }
  }

  async function copyBody() {
    setError("");
    const link = await ensureLink().catch(() => "");
    const draft = buildEmail({ title, date, minutes, shareUrl: link });
    if (await copyText(`${draft.subject}\n\n${draft.body}`)) setMessage("已複製主旨與全文，可以貼到任何郵件或 LINE。");
    else setError("複製失敗");
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="rounded-md border border-border px-3 py-1.5 text-sm">
        ✉️ 寄給與會者
      </button>
    );
  }

  return (
    <div className="w-full space-y-2 rounded-lg border border-border p-3 text-sm">
      <div className="flex items-center justify-between">
        <span className="font-medium">✉️ 寄會議紀錄給與會者</span>
        <button onClick={() => setOpen(false)} aria-label="關閉" className="px-1 text-muted">
          ×
        </button>
      </div>
      <input
        value={to}
        onChange={(e) => setTo(e.target.value)}
        placeholder="收件人信箱，用逗號分隔（可以留空，到信裡再填）"
        aria-label="收件人"
        inputMode="email"
        className="w-full rounded-md border border-border bg-background px-3 py-1.5"
      />
      {recent.length > 0 && (
        <div className="flex flex-wrap gap-1 text-xs">
          <span className="text-muted">最近：</span>
          {recent.map((r) => (
            <button key={r} onClick={() => addRecipient(r)} className="rounded-full border border-border px-2 py-0.5">
              + {r}
            </button>
          ))}
        </div>
      )}
      <label className="flex items-center gap-1 text-xs">
        <input type="checkbox" checked={withLink} onChange={(e) => setWithLink(e.target.checked)} />
        附上唯讀線上版本連結（看得到會議紀錄、心智圖、翻譯；{shareUrl ? "用目前的分享連結" : "會建立分享連結"}）
      </label>
      <div className="flex flex-wrap gap-2">
        <button onClick={() => void send("gmail")} className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-fg">
          用 Gmail 寄
        </button>
        <button onClick={() => void send("mail")} className="rounded-md border border-border px-3 py-1.5">
          用郵件 App 寄
        </button>
        <button onClick={() => void copyBody()} className="rounded-md border border-border px-3 py-1.5">
          複製全文
        </button>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted">預覽信件{willTruncate ? "（內容較長，信裡會截斷）" : ""}</summary>
        <pre className="mt-1 max-h-60 overflow-auto rounded bg-background p-2 whitespace-pre-wrap">
          {`主旨：${fullDraft.subject}\n\n${fullDraft.body}`}
        </pre>
      </details>
      <p className="text-xs text-muted">要附 Word 檔的話，先按會議紀錄上方的「下載 Word」，再在信裡加附件。</p>
      {message && <p className="text-xs text-accent">{message}</p>}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
