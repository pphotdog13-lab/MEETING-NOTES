// 從會議紀錄（Markdown）抓出「待辦事項」與「下次會議」，做成 Google 日曆連結或 .ics 檔。
// 會議紀錄的格式由 lib/minutes-prompt.ts 規定：待辦是一張「事項｜負責人｜期限」表，日期寫成 YYYY-MM-DD。

export interface CalendarItem {
  kind: "todo" | "next";
  title: string;
  /** YYYY-MM-DD；抓不到日期時為 null（使用者可以自己選）。 */
  date: string | null;
  /** HH:MM；只有下次會議可能有。 */
  time: string | null;
  owner: string;
  /** 原始的期限文字，例如「下週五」「未指定」。 */
  rawWhen: string;
}

const DATE = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/;
const TIME = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;

function section(md: string, heading: string): string[] {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").trim().startsWith(heading));
  if (start === -1) return [];
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2}\s+/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out;
}

function normDate(text: string): string | null {
  const m = text.match(DATE);
  if (!m) return null;
  const [, y, mo, d] = m;
  return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.replace(/\*\*/g, "").trim());
}

export function extractCalendarItems(minutes: string): CalendarItem[] {
  const items: CalendarItem[] = [];

  const rows = section(minutes, "待辦事項").filter((l) => l.trim().startsWith("|"));
  for (const row of rows) {
    const c = cells(row);
    if (c.length < 3 || /^:?-{2,}/.test(c[0]) || c[0] === "事項") continue;
    const [task, owner, when] = c;
    if (!task || task === "無") continue;
    items.push({ kind: "todo", title: task, owner: owner || "未指定", date: normDate(when), time: null, rawWhen: when });
  }

  const next = section(minutes, "下次會議")
    .map((l) => l.replace(/^[-*]\s*/, "").trim())
    .find((l) => l && l !== "無");
  if (next) {
    const topic = next.match(/[（(]([^）)]+)[）)]/)?.[1]?.trim();
    const t = next.match(TIME);
    items.push({
      kind: "next",
      title: topic ? `下次會議：${topic}` : "下次會議",
      owner: "",
      date: normDate(next),
      time: t ? `${t[1].padStart(2, "0")}:${t[2]}` : null,
      rawWhen: next,
    });
  }
  return items;
}

/** 會議紀錄的摘要段落，放進日曆活動的說明。 */
export function summaryText(minutes: string): string {
  for (const h of ["摘要", "拜訪摘要", "一句話總結"]) {
    const s = section(minutes, h).join("\n").trim();
    if (s) return s;
  }
  return "";
}

function compact(date: string): string {
  return date.replace(/-/g, "");
}

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** 時間加一小時（跨日就到 23:59）。 */
function plusHour(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return h >= 23 ? "23:59" : `${String(h + 1).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export interface EventInput {
  title: string;
  date: string;
  time?: string | null;
  details?: string;
}

/** Google 日曆的「新增活動」連結（不用登入授權，打開後由使用者按儲存）。 */
export function googleCalendarUrl(e: EventInput): string {
  const dates = e.time
    ? `${compact(e.date)}T${e.time.replace(":", "")}00/${compact(e.date)}T${plusHour(e.time).replace(":", "")}00`
    : `${compact(e.date)}/${compact(nextDay(e.date))}`;
  const params = new URLSearchParams({ action: "TEMPLATE", text: e.title, dates });
  // 網址太長 Google 會拒絕，說明只放前 1500 字。
  if (e.details) params.set("details", e.details.length > 1500 ? `${e.details.slice(0, 1500)}…` : e.details);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function icsEscape(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** 多個活動打包成一個 .ics（Google 日曆、Apple、Outlook 都能匯入）。 */
export function buildIcs(events: EventInput[]): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//meeting-notes//zh-TW", "CALSCALE:GREGORIAN"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${crypto.randomUUID()}@meeting-notes`, `DTSTAMP:${stamp}`);
    if (e.time) {
      lines.push(
        `DTSTART:${compact(e.date)}T${e.time.replace(":", "")}00`,
        `DTEND:${compact(e.date)}T${plusHour(e.time).replace(":", "")}00`,
      );
    } else {
      lines.push(`DTSTART;VALUE=DATE:${compact(e.date)}`, `DTEND;VALUE=DATE:${compact(nextDay(e.date))}`);
    }
    lines.push(`SUMMARY:${icsEscape(e.title)}`);
    if (e.details) lines.push(`DESCRIPTION:${icsEscape(e.details)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
