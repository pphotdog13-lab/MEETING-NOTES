import type { Metadata } from "next";
import { notFound } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import MindMap from "@/components/MindMap";
import { formatTimestamp } from "@/lib/audio-prep";
import { outputLabel } from "@/lib/outputs";
import { getSharedMeeting } from "@/lib/shares";
import { parseTranslationVariant } from "@/lib/translate-prompt";

// 唯讀分享頁：/share/{token}。不需要通行碼；只顯示，不能修改。

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "會議紀錄（分享）",
  robots: { index: false, follow: false },
};

export default async function SharePage({ params }: PageProps<"/share/[token]">) {
  const { token } = await params;
  const m = await getSharedMeeting(token);
  if (!m) notFound();

  const base = (m.title || "meeting").replace(/[\\/:*?"<>|]/g, "_");
  const mindmap = m.outputs.find((o) => o.kind === "mindmap");
  const translations = m.outputs.filter((o) => o.kind === "translation");

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
      <p className="text-xs text-muted">唯讀分享</p>
      <h1 className="mt-1 text-2xl font-bold break-words">{m.title || "會議紀錄"}</h1>
      <p className="mt-1 text-sm text-muted">
        {m.meeting_date}
        {m.duration_seconds > 0 && ` · ${formatTimestamp(m.duration_seconds)}`}
      </p>

      {m.minutes ? (
        <section className="mt-6 rounded-xl border border-border bg-surface p-5">
          <article className="minutes">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.minutes}</ReactMarkdown>
          </article>
        </section>
      ) : (
        <p className="mt-6 text-sm text-muted">這場會議還沒有整理好的會議紀錄。</p>
      )}

      {mindmap && (
        <section className="mt-6 rounded-xl border border-border bg-surface p-5">
          <h2 className="mb-3 font-semibold">心智圖</h2>
          <MindMap markdown={mindmap.content} fileBaseName={base} />
        </section>
      )}

      {translations.map((o) => {
        const isTranscript = parseTranslationVariant(o.variant)?.source !== "minutes";
        return (
          <details key={o.variant} className="mt-6 rounded-xl border border-border bg-surface p-5">
            <summary className="cursor-pointer font-semibold">{outputLabel(o)}</summary>
            <div className="mt-3">
              {isTranscript ? (
                <pre className="font-mono text-sm leading-relaxed whitespace-pre-wrap">{o.content}</pre>
              ) : (
                <article className="minutes">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{o.content}</ReactMarkdown>
                </article>
              )}
            </div>
          </details>
        );
      })}

      {m.transcript && (
        <details className="mt-6 rounded-xl border border-border bg-surface p-5">
          <summary className="cursor-pointer font-semibold">逐字稿</summary>
          <pre className="mt-3 font-mono text-sm leading-relaxed whitespace-pre-wrap">{m.transcript}</pre>
        </details>
      )}
    </main>
  );
}
