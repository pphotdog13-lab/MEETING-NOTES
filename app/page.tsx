"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import AskPanel from "@/components/AskPanel";
import CalendarPanel from "@/components/CalendarPanel";
import EmailPanel from "@/components/EmailPanel";
import GlossaryPanel from "@/components/GlossaryPanel";
import ClaudeHandoff, { copyText, type HandoffTask } from "@/components/ClaudeHandoff";
import DevicePanel from "@/components/DevicePanel";
import HistoryPanel from "@/components/HistoryPanel";
import JobList, { HomeserverStatus } from "@/components/JobList";
import MindMap from "@/components/MindMap";
import PipelinePanel, {
  DEFAULT_PIPELINE_SETTINGS,
  parsePipelineSettings,
  PIPELINE_KEY,
  pipelineHasSteps,
  type PipelineSettings,
} from "@/components/PipelinePanel";
import SharePanel from "@/components/SharePanel";
import RecorderPanel from "@/components/RecorderPanel";
import SpeakerNames, { speakerLabels } from "@/components/SpeakerNames";
import TranscriptEditor from "@/components/TranscriptEditor";
import { audioForDiarize, encodeWav, formatTimestamp, prepareAudio, staleBuildError } from "@/lib/audio-prep";
import {
  apiError, isRetryableStatus,
  meetingsApi,
  type HomeserverConfig,
  type JobKind,
  type JobRow,
  type Meeting,
  type MeetingInput,
  type MeetingOutput,
} from "@/lib/client-api";
import { glossaryForClaude, parseGlossary } from "@/lib/glossary";
import { applyMarks } from "@/lib/highlights";
import { LIVE_CHUNK_KEY, LIVE_CHUNK_OPTIONS, DEFAULT_LIVE_CHUNK_SECONDS, parseLiveChunkSeconds } from "@/lib/live-chunker";
import { buildMindmapPrompt } from "@/lib/mindmap-prompt";
import { buildMinutesPrompt, MINUTES_TEMPLATES, type MinutesTemplate } from "@/lib/minutes-prompt";
import { outputLabel } from "@/lib/outputs";
import { buildProofreadPrompt } from "@/lib/proofread-prompt";
import { saveBlob, saveText } from "@/lib/download";
import { openPrintView } from "@/lib/print";
import {
  buildTranslatePrompt,
  parseTranslationVariant,
  TRANSLATE_LANGUAGES,
  TRANSLATE_SOURCES,
  translationLabel,
  translationVariant,
  type TranslateLanguage,
  type TranslateSource,
} from "@/lib/translate-prompt";

type Stage = "idle" | "preparing" | "uploading" | "transcribing" | "recording" | "transcribed" | "done";
type InputMode = "upload" | "record" | "device";
type Engine = "whisper" | "nova3" | "home";
type SaveState = "none" | "saving" | "saved" | "error";

interface Segment {
  start: number;
  end: number;
  text: string;
}

const PASSCODE_KEY = "meeting-notes:passcode";
const ENGINE_KEY = "meeting-notes:engine";
const TEMPLATE_KEY = "meeting-notes:template";
const AUTOSAVE_MS = 1200;

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 無痕模式等情況存不了就算了 */
  }
}

function todayString(): string {
  const d = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 錄音筆檔名像 call_2026-12-01_09-41-32.opus，從裡面抓日期。 */
function dateFromFileName(name: string): string | null {
  // call_2026-12-01_09-41-32.opus、20261201-094437.opus（錄音筆藍牙清單裡的檔名）
  const m = name.match(/(20\d{2})[-_]?(0[1-9]|1[0-2])[-_]?(0[1-9]|[12]\d|3[01])(?=\D|$|\d{6}(?!\d))/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** 會議紀錄第一行的 "# 標題"。 */
function titleFromMinutes(md: string): string | null {
  const m = md.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

function nowLabel(): string {
  const d = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `錄音 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function download(filename: string, text: string, type = "text/markdown") {
  saveText(text, filename, type);
}

/** 在瀏覽器把音檔轉成 base64（用內建的 FileReader，很快），伺服器就不用花 CPU 編碼。 */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("讀取音訊失敗"));
    reader.readAsDataURL(blob);
  });
}

export default function Home() {
  const [passcode, setPasscode] = useState("");
  const [language, setLanguage] = useState("zh");
  const [file, setFile] = useState<File | null>(null);
  const [fileName, setFileName] = useState("");
  const [duration, setDuration] = useState(0);
  const [date, setDate] = useState(todayString);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [stage, setStage] = useState<Stage>("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0, seconds: 0 });
  const [transcript, setTranscript] = useState("");
  const [minutes, setMinutes] = useState("");
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("none");
  const [historyKey, setHistoryKey] = useState(0);
  const [handoff, setHandoff] = useState<HandoffTask | null>(null);
  const [outputs, setOutputs] = useState<MeetingOutput[]>([]);
  // 結果區顯示哪一個分頁："minutes" 或 "translation:<variant>"
  const [activeTab, setActiveTab] = useState("minutes");
  const [translateLang, setTranslateLang] = useState<TranslateLanguage>("en");
  const [translateSource, setTranslateSource] = useState<TranslateSource>("transcript");
  const [template, setTemplate] = useState<MinutesTemplate>("general");
  const [homeserver, setHomeserver] = useState<HomeserverConfig>({
    enabled: false,
    lastSeenAt: null,
    whisperLastSeenAt: null,
  });
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [clock, setClock] = useState(() => Date.now());
  const [mode, setMode] = useState<InputMode>("upload");
  const [livePending, setLivePending] = useState(0);
  const [fromHistory, setFromHistory] = useState(false);
  const [recorderKey, setRecorderKey] = useState(0);
  const [engine, setEngine] = useState<Engine>("whisper");
  // 整場錄音（上傳的檔案或剛錄好的錄音），用來整檔送去標註說話者。
  const [fullAudio, setFullAudio] = useState<Blob | null>(null);
  const [pipeline, setPipeline] = useState<PipelineSettings>(DEFAULT_PIPELINE_SETTINGS);
  const [liveChunk, setLiveChunk] = useState(DEFAULT_LIVE_CHUNK_SECONDS);
  const [shareKey, setShareKey] = useState(0);
  // 📚 常用詞庫（原文）；給 Claude 的說明由它算出來
  const [glossaryText, setGlossaryText] = useState("");
  const glossary = glossaryForClaude(parseGlossary(glossaryText));
  const jobsRef = useRef<JobRow[]>([]);
  const loadResultsRef = useRef<((id: string, finished: JobRow[]) => Promise<void>) | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const minutesRef = useRef<HTMLElement>(null);
  const pendingSave = useRef<MeetingInput>({});
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 目前會議的 id。錄音時的非同步流程會讀到舊的 state，所以另外用 ref 保存最新值。
  const idRef = useRef<string | null>(null);
  // 邊錄邊辨識：一段一段排隊送出。
  // marks：錄音時按「⭐ 標記這一刻」的時間點（秒），辨識完會標到對應的那一行。
  const live = useRef({ queue: Promise.resolve(), lines: [] as string[], context: "", duration: 0, marks: [] as number[] });

  useEffect(() => {
    const stored = readStored(PASSCODE_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage 只能在瀏覽器端讀
    if (stored) setPasscode(stored);
    const storedEngine = readStored(ENGINE_KEY);
    if (storedEngine === "nova3" || storedEngine === "home") setEngine(storedEngine);
    const storedTemplate = readStored(TEMPLATE_KEY);
    if (MINUTES_TEMPLATES.some((t) => t.id === storedTemplate)) setTemplate(storedTemplate as MinutesTemplate);
    const storedPipeline = readStored(PIPELINE_KEY);
    if (storedPipeline) setPipeline(parsePipelineSettings(storedPipeline));
    const storedChunk = readStored(LIVE_CHUNK_KEY);
    if (storedChunk) setLiveChunk(parseLiveChunkSeconds(storedChunk));
  }, []);

  // 給「幾分鐘前／後」之類的顯示用的時間，每 15 秒更新。
  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  // homeserver（claude-proxy）自動處理是否可用、是否在線；每分鐘更新一次。
  useEffect(() => {
    if (!passcode) return;
    let cancelled = false;
    const load = () =>
      meetingsApi
        .config(passcode)
        .then((c) => !cancelled && setHomeserver(c.homeserver))
        .catch(() => {});
    load();
    meetingsApi
      .getGlossary(passcode)
      .then((t) => !cancelled && setGlossaryText(t))
      .catch(() => {});
    const t = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [passcode]);

  // 這場會議有工作在排隊或處理中，就每 5 秒查一次；有工作完成就把結果載進畫面。
  const activeJobs = jobs.some((j) => j.status === "pending" || j.status === "claimed");
  useEffect(() => {
    if (!currentId || !passcode) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const latest = await meetingsApi.listJobs(passcode, currentId);
        if (cancelled || idRef.current !== currentId) return;
        // 一鍵全自動時，伺服器會在兩次查詢之間自己排下一步，那種工作 prev 裡還沒有；
        // prev 是空的（剛打開這筆紀錄）時不算，免得把舊的結果當成新完成的。
        const prev = jobsRef.current;
        const finishedNow =
          prev.length === 0
            ? []
            : latest.filter((j) => j.status === "done" && !prev.some((p) => p.id === j.id && p.status === "done"));
        jobsRef.current = latest;
        setJobs(latest);
        if (finishedNow.length > 0) void loadResultsRef.current?.(currentId, finishedNow);
      } catch {
        /* 下次再試 */
      }
    };
    void poll();
    if (!activeJobs) return () => void (cancelled = true);
    const t = setInterval(poll, 5000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [currentId, passcode, activeJobs]);
  useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);

  const busy =
    stage === "preparing" || stage === "uploading" || stage === "transcribing" || stage === "recording";

  function setMeetingId(id: string | null) {
    idRef.current = id;
    setCurrentId(id);
  }

  // ---- 儲存 ----

  const flushSave = useCallback(
    async (id: string) => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = null;
      const fields = pendingSave.current;
      pendingSave.current = {};
      if (Object.keys(fields).length === 0) return;
      setSaveState("saving");
      try {
        await meetingsApi.update(passcode, id, fields);
        setSaveState("saved");
        setHistoryKey((k) => k + 1);
      } catch {
        pendingSave.current = { ...fields, ...pendingSave.current };
        setSaveState("error");
      }
    },
    [passcode],
  );

  /** 使用者編輯欄位時呼叫：已經存過的會議會在停手一下後自動存檔。 */
  function scheduleSave(fields: MeetingInput) {
    const id = idRef.current;
    if (!id) return;
    pendingSave.current = { ...pendingSave.current, ...fields };
    setSaveState("saving");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flushSave(id), AUTOSAVE_MS);
  }

  /** 第一次存（新增）或整筆更新。 */
  async function saveNow(fields: MeetingInput): Promise<string | null> {
    setSaveState("saving");
    try {
      let id = idRef.current;
      if (id) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        const merged = { ...pendingSave.current, ...fields };
        pendingSave.current = {};
        await meetingsApi.update(passcode, id, merged);
      } else {
        const created = await meetingsApi.create(passcode, fields);
        id = created.id;
        setMeetingId(id);
      }
      setSaveState("saved");
      setHistoryKey((k) => k + 1);
      return id;
    } catch (err) {
      setSaveState("error");
      setError(`存檔失敗：${(err as Error).message}`);
      return null;
    }
  }

  // ---- 切換會議 ----

  function resetMeeting() {
    if (currentId && Object.keys(pendingSave.current).length > 0) void flushSave(currentId);
    abortRef.current?.abort();
    setFile(null);
    setFileName("");
    setDuration(0);
    setDate(todayString());
    setTitle("");
    setNotes("");
    setTranscript("");
    setMinutes("");
    setError("");
    setStage("idle");
    setMeetingId(null);
    setSaveState("none");
    setFromHistory(false);
    setFullAudio(null);
    setHandoff(null);
    setOutputs([]);
    setActiveTab("minutes");
    setJobs([]);
    if (inputRef.current) inputRef.current.value = "";
  }

  /** 「＋ 新會議」：清空畫面，錄音元件也重來。 */
  function startNewMeeting() {
    if (busy) return;
    resetMeeting();
    setRecorderKey((k) => k + 1);
  }


  async function openMeeting(id: string) {
    if (busy || id === currentId) return;
    if (currentId && Object.keys(pendingSave.current).length > 0) await flushSave(currentId);
    try {
      const m: Meeting = await meetingsApi.get(passcode, id);
      setFile(null);
      if (inputRef.current) inputRef.current.value = "";
      setMeetingId(m.id);
      setFromHistory(true);
      setFullAudio(null);
      setFileName(m.file_name);
      setDuration(m.duration_seconds);
      setDate(m.meeting_date || todayString());
      setTitle(m.title);
      setNotes(m.notes);
      setLanguage(m.language || "zh");
      setTranscript(m.transcript);
      setMinutes(m.minutes);
      setOutputs(m.outputs ?? []);
      setJobs([]);
      setActiveTab(m.minutes || !m.outputs?.length ? "minutes" : `${m.outputs[0].kind}:${m.outputs[0].variant}`);
      setError("");
      setStage(m.minutes ? "done" : m.transcript ? "transcribed" : "idle");
      setSaveState("saved");
      setHandoff(null);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const pickFile = useCallback(
    (f: File | undefined) => {
      if (!f) return;
      resetMeeting();
      setFile(f);
      setFullAudio(f);
      setFileName(f.name);
      setTitle(f.name.replace(/\.[^.]+$/, ""));
      const d = dateFromFileName(f.name);
      if (d) setDate(d);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resetMeeting 每次 render 都是新的，但行為不依賴 props
    [currentId],
  );

  // ---- 轉逐字稿 ----

  /** 送一段 WAV 去辨識，回傳加上時間戳的逐字稿行。 */
  async function sendChunk(
    wav: Blob,
    startSeconds: number,
    context: string,
    signal?: AbortSignal,
  ): Promise<{ lines: string[]; text: string }> {
    const form = new FormData();
    form.append("audio_b64", await blobToBase64(wav));
    form.append("language", language);
    form.append("context", context);
    form.append("vocab", notes);
    form.append("offset", String(startSeconds));
    // Workers AI 偶爾會忙碌或逾時（502／503）：同一段自動重試，最多 3 次
    let res: Response;
    for (let attempt = 0; ; attempt++) {
      res = await fetch("/api/transcribe", {
        method: "POST",
        headers: { "x-passcode": passcode },
        body: form,
        signal,
      });
      if (res.ok || !isRetryableStatus(res.status) || attempt >= 3) break;
      await new Promise((r) => setTimeout(r, [2000, 5000, 10000][attempt]));
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    }
    if (!res.ok) throw new Error(await apiError(res));
    const data = (await res.json()) as { text: string; segments: Segment[] };
    const lines =
      data.segments.length > 0
        ? data.segments.map((s) => `[${formatTimestamp(s.start)}] ${s.text}`)
        : data.text
          ? [`[${formatTimestamp(startSeconds)}] ${data.text}`]
          : [];
    return { lines, text: data.text };
  }

  /** f：直接指定檔案（例如從錄音筆下載的），不用等 setFile 生效。 */
  async function transcribe(f?: File) {
    const src = f ?? file;
    if (!src) return;
    const srcTitle = f ? f.name.replace(/\.[^.]+$/, "") : title || src.name.replace(/\.[^.]+$/, "");
    const srcDate = f ? (dateFromFileName(f.name) ?? date) : date;
    if (engine === "nova3") {
      await diarize(src, src.name, { title: srcTitle, date: srcDate });
      return;
    }
    if (engine === "home" && homeserver.enabled) {
      await homeTranscribe(src, srcTitle, srcDate);
      return;
    }
    setError("");
    setMinutes("");
    setTranscript("");
    const abort = new AbortController();
    abortRef.current = abort;
    const lines: string[] = [];
    let total = 0;
    try {
      setStage("preparing");
      const prepared = await prepareAudio(src);
      total = prepared.durationSeconds;
      setDuration(total);
      setProgress({ done: 0, total: prepared.chunkCount, seconds: total });
      setStage("transcribing");

      let context = "";
      for await (const chunk of prepared.chunks()) {
        const result = await sendChunk(chunk.wav, chunk.startSeconds, context, abort.signal);
        lines.push(...result.lines);
        context = result.text || context;
        setTranscript(lines.join("\n"));
        setProgress((p) => ({ ...p, done: chunk.index + 1 }));
      }
      if (lines.length === 0) throw new Error("沒有辨識到任何語音內容。");
      setStage("transcribed");
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError((err as Error).message);
      setStage(lines.length > 0 ? "transcribed" : "idle");
    } finally {
      abortRef.current = null;
    }

    // 有內容就存進歷史紀錄（中途停止的也存，免得白跑）。
    if (lines.length > 0) {
      await saveNow({
        title: srcTitle,
        meeting_date: srcDate,
        file_name: src.name,
        duration_seconds: total,
        language,
        notes,
        transcript: lines.join("\n"),
        minutes: "",
      });
      await autoPipeline();
    }
  }

  /**
   * 交給 homeserver 的本機 Whisper：錄音檔切 1 MB 上傳 → 排工作 → homeserver 辨識完自動出現。
   * 有勾「轉完逐字稿後自動執行」的話，一鍵全自動會接在後面（由伺服器串接，網頁關掉也會做）。
   */
  async function homeTranscribe(src: File, srcTitle: string, srcDate: string) {
    setError("");
    setMinutes("");
    setTranscript("");
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      setStage("preparing");
      const id = await saveNow({
        title: srcTitle,
        meeting_date: srcDate,
        file_name: src.name,
        language,
        notes,
        transcript: "",
        minutes: "",
      });
      if (!id) throw new Error("存檔失敗，沒辦法上傳");
      // 錄音筆的原始 Opus 先包成 Ogg（homeserver 的 ffmpeg 才讀得懂）；其他格式照原檔上傳。
      const audio = await audioForDiarize(src, src.name);
      const fileName = audio.type === "audio/ogg" && !/\.ogg$/i.test(src.name) ? `${src.name.replace(/\.[^.]+$/, "")}.ogg` : src.name;
      const PART = 1024 * 1024;
      const parts = Math.ceil(audio.size / PART);
      if (audio.size > 150 * PART) throw new Error("檔案超過 150 MB，請改用 Whisper（Workers AI）");
      const uploadId = crypto.randomUUID();
      setStage("uploading");
      setProgress({ done: 0, total: parts, seconds: 0 });
      for (let i = 0; i < parts; i++) {
        if (abort.signal.aborted) throw new DOMException("aborted", "AbortError");
        await meetingsApi.uploadAudioPart(passcode, id, uploadId, i, audio.slice(i * PART, (i + 1) * PART));
        setProgress((p) => ({ ...p, done: i + 1 }));
      }
      const auto = pipeline.auto && pipelineHasSteps(pipeline);
      const job = await meetingsApi.startHomeTranscribe(passcode, id, {
        uploadId,
        parts,
        size: audio.size,
        fileName,
        mime: audio.type,
        language,
        pipeline: auto
          ? { proofread: pipeline.proofread, speakers: pipeline.speakers, minutes: pipeline.minutes, template, translateLang: pipeline.translateLang, mindmap: pipeline.mindmap }
          : null,
      });
      setJobs((list) => [job, ...list.filter((j) => j.id !== job.id)]);
      setStage("idle");
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError((err as Error).message);
      setStage("idle");
    } finally {
      abortRef.current = null;
    }
  }

  /** 從錄音筆用藍牙下載的檔案：當成新的上傳檔案，直接開始轉逐字稿。 */
  function onDeviceFile(f: File) {
    pickFile(f);
    void transcribe(f);
  }

  // ---- 說話者標註（Nova-3，整檔一次送） ----

  async function diarize(audio: Blob, sourceName: string, meta?: { title: string; date: string }) {
    setError("");
    setMinutes("");
    setStage("transcribing");
    setProgress({ done: 0, total: 0, seconds: 0 });
    const abort = new AbortController();
    abortRef.current = abort;
    let lines: string[] = [];
    try {
      const body = await audioForDiarize(audio, sourceName);
      const send = () =>
        fetch(`/api/diarize?language=${encodeURIComponent(language)}`, {
          method: "POST",
          headers: { "x-passcode": passcode, "content-type": body.type },
          body,
          signal: abort.signal,
        });
      let res = await send();
      if (!res.ok && isRetryableStatus(res.status)) {
        // 暫時性錯誤：等一下再試一次
        await new Promise((r) => setTimeout(r, 4000));
        res = await send();
      }
      if (!res.ok) throw new Error(await apiError(res));
      const data = (await res.json()) as {
        segments: { start: number; end: number; speaker: number | null; text: string }[];
      };
      lines = data.segments.map(
        (s) => `[${formatTimestamp(s.start)}] ${s.speaker === null ? "" : `說話者 ${s.speaker + 1}：`}${s.text}`,
      );
      const end = data.segments.reduce((m, s) => Math.max(m, s.end), 0);
      if (end > duration) setDuration(end);
      setTranscript(lines.join("\n"));
      setStage("transcribed");
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError((err as Error).message);
      setStage(transcript ? "transcribed" : "idle");
    } finally {
      abortRef.current = null;
    }
    if (lines.length > 0) {
      await saveNow({
        title: meta?.title ?? (title || sourceName.replace(/\.[^.]+$/, "")),
        meeting_date: meta?.date ?? date,
        file_name: meta ? sourceName : (file?.name ?? fileName),
        language,
        notes,
        transcript: lines.join("\n"),
        minutes: "",
      });
      await autoPipeline();
    }
  }

  async function addSpeakers() {
    if (!fullAudio) return;
    if (transcript && !confirm("會用 Nova-3 重新辨識整場錄音，取代目前的逐字稿（包含你手動改過的地方）。要繼續嗎？")) return;
    await diarize(fullAudio, file?.name ?? fileName ?? "recording");
  }

  // ---- 直接錄音（邊錄邊辨識） ----

  function onRecordStart() {
    resetMeeting();
    live.current = { queue: Promise.resolve(), lines: [], context: "", duration: 0, marks: [] };
    setTitle(nowLabel());
    setStage("recording");
  }

  function onRecordChunk(pcm: Float32Array, startSeconds: number) {
    const L = live.current;
    const wav = encodeWav(pcm);
    L.duration = Math.max(L.duration, startSeconds + pcm.length / 16000);
    setLivePending((n) => n + 1);
    L.queue = L.queue.then(async () => {
      try {
        let result: { lines: string[]; text: string } | null = null;
        for (let attempt = 0; attempt < 2 && !result; attempt++) {
          try {
            result = await sendChunk(wav, startSeconds, L.context);
          } catch (err) {
            if (attempt === 1) throw err;
          }
        }
        if (!result || result.lines.length === 0) return;
        const chunkEnd = startSeconds + pcm.length / 16000;
        const marked = applyMarks(result.lines, L.marks, chunkEnd);
        L.marks = marked.remaining;
        L.lines.push(...marked.lines);
        L.context = result.text || L.context;
        const text = L.lines.join("\n");
        setTranscript(text);
        setDuration(L.duration);
        // 每段辨識完就存檔，萬一瀏覽器當掉也不會整場不見。
        await saveNow({
          title: title || nowLabel(),
          meeting_date: date,
          file_name: "",
          duration_seconds: L.duration,
          language,
          notes,
          transcript: text,
        });
      } catch (err) {
        setError(`第 ${formatTimestamp(startSeconds)} 起的這段辨識失敗：${(err as Error).message}`);
      } finally {
        setLivePending((n) => n - 1);
      }
    });
  }

  function onRecordMark(seconds: number) {
    live.current.marks.push(seconds);
  }

  async function onRecordStop(durationSeconds: number, recording: Blob | null) {
    setFullAudio(recording);
    const L = live.current;
    L.duration = durationSeconds;
    setDuration(durationSeconds);
    await L.queue; // 等最後幾段辨識完
    if (L.marks.length > 0 && L.lines.length > 0) {
      // 最後一段沒辨識到字、或標記落在結尾之後：標到最後一行。
      L.lines = applyMarks(L.lines, L.marks.map(() => durationSeconds), durationSeconds).lines;
      L.marks = [];
      setTranscript(L.lines.join("\n"));
      if (idRef.current) await saveNow({ transcript: L.lines.join("\n") });
    }
    if (L.lines.length > 0) {
      setStage("transcribed");
      if (idRef.current) {
        await saveNow({ duration_seconds: durationSeconds });
        await autoPipeline();
      }
    } else {
      setStage("idle");
      setError((e) => e || "沒有辨識到任何語音內容。");
    }
  }

  // ---- 會議紀錄 ----

  /** 存會議紀錄；標題還是預設檔名時，改用紀錄裡的 "# 標題"。 */
  async function saveMinutes(text: string) {
    const defaultTitle = fileName.replace(/\.[^.]+$/, "");
    const newTitle = !title || title === defaultTitle ? (titleFromMinutes(text) ?? title) : title;
    setTitle(newTitle);
    await saveNow({ minutes: text, title: newTitle, transcript, notes, meeting_date: date });
  }

  // ---- 交給 Claude（訂閱）：複製到 claude.ai，再把結果貼回來 ----

  async function startMinutesHandoff() {
    const prompt = buildMinutesPrompt({ transcript, date, notes, glossary, template });
    const copied = await copyText(prompt);
    setHandoff({
      key: "minutes",
      title: `交給 Claude 整理會議紀錄（${MINUTES_TEMPLATES.find((t) => t.id === template)?.label}）`,
      prompt,
      copied,
      saveLabel: "儲存會議紀錄",
      placeholder: "把 Claude 產生的會議紀錄貼在這裡",
    });
  }

  async function startTranslateHandoff(lang = translateLang, source = translateSource) {
    const text = source === "minutes" ? minutes : transcript;
    if (!text.trim()) return;
    const variant = translationVariant(lang, source);
    const prompt = buildTranslatePrompt({ lang, source, text });
    const copied = await copyText(prompt);
    setHandoff({
      key: `translation:${variant}`,
      title: `交給 Claude 翻譯（${translationLabel(variant)}）`,
      prompt,
      copied,
      saveLabel: "儲存翻譯",
      placeholder: "把 Claude 翻譯好的內容貼在這裡",
    });
  }

  async function startMindmapHandoff() {
    const prompt = buildMindmapPrompt({ title, transcript, minutes });
    const copied = await copyText(prompt);
    setHandoff({
      key: "mindmap:",
      title: "交給 Claude 產生心智圖",
      prompt,
      copied,
      saveLabel: "儲存心智圖",
      placeholder: "把 Claude 產生的大綱（# 開頭的那一整段）貼在這裡",
    });
  }

  async function startProofreadHandoff() {
    const prompt = buildProofreadPrompt({ transcript, notes, glossary, speakers: pipeline.speakers });
    const copied = await copyText(prompt);
    setHandoff({
      key: "proofread:",
      title: "交給 Claude 校正逐字稿",
      prompt,
      copied,
      saveLabel: "用校正後的版本取代逐字稿",
      placeholder: "把 Claude 校正好的逐字稿貼在這裡",
    });
  }

  /** 用校正後的逐字稿取代目前的；第一次校正前先把原本的存成「校正前的逐字稿」。 */
  async function applyProofread(text: string) {
    const id = idRef.current ?? (await saveNow({ title, meeting_date: date, notes, transcript, language }));
    if (!id) return;
    try {
      if (!outputs.some((o) => o.kind === "original") && transcript.trim()) {
        const original = await meetingsApi.saveOutput(passcode, id, "original", "", transcript);
        setOutputs((list) => [...list, original]);
      }
      setTranscript(text);
      await saveNow({ transcript: text });
    } catch (err) {
      setError(`存檔失敗：${(err as Error).message}`);
    }
  }

  async function saveHandoff(text: string) {
    if (!handoff || !text) return;
    setError("");
    if (handoff.key === "proofread:") {
      setHandoff(null);
      await applyProofread(text);
      return;
    }
    if (handoff.key === "minutes") {
      setMinutes(text);
      setStage("done");
      setActiveTab("minutes");
      setHandoff(null);
      await saveMinutes(text);
      return;
    }
    const [kind, variant] = [handoff.key.split(":")[0], handoff.key.slice(handoff.key.indexOf(":") + 1)];
    // 翻譯要掛在一筆會議底下；理論上轉完逐字稿就存過了，保險起見沒有 id 就先存。
    const id = idRef.current ?? (await saveNow({ title, meeting_date: date, notes, transcript, language }));
    if (!id) return;
    try {
      const output = await meetingsApi.saveOutput(passcode, id, kind, variant, text);
      setOutputs((list) => [...list.filter((o) => !(o.kind === kind && o.variant === variant)), output]);
      setActiveTab(handoff.key);
      setHandoff(null);
      setHistoryKey((k) => k + 1);
    } catch (err) {
      setError(`存檔失敗：${(err as Error).message}`);
    }
  }

  // ---- 交給 homeserver（claude-proxy，用 Claude 訂閱自動處理） ----

  async function startJob(kind: JobKind, variant: string, prompt: string) {
    setError("");
    const id = idRef.current ?? (await saveNow({ title, meeting_date: date, notes, transcript, language }));
    if (!id) return;
    try {
      const job = await meetingsApi.createJob(passcode, id, kind, variant, prompt);
      setJobs((list) => [job, ...list.filter((j) => j.id !== job.id)]);
    } catch (err) {
      setError(`排入 homeserver 失敗：${(err as Error).message}`);
    }
  }

  function startMinutesJob() {
    void startJob("minutes", "", buildMinutesPrompt({ transcript, date, notes, glossary, template }));
  }

  function startTranslateJob(lang = translateLang, source = translateSource) {
    const text = source === "minutes" ? minutes : transcript;
    if (!text.trim()) return;
    void startJob("translation", translationVariant(lang, source), buildTranslatePrompt({ lang, source, text }));
  }

  function startProofreadJob() {
    void startJob("proofread", "", buildProofreadPrompt({ transcript, notes, glossary, speakers: pipeline.speakers }));
  }

  function startMindmapJob() {
    void startJob("mindmap", "", buildMindmapPrompt({ title, transcript, minutes }));
  }

  function changePipeline(s: PipelineSettings) {
    setPipeline(s);
    writeStored(PIPELINE_KEY, JSON.stringify(s));
  }

  /** 一鍵全自動：伺服器依序排「校正錯字 → 會議紀錄 → 翻譯 → 心智圖」，每步完成後自動接下一步。 */
  async function runPipeline() {
    setError("");
    let id = idRef.current;
    if (!id) id = await saveNow({ title, meeting_date: date, notes, transcript, language });
    else if (Object.keys(pendingSave.current).length > 0) id = await saveNow({}); // 先存好手動改的逐字稿
    if (!id) return;
    try {
      const job = await meetingsApi.startPipeline(passcode, id, {
        proofread: pipeline.proofread,
        speakers: pipeline.speakers,
        minutes: pipeline.minutes,
        template,
        translateLang: pipeline.translateLang,
        mindmap: pipeline.mindmap,
      });
      setJobs((list) => [job, ...list.filter((j) => j.id !== job.id)]);
    } catch (err) {
      setError(`排入 homeserver 失敗：${(err as Error).message}`);
    }
  }

  /** 轉完逐字稿後：有勾「自動執行」而且 homeserver 可用，就直接開始。 */
  async function autoPipeline() {
    if (pipeline.auto && homeserver.enabled && pipelineHasSteps(pipeline) && idRef.current) await runPipeline();
  }

  async function cancelJob(job: JobRow) {
    if (!currentId) return;
    try {
      await meetingsApi.cancelJob(passcode, currentId, job.id);
      setJobs((list) => list.filter((j) => j.id !== job.id));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  /** homeserver 完成工作後，把新的會議紀錄／翻譯載進畫面（不動使用者正在編輯的其他欄位）。 */
  async function loadResults(id: string, finished: JobRow[]) {
    try {
      const m = await meetingsApi.get(passcode, id);
      if (idRef.current !== id) return;
      if (finished.some((j) => j.kind === "proofread" || j.kind === "transcribe")) setTranscript(m.transcript);
      if (finished.some((j) => j.kind === "transcribe")) {
        setDuration(m.duration_seconds);
        if (!m.minutes) setStage("transcribed");
      }
      if (finished.some((j) => j.kind === "minutes")) {
        setMinutes(m.minutes);
        setTitle(m.title);
        setStage("done");
      }
      setOutputs(m.outputs ?? []);
      const last = finished.filter((j) => j.kind !== "proofread" && j.kind !== "transcribe").pop();
      if (last) setActiveTab(last.kind === "minutes" ? "minutes" : `${last.kind}:${last.variant}`);
      setHistoryKey((k) => k + 1);
    } catch {
      /* 使用者可以重新開啟這筆紀錄 */
    }
  }

  useEffect(() => {
    loadResultsRef.current = loadResults;
  });

  // ---- 匯出 ----

  async function downloadWord() {
    try {
      const { markdownToDocx } = await import("@/lib/export-docx").catch((err) => {
        throw staleBuildError(err);
      });
      saveBlob(await markdownToDocx(minutes, title || "會議紀錄"), `${baseName}-會議紀錄.docx`);
    } catch (err) {
      setError(`Word 匯出失敗：${(err as Error).message}`);
    }
  }

  function printMinutes() {
    const html = minutesRef.current?.innerHTML ?? "";
    const meta = [date, duration > 0 ? formatTimestamp(duration) : ""].filter(Boolean).join(" · ");
    if (!openPrintView(title || "會議紀錄", html, meta)) setError("瀏覽器擋住了新分頁，請允許這個網站開啟彈出式視窗。");
  }

  async function removeOutput(o: MeetingOutput) {
    if (!idRef.current || !confirm(`刪除「${outputLabel(o)}」？`)) return;
    try {
      await meetingsApi.removeOutput(passcode, idRef.current, o.kind, o.variant);
      setOutputs((list) => list.filter((x) => x !== o));
      setActiveTab("minutes");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const baseName = (title || fileName.replace(/\.[^.]+$/, "") || "meeting").replace(/[\\/:*?"<>|]/g, "_");

  const saveLabel: Record<SaveState, string> = {
    none: "",
    saving: "儲存中…",
    saved: "已儲存到歷史紀錄",
    error: "儲存失敗，會在下次修改時重試",
  };

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:py-12">
      <header className="mb-8">
        <h1 className="text-2xl font-bold">會議紀錄</h1>
        <p className="mt-1 text-sm text-muted">上傳錄音檔或直接錄音 → 轉成逐字稿 → 整理成會議紀錄</p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside className="order-2 lg:order-1">
          <div className="space-y-4 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto">
            <HistoryPanel
              passcode={passcode}
              currentId={currentId}
              refreshKey={historyKey}
              onOpen={openMeeting}
              onDeleted={(id) => id === currentId && startNewMeeting()}
              onNew={startNewMeeting}
            />
            <AskPanel
              passcode={passcode}
              meetingId={currentId}
              meetingTitle={title}
              homeserverEnabled={homeserver.enabled}
            />
          </div>
        </aside>

        <div className="order-1 min-w-0 lg:order-2">
          <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
            <div className="grid gap-4 sm:grid-cols-3">
              <label className="block text-sm">
                <span className="mb-1 block text-muted">通行碼</span>
                <input
                  type="password"
                  value={passcode}
                  onChange={(e) => {
                    setPasscode(e.target.value);
                    writeStored(PASSCODE_KEY, e.target.value);
                  }}
                  className="w-full rounded-md border border-border bg-background px-3 py-2"
                  autoComplete="current-password"
                />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-muted">會議語言</span>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full rounded-md border border-border bg-background px-3 py-2"
                >
                  <option value="zh">中文（可中英夾雜）</option>
                  <option value="en">英文</option>
                  <option value="auto">自動偵測</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-muted">會議日期</span>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    scheduleSave({ meeting_date: e.target.value });
                  }}
                  className="w-full rounded-md border border-border bg-background px-3 py-2"
                />
              </label>
            </div>

            {fromHistory ? (
              <div className="rounded-lg border border-border px-4 py-3 text-sm">
                <span className="text-muted">從歷史紀錄開啟：</span>
                <span className="font-medium break-all">{fileName || title || "（沒有原始檔名）"}</span>
                {duration > 0 && <span className="ml-2 text-muted">{formatTimestamp(duration)}</span>}
                <span className="mt-1 block text-xs text-muted">
                  錄音檔本身沒有存起來；要重新辨識的話，按左邊「＋ 新會議」再上傳一次。
                </span>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="inline-flex rounded-lg border border-border p-1 text-sm" role="tablist">
                  {(
                    [
                      ["upload", "📁 上傳錄音檔"],
                      ["device", "🔵 錄音筆"],
                      ["record", "🎙 手機／電腦錄音"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      role="tab"
                      aria-selected={mode === value}
                      disabled={busy}
                      onClick={() => setMode(value)}
                      className={`rounded-md px-3 py-1.5 disabled:opacity-60 ${
                        mode === value ? "bg-accent text-accent-fg" : "text-muted"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {mode !== "upload" && (
                  <label className="flex items-center gap-2 text-xs text-muted">
                    字幕更新間隔
                    <select
                      value={liveChunk}
                      disabled={busy}
                      onChange={(e) => {
                        setLiveChunk(Number(e.target.value));
                        writeStored(LIVE_CHUNK_KEY, e.target.value);
                      }}
                      aria-label="字幕更新間隔"
                      className="rounded-md border border-border bg-background px-1 py-0.5"
                    >
                      {LIVE_CHUNK_OPTIONS.map((n) => (
                        <option key={n} value={n}>
                          約 {n} 秒
                        </option>
                      ))}
                    </select>
                    <span>（越短越即時；越長斷句越完整）</span>
                  </label>
                )}
                {mode === "device" ? (
                  <DevicePanel
                    key={`device-${recorderKey}`}
                    disabled={!passcode || (busy && stage !== "recording")}
                    chunkSeconds={liveChunk}
                    onStart={onRecordStart}
                    onChunk={onRecordChunk}
                    onMark={onRecordMark}
                    onStop={onRecordStop}
                    onFile={onDeviceFile}
                    onError={setError}
                  />
                ) : mode === "record" ? (
                  <RecorderPanel
                    key={recorderKey}
                    disabled={!passcode || (busy && stage !== "recording")}
                    chunkSeconds={liveChunk}
                    onStart={onRecordStart}
                    onChunk={onRecordChunk}
                    onMark={onRecordMark}
                    onStop={onRecordStop}
                    onError={setError}
                  />
                ) : (
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => !busy && inputRef.current?.click()}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !busy && inputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOver(true);
                    }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOver(false);
                      if (!busy) pickFile(e.dataTransfer.files[0]);
                    }}
                    className={`cursor-pointer rounded-lg border-2 border-dashed px-4 py-8 text-center transition ${
                      dragOver ? "border-accent bg-background" : "border-border"
                    }`}
                  >
                    <input
                      ref={inputRef}
                      type="file"
                      accept=".opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,audio/*"
                      className="hidden"
                      onChange={(e) => pickFile(e.target.files?.[0])}
                    />
                    {file ? (
                      <p>
                        <span className="font-medium break-all">{file.name}</span>
                        <span className="ml-2 text-sm text-muted">
                          {file.size < 1024 * 1024
                            ? `${Math.ceil(file.size / 1024)} KB`
                            : `${(file.size / 1024 / 1024).toFixed(1)} MB`}
                        </span>
                      </p>
                    ) : (
                      <p className="text-muted">把錄音檔拖到這裡，或點一下選擇檔案（錄音筆 D 槽的 .opus 也可以）</p>
                    )}
                  </div>
                )}
                {mode === "upload" && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    <span className="text-muted">辨識方式</span>
                    {(
                      [
                        ["whisper", "Whisper（快、省額度）"],
                        ["nova3", "Nova-3（標註說話者，測試中）"],
                        ...(homeserver.enabled ? ([["home", "🏠 homeserver 本機（不用額度，較慢）"]] as const) : []),
                      ] as const
                    ).map(([value, label]) => (
                      <label key={value} className="flex items-center gap-1.5">
                        <input
                          type="radio"
                          name="engine"
                          checked={engine === value}
                          disabled={busy}
                          onChange={() => {
                            setEngine(value);
                            writeStored(ENGINE_KEY, value);
                          }}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="mb-1 block text-muted">會議名稱</span>
                <input
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    scheduleSave({ title: e.target.value });
                  }}
                  placeholder="產生會議紀錄後會自動命名"
                  className="w-full rounded-md border border-border bg-background px-3 py-2"
                />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-muted">補充說明（選填：與會者、地名、專有名詞，也會幫助語音辨識）</span>
                <input
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    scheduleSave({ notes: e.target.value });
                  }}
                  placeholder="例如：Amy、Ben；這場會議才會提到的詞"
                  className="w-full rounded-md border border-border bg-background px-3 py-2"
                />
              </label>
            </div>
            {passcode && (
              <GlossaryPanel
                passcode={passcode}
                text={glossaryText}
                onSaved={setGlossaryText}
                transcript={transcript}
                onApplyToTranscript={(fixed) => void applyProofread(fixed)}
              />
            )}

            <div className="flex flex-wrap items-center gap-3">
              {mode === "upload" && !fromHistory && (
                <button
                  onClick={() => void transcribe()}
                  disabled={!file || !passcode || busy}
                  className="rounded-md bg-accent px-4 py-2 font-medium text-accent-fg disabled:opacity-40"
                >
                  1. 轉成逐字稿
                </button>
              )}
              {transcript.trim() && (
                <select
                  value={template}
                  onChange={(e) => {
                    setTemplate(e.target.value as MinutesTemplate);
                    writeStored(TEMPLATE_KEY, e.target.value);
                  }}
                  aria-label="紀錄模板"
                  title="會議紀錄的格式"
                  className="rounded-md border border-border bg-background px-2 py-2 text-sm"
                >
                  {MINUTES_TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              )}
              <button
                onClick={homeserver.enabled ? startMinutesJob : startMinutesHandoff}
                disabled={!transcript.trim() || busy}
                className="rounded-md bg-accent px-4 py-2 font-medium text-accent-fg disabled:opacity-40"
                title={
                  homeserver.enabled
                    ? "交給家裡的 homeserver 用 Claude 訂閱整理，完成後會自動出現在下方"
                    : "複製整理指示，貼到 claude.ai"
                }
              >
                {homeserver.enabled ? "2. 產生會議紀錄" : "2. 複製給 Claude 整理"}
              </button>
              {fullAudio && transcript && speakerLabels(transcript).length === 0 && (
                <button
                  onClick={addSpeakers}
                  disabled={!passcode || busy}
                  className="rounded-md border border-border px-4 py-2 disabled:opacity-40"
                  title="用 Nova-3 重新辨識整場錄音並標註說話者"
                >
                  🗣 標註說話者
                </button>
              )}
              {busy && stage !== "recording" && (
                <button onClick={() => abortRef.current?.abort()} className="rounded-md border border-border px-4 py-2">
                  停止
                </button>
              )}
              {saveState !== "none" && (
                <span className={`text-xs ${saveState === "error" ? "text-danger" : "text-muted"}`}>
                  {saveLabel[saveState]}
                </span>
              )}
            </div>

            {homeserver.enabled && (
              <PipelinePanel
                settings={pipeline}
                onChange={changePipeline}
                onRun={() => void runPipeline()}
                canRun={!!transcript.trim() && !busy && !!passcode}
              />
            )}
            {stage === "preparing" && <p className="text-sm text-muted">正在讀取與轉換音檔…</p>}
            {stage === "uploading" && (
              <div className="text-sm text-muted">
                <p>
                  上傳錄音檔給 homeserver：{progress.done} / {progress.total} MB
                </p>
                <div className="mt-2 h-2 overflow-hidden rounded bg-background">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
                  />
                </div>
              </div>
            )}
            {stage === "transcribing" && progress.total === 0 && (
              <p className="text-sm text-muted">整場錄音辨識中（含說話者標註），長的會議可能要一兩分鐘…</p>
            )}
            {stage === "transcribing" && progress.total > 0 && (
              <div className="text-sm text-muted">
                <p>
                  語音辨識中：第 {Math.min(progress.done + 1, progress.total)} / {progress.total} 段（總長{" "}
                  {formatTimestamp(progress.seconds)}）
                </p>
                <div className="mt-2 h-2 overflow-hidden rounded bg-background">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
                  />
                </div>
              </div>
            )}
            {livePending > 0 && (
              <p className="text-sm text-muted">語音辨識中…（還有 {livePending} 段在處理）</p>
            )}
            {transcript.trim() && (
              <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4 text-sm">
                <span className="font-medium">3. 翻譯</span>
                <select
                  value={translateLang}
                  onChange={(e) => setTranslateLang(e.target.value as TranslateLanguage)}
                  aria-label="翻譯成"
                  className="rounded-md border border-border bg-background px-2 py-1.5"
                >
                  {TRANSLATE_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      翻成 {l.label}
                    </option>
                  ))}
                </select>
                <select
                  value={translateSource}
                  onChange={(e) => setTranslateSource(e.target.value as TranslateSource)}
                  aria-label="翻譯內容"
                  className="rounded-md border border-border bg-background px-2 py-1.5"
                >
                  {TRANSLATE_SOURCES.map((src) => (
                    <option key={src.code} value={src.code} disabled={src.code === "minutes" && !minutes}>
                      {src.label}
                      {src.code === "minutes" && !minutes ? "（還沒有）" : ""}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => (homeserver.enabled ? startTranslateJob() : startTranslateHandoff())}
                  disabled={busy || (translateSource === "minutes" && !minutes)}
                  className="rounded-md border border-accent px-3 py-1.5 font-medium text-accent disabled:opacity-40"
                >
                  {homeserver.enabled ? "翻譯" : "複製給 Claude 翻譯"}
                </button>
              </div>
            )}
            {transcript.trim() && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">4. 心智圖</span>
                <button
                  onClick={homeserver.enabled ? startMindmapJob : startMindmapHandoff}
                  disabled={busy}
                  className="rounded-md border border-accent px-3 py-1.5 font-medium text-accent disabled:opacity-40"
                  title={minutes ? "用會議紀錄產生" : "用逐字稿產生"}
                >
                  {homeserver.enabled ? "產生心智圖" : "複製給 Claude 產生"}
                </button>
              </div>
            )}
            {homeserver.enabled && (transcript.trim() || jobs.length > 0) && (
              <div className="space-y-1">
                <HomeserverStatus lastSeenAt={homeserver.lastSeenAt} now={clock} />
                {jobs.some((j) => j.kind === "transcribe" && j.status !== "done") && (
                  <HomeserverStatus lastSeenAt={homeserver.whisperLastSeenAt} now={clock} label="本機 Whisper" />
                )}
                <JobList jobs={jobs} now={clock} onCancel={cancelJob} />
                <p className="text-xs text-muted">
                  homeserver 沒開的時候，也可以改用 claude.ai 手動：
                  <button onClick={startMinutesHandoff} disabled={busy} className="mx-1 underline">
                    複製會議紀錄指示
                  </button>
                  ·
                  <button
                    onClick={() => startTranslateHandoff()}
                    disabled={busy || (translateSource === "minutes" && !minutes)}
                    className="mx-1 underline"
                  >
                    複製翻譯指示
                  </button>
                  ·
                  <button onClick={startMindmapHandoff} disabled={busy} className="mx-1 underline">
                    複製心智圖指示
                  </button>
                </p>
              </div>
            )}
            {currentId && passcode && (minutes || outputs.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                <SharePanel key={`${currentId}-${shareKey}`} passcode={passcode} meetingId={currentId} />
                {minutes.trim() && (
                  <EmailPanel
                    key={currentId}
                    passcode={passcode}
                    meetingId={currentId}
                    title={title}
                    date={date}
                    minutes={minutes}
                    onShareCreated={() => setShareKey((k) => k + 1)}
                  />
                )}
              </div>
            )}
            {error && <p className="text-sm text-danger">{error}</p>}
          </section>

          {transcript && (
            <section className="mt-6 rounded-xl border border-border bg-surface p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="font-semibold">逐字稿</h2>
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    onClick={homeserver.enabled ? startProofreadJob : startProofreadHandoff}
                    disabled={busy || !transcript.trim()}
                    className="rounded-md border border-accent px-3 py-1 text-sm text-accent disabled:opacity-40"
                    title="請 Claude 依上下文修正聽錯的同音字和標點（不改寫內容，原本的版本會保留）"
                  >
                    ✨ 校正錯字
                  </button>
                  <button
                    onClick={() => download(`${baseName}-逐字稿.txt`, transcript, "text/plain")}
                    className="rounded-md border border-border px-3 py-1 text-sm"
                  >
                    下載
                  </button>
                </div>
              </div>
              <SpeakerNames
                transcript={transcript}
                disabled={busy}
                onApply={(next) => {
                  setTranscript(next);
                  scheduleSave({ transcript: next });
                }}
              />
              <TranscriptEditor
                transcript={transcript}
                readOnly={stage === "transcribing" || stage === "recording"}
                onChange={(next) => {
                  setTranscript(next);
                  scheduleSave({ transcript: next });
                }}
              />
            </section>
          )}

          {handoff && (
            <ClaudeHandoff key={handoff.key} task={handoff} onSave={saveHandoff} onClose={() => setHandoff(null)} />
          )}

          {(minutes || outputs.length > 0) && (
            <section className="mt-6 rounded-xl border border-border bg-surface p-5">
              <div className="mb-4 flex flex-wrap gap-1 border-b border-border" role="tablist">
                {[
                  ...(minutes ? [{ key: "minutes", label: "會議紀錄" }] : []),
                  ...[...outputs]
                    .sort(
                      (a, b) =>
                        Number(b.kind === "mindmap") - Number(a.kind === "mindmap") ||
                        Number(a.kind === "original") - Number(b.kind === "original"),
                    )
                    .map((o) => ({ key: `${o.kind}:${o.variant}`, label: outputLabel(o) })),
                ].map((tab) => (
                  <button
                    key={tab.key}
                    role="tab"
                    aria-selected={activeTab === tab.key}
                    onClick={() => setActiveTab(tab.key)}
                    className={`-mb-px rounded-t-md border-b-2 px-3 py-2 text-sm ${
                      activeTab === tab.key ? "border-accent font-semibold" : "border-transparent text-muted"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {(() => {
                const output = outputs.find((o) => `${o.kind}:${o.variant}` === activeTab);
                if (!output && minutes && (activeTab === "minutes" || !outputs.length)) {
                  return (
                    <>
                      <div className="mb-3 flex flex-wrap justify-end gap-2">
                        <button
                          onClick={homeserver.enabled ? startMinutesJob : startMinutesHandoff}
                          disabled={busy}
                          className="rounded-md border border-border px-3 py-1 text-sm"
                          title="再交給 Claude 整理一次，取代目前的紀錄"
                        >
                          重新整理
                        </button>
                        <button
                          onClick={() => navigator.clipboard.writeText(minutes)}
                          className="rounded-md border border-border px-3 py-1 text-sm"
                        >
                          複製
                        </button>
                        <button
                          onClick={() => download(`${baseName}-會議紀錄.md`, minutes)}
                          className="rounded-md border border-border px-3 py-1 text-sm"
                        >
                          下載 .md
                        </button>
                        <button onClick={downloadWord} className="rounded-md border border-border px-3 py-1 text-sm">
                          下載 Word
                        </button>
                        <button onClick={printMinutes} className="rounded-md border border-border px-3 py-1 text-sm">
                          列印／PDF
                        </button>
                      </div>
                      <article className="minutes" ref={minutesRef}>
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{minutes}</ReactMarkdown>
                      </article>
                      <CalendarPanel minutes={minutes} meetingTitle={title} meetingDate={date} fileBaseName={baseName} />
                    </>
                  );
                }
                const shown = output ?? outputs[0];
                if (!shown) return null;
                if (shown.kind === "original") {
                  return (
                    <>
                      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
                        <span className="mr-auto text-xs text-muted">這是第一次「校正錯字」之前的逐字稿。</span>
                        <button
                          onClick={async () => {
                            if (!confirm("用這個校正前的版本取代目前的逐字稿？")) return;
                            setTranscript(shown.content);
                            await saveNow({ transcript: shown.content });
                          }}
                          disabled={busy}
                          className="rounded-md border border-border px-3 py-1 text-sm"
                        >
                          還原成這個版本
                        </button>
                        <button
                          onClick={() => download(`${baseName}-逐字稿-校正前.txt`, shown.content, "text/plain")}
                          className="rounded-md border border-border px-3 py-1 text-sm"
                        >
                          下載
                        </button>
                        <button
                          onClick={() => removeOutput(shown)}
                          className="rounded-md border border-border px-3 py-1 text-sm text-danger"
                        >
                          刪除
                        </button>
                      </div>
                      <pre className="font-mono text-sm leading-relaxed whitespace-pre-wrap">{shown.content}</pre>
                    </>
                  );
                }
                if (shown.kind === "mindmap") {
                  return (
                    <>
                      <div className="mb-3 flex flex-wrap justify-end gap-2">
                        <button
                          onClick={homeserver.enabled ? startMindmapJob : startMindmapHandoff}
                          disabled={busy}
                          className="rounded-md border border-border px-3 py-1 text-sm"
                          title="再交給 Claude 產生一次，取代目前的心智圖"
                        >
                          重新產生
                        </button>
                        <button
                          onClick={() => download(`${baseName}-心智圖.md`, shown.content)}
                          className="rounded-md border border-border px-3 py-1 text-sm"
                        >
                          下載大綱 .md
                        </button>
                        <button
                          onClick={() => removeOutput(shown)}
                          className="rounded-md border border-border px-3 py-1 text-sm text-danger"
                        >
                          刪除
                        </button>
                      </div>
                      <MindMap markdown={shown.content} fileBaseName={baseName} />
                    </>
                  );
                }
                const parsed = parseTranslationVariant(shown.variant);
                const isTranscript = parsed?.source !== "minutes";
                const label = translationLabel(shown.variant);
                return (
                  <>
                    <div className="mb-3 flex flex-wrap justify-end gap-2">
                      <button
                        onClick={() =>
                          parsed &&
                          (homeserver.enabled
                            ? startTranslateJob(parsed.lang, parsed.source)
                            : startTranslateHandoff(parsed.lang, parsed.source))
                        }
                        disabled={busy || !parsed || (parsed.source === "minutes" && !minutes)}
                        className="rounded-md border border-border px-3 py-1 text-sm disabled:opacity-40"
                        title="再交給 Claude 翻譯一次（例如逐字稿改過之後），取代目前的翻譯"
                      >
                        重新翻譯
                      </button>
                      <button
                        onClick={() => navigator.clipboard.writeText(shown.content)}
                        className="rounded-md border border-border px-3 py-1 text-sm"
                      >
                        複製
                      </button>
                      <button
                        onClick={() =>
                          download(
                            `${baseName}-翻譯-${label.replace("・", "-")}.${isTranscript ? "txt" : "md"}`,
                            shown.content,
                            isTranscript ? "text/plain" : "text/markdown",
                          )
                        }
                        className="rounded-md border border-border px-3 py-1 text-sm"
                      >
                        下載
                      </button>
                      <button
                        onClick={() => removeOutput(shown)}
                        className="rounded-md border border-border px-3 py-1 text-sm text-danger"
                      >
                        刪除
                      </button>
                    </div>
                    {isTranscript ? (
                      <pre className="font-mono text-sm leading-relaxed whitespace-pre-wrap">{shown.content}</pre>
                    ) : (
                      <article className="minutes">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{shown.content}</ReactMarkdown>
                      </article>
                    )}
                  </>
                );
              })()}
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
