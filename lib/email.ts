// 把會議紀錄寄給與會者：組好主旨與內文，開 Gmail 撰寫視窗或手機的郵件 App（mailto:）。
// 不經過伺服器、不需要寄信服務；信是從使用者自己的信箱寄出。

/** 網址太長時 Gmail／郵件 App 會開不起來，內文超過這個長度就截斷，改請收件人看連結。 */
export const MAX_URL_BODY = 6000;

export const RECIPIENTS_KEY = "meeting-notes:recipients";
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** 把使用者輸入的「a@x.com, b@y.com；c@z.com」或「Amy <amy@x.com>」整理成信箱清單。 */
export function parseRecipients(input: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  // 「Amy Chen <amy@x.com>」先換成信箱本身，名字裡的空白才不會被當成分隔
  const normalized = input.replace(/[^,;，；、<>\n]*<([^<>]+)>/g, " $1 ");
  for (const raw of normalized.split(/[,;，；、\s]+/)) {
    const part = raw.trim();
    if (!part) continue;
    if (EMAIL_RE.test(part)) {
      if (!valid.some((v) => v.toLowerCase() === part.toLowerCase())) valid.push(part);
    } else invalid.push(part);
  }
  return { valid, invalid };
}

/** Markdown → 純文字（信件內文用）：拿掉標題符號、粗體、程式碼框；表格改成「｜」分隔。 */
export function markdownToPlain(md: string): string {
  const out: string[] = [];
  for (const line of md.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) continue;
    if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)) continue; // 表格分隔線
    let t = line;
    if (/^\s*\|.*\|\s*$/.test(t)) {
      t = t
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim())
        .join("｜");
    }
    const h = t.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      t = h[1].length <= 2 ? `【${h[2]}】` : `■ ${h[2]}`;
    }
    t = t
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/__(.+?)__/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1（$2）")
      .replace(/^(\s*)[-*+]\s+\[( |x|X)\]\s+/, (_, sp, x) => `${sp}${x.trim() ? "☑" : "☐"} `)
      .replace(/^(\s*)[-*+]\s+/, "$1・");
    out.push(t);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export interface EmailDraft {
  subject: string;
  body: string;
  /** 內文是否因為太長被截斷 */
  truncated: boolean;
}

export function buildEmail(opts: {
  title: string;
  date: string;
  minutes: string;
  shareUrl?: string;
  greeting?: string;
  maxBody?: number;
}): EmailDraft {
  const title = opts.title.trim() || "會議紀錄";
  const subject = `【會議紀錄】${title}${opts.date ? `（${opts.date}）` : ""}`;
  const head = [opts.greeting?.trim() || "各位好，以下是這次會議的紀錄，請參考。", ""];
  if (opts.shareUrl) head.push(`線上版本（含心智圖、翻譯）：${opts.shareUrl}`, "");
  const tail = ["", "如有遺漏或需要更正，請直接回覆這封信。"];
  let content = markdownToPlain(opts.minutes);
  const max = opts.maxBody ?? Infinity;
  const fixed = [...head, ...tail].join("\n").length + 2;
  let truncated = false;
  if (fixed + content.length > max) {
    truncated = true;
    const note = opts.shareUrl ? "\n…（內容較長，完整紀錄請看上面的線上版本）" : "\n…（內容較長，以下省略）";
    content = content.slice(0, Math.max(0, max - fixed - note.length)).replace(/\n[^\n]*$/, "") + note;
  }
  return { subject, body: [...head, content, ...tail].join("\n"), truncated };
}

export function gmailComposeUrl(to: string[], subject: string, body: string): string {
  const q = new URLSearchParams({ view: "cm", fs: "1", to: to.join(","), su: subject, body });
  return `https://mail.google.com/mail/?${q.toString()}`;
}

export function mailtoUrl(to: string[], subject: string, body: string): string {
  // mailto 的參數要用 %20 而不是 +（iOS 郵件會把 + 當成字面上的加號）
  const enc = (s: string) => encodeURIComponent(s).replace(/%0A/g, "%0D%0A");
  return `mailto:${to.map(encodeURIComponent).join(",")}?subject=${enc(subject)}&body=${enc(body)}`;
}
