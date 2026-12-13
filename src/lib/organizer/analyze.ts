/**
 * Per-file analysis for the organizer: vision description, transcription,
 * docling OCR, text tagging, media identity and capture date.
 */
import fs from "fs/promises";
import path from "path";
import { AiClient, ChatMessage, parseJsonLoose } from "@/lib/ai/providers";
import { DOCLING_EXTS, doclingConvert } from "@/lib/ai/docling";
import {
  dateFromName,
  exifDate,
  extractAudioSegments,
  extractFrames,
  imageForVision,
  mergeSrt,
  probe,
  ProbeInfo,
  srtToText,
  tagDate,
} from "@/lib/ai/media-tools";
import { episodeFromTags, fileKind, isConfident, musicFromTags, parseMediaName, splitExt } from "./media-names";
import type { FileAnalysis, FileKind, MediaInfo, OrganizeOptions } from "./types";

export interface AnalyzeCtx {
  opts: OrganizeOptions;
  chat: AiClient | null;
  vision: AiClient | null;
  stt: AiClient | null;
  docling: boolean;
  ffmpeg: boolean;
  signal: AbortSignal;
}

/** the analysis steps a run asks for; cached results are reused when they cover these */
export function wantedFeatures(ctx: Pick<AnalyzeCtx, "opts" | "chat" | "vision" | "stt" | "docling">, kind: string) {
  const o = ctx.opts;
  const f: string[] = [];
  const visual = kind === "image" || kind === "video";
  if (o.useVision && ctx.vision && visual) f.push("vision");
  if (o.transcribe && ctx.stt && (kind === "audio" || kind === "video")) f.push("stt");
  if (o.useDocling && ctx.docling && (kind === "document" || kind === "image")) f.push("docling");
  if (o.mode === "ai" && ctx.chat) f.push("tag");
  if ((o.mode === "jellyfin" || o.mode === "emby") && (kind === "video" || kind === "audio")) {
    f.push("media");
    if (o.aiMediaNames && ctx.chat) f.push("media-ai");
    // hints change the result: cached identities from other hints are not reused
    f.push(`media-opts:${o.mediaType || "auto"}|${o.aiMediaAlways ? 1 : 0}|${(o.mediaHint ?? "").trim().slice(0, 200)}`);
  }
  return f;
}

const MAX_CONTEXT = 6000;
const clip = (s: string | undefined, n = MAX_CONTEXT) => (s && s.length > n ? s.slice(0, n) + " …" : s);

const TAG_SCHEMA = `{"category": "one broad category, Title Case, e.g. Travel, Family, Work, Finance, Receipts, Screenshots, Music, Movies, Education, Nature, Pets, Food, Art, Code, Health, Home, Events, Memes, Documents",
 "subcategory": "optional narrower group (e.g. a place, project, person, event) or empty string",
 "tags": ["5-12 short lowercase keywords: objects, people types, places, activities, themes, document types"],
 "description": "one or two sentences describing the content",
 "name": "a short descriptive file name without extension, words separated by spaces, max 60 chars"}`;

function systemPrompt(opts: OrganizeOptions) {
  return (
    "You are a file librarian that classifies personal files so they can be organized into folders. " +
    "Answer with a single JSON object only, no prose, using exactly this shape:\n" +
    TAG_SCHEMA +
    "\nKeep categories consistent and generic so many files share them. Never invent facts that are not visible or stated." +
    (opts.instructions?.trim() ? `\nAdditional instructions from the user: ${opts.instructions.trim()}` : "")
  );
}

function applyTagJson(a: FileAnalysis, j: any) {
  if (!j || typeof j !== "object") return;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  if (str(j.category)) a.category = str(j.category);
  if (str(j.subcategory)) a.subcategory = str(j.subcategory);
  if (str(j.description)) a.description = str(j.description);
  if (str(j.name)) a.suggestedName = str(j.name);
  if (Array.isArray(j.tags))
    a.tags = [...new Set(j.tags.map((t: unknown) => str(t).toLowerCase()).filter(Boolean))].slice(0, 20) as string[];
}

const dataUrl = (b: Buffer, mime: string) => `data:${mime};base64,${b.toString("base64")}`;

async function describeImages(ctx: AnalyzeCtx, images: { data: Buffer; mime: string }[], intro: string, extra: string) {
  const content: ChatMessage["content"] = [
    { type: "text", text: `${intro}\n${extra}`.trim() },
    ...images.map((i) => ({ type: "image_url" as const, image_url: { url: dataUrl(i.data, i.mime) } })),
  ];
  const text = await ctx.vision!.chat(
    [
      { role: "system", content: systemPrompt(ctx.opts) },
      { role: "user", content },
    ],
    { json: true, maxTokens: 800, signal: ctx.signal },
  );
  return parseJsonLoose(text);
}

async function transcribe(ctx: AnalyzeCtx, abs: string, a: FileAnalysis) {
  const { segments, cleanup } = await extractAudioSegments(abs, 1200, ctx.signal);
  try {
    const parts: { srt: string; offset: number }[] = [];
    const texts: string[] = [];
    for (const s of segments) {
      const buf = await fs.readFile(s.file);
      if (buf.length < 2000) continue; // silence / empty tail
      const out = await ctx.stt!.transcribe(buf, path.basename(s.file), {
        format: "srt",
        language: ctx.opts.language || undefined,
        signal: ctx.signal,
      });
      if (out.includes("-->")) parts.push({ srt: out, offset: s.offset });
      else texts.push(out.trim());
    }
    if (parts.length) {
      a.srt = mergeSrt(parts);
      a.transcript = srtToText(a.srt);
    } else a.transcript = texts.join("\n").trim();
    a.steps!.push(`stt:${ctx.stt!.model}`);
  } finally {
    await cleanup();
  }
}

/** ask the chat model who/what a media file is; null when it does not know */
export async function identifyMedia(
  chat: AiClient,
  relPath: string,
  guess: MediaInfo,
  tags: Record<string, string>,
  hints: { prefer?: "movie" | "episode"; hint?: string; signal?: AbortSignal } = {},
) {
  const tagText = Object.entries(tags)
    .filter(([k]) => /title|show|album|artist|date|year|season|episode|track|comment|description/.test(k))
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  const userHints = [
    hints.prefer === "episode" ? "The user says these files are TV series episodes." : "",
    hints.prefer === "movie" ? "The user says these files are movies." : "",
    hints.hint?.trim() ? `Hint from the user (trust it over the file name): ${hints.hint.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const text = await chat.chat(
    [
      {
        role: "system",
        content:
          "You identify media files for a media server (Jellyfin/Emby). Answer with one JSON object only: " +
          '{"type": "movie" | "episode" | "music" | "unknown", "title": "movie title or series name (official, Title Case)", ' +
          '"year": number or null (movie release year / series first air year), "season": number or null, "episode": number or null, ' +
          '"episodeEnd": number or null, "episodeTitle": string or null, "artist": string or null, "album": string or null, "track": number or null}. ' +
          "Use only what the path, tags and user hints tell you plus well known facts; use null when unsure.",
      },
      {
        role: "user",
        content:
          `Path: ${relPath}\nFilename parser guess: ${JSON.stringify(guess)}` +
          (tagText ? `\nEmbedded tags:\n${tagText}` : "") +
          (userHints ? `\n${userHints}` : ""),
      },
    ],
    { json: true, maxTokens: 300, signal: hints.signal },
  );
  const j = parseJsonLoose(text);
  if (!j || !["movie", "episode", "music"].includes(j.type)) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? +v : undefined);
  const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const info: MediaInfo = {
    type: j.type,
    title: s(j.title),
    year: num(j.year),
    season: num(j.season),
    episode: num(j.episode),
    episodeEnd: num(j.episodeEnd),
    episodeTitle: s(j.episodeTitle),
    artist: s(j.artist),
    album: s(j.album),
    track: num(j.track),
    source: "ai",
  };
  if (!info.title) return null;
  if (info.type === "episode" && info.episode === undefined) return null;
  return info;
}

/**
 * media identity of a file: file name → embedded tags → chat model (when still
 * ambiguous, when it contradicts the user's content type, or always if asked)
 */
export async function resolveMediaInfo(
  relPath: string,
  kind: FileKind,
  tags: Record<string, string> | null,
  o: Pick<OrganizeOptions, "mediaType" | "mediaHint" | "aiMediaAlways">,
  chat: AiClient | null,
  signal?: AbortSignal,
  extraHint?: string,
): Promise<{ media: MediaInfo; aiUsed: boolean; warning?: string }> {
  const prefer = o.mediaType === "movie" || o.mediaType === "episode" ? o.mediaType : undefined;
  const name = relPath.split("/").pop()!;
  let m = parseMediaName(relPath, kind, kind === "video" ? prefer : undefined);
  if (kind === "audio" && tags) m = musicFromTags(tags, m.title ?? splitExt(name).stem) ?? m;
  if (kind === "video" && tags && !isConfident(m)) m = episodeFromTags(tags) ?? m;
  const mismatch = kind === "video" && !!prefer && m.type !== prefer;
  const hint = [o.mediaHint, extraHint].filter((x) => x?.trim()).join("\n");
  let aiUsed = false;
  let warning: string | undefined;
  if (chat && (o.aiMediaAlways || !!extraHint || !isConfident(m) || mismatch)) {
    try {
      const ai = await identifyMedia(chat, relPath, m, tags ?? {}, { prefer: kind === "video" ? prefer : undefined, hint, signal });
      if (ai) m = { ...m, ...Object.fromEntries(Object.entries(ai).filter(([, v]) => v !== undefined)) };
      aiUsed = true;
    } catch (e: any) {
      warning = `media identification: ${e.message}`;
    }
  }
  // a music file never becomes a movie
  if (kind === "audio" && m.type !== "music") m = { ...m, type: "music" };
  return { media: m, aiUsed, warning };
}

export async function analyzeFile(
  ctx: AnalyzeCtx,
  abs: string,
  relPath: string,
  size: number,
  mtime: Date,
): Promise<FileAnalysis> {
  const name = relPath.split("/").pop()!;
  const ext = splitExt(name).ext.toLowerCase();
  const kind = fileKind(ext);
  const a: FileAnalysis = { kind, steps: [], warnings: [] };
  const o = ctx.opts;
  const want = new Set(wantedFeatures(ctx, kind));
  const tooBig = o.maxAnalyzeMb > 0 && size > o.maxAnalyzeMb * 1024 * 1024;
  const warn = (m: string) => a.warnings!.push(m);

  // ---- metadata & date
  let info: ProbeInfo | null = null;
  if ((kind === "video" || kind === "audio") && ctx.ffmpeg) info = await probe(abs).catch(() => null);
  let date: Date | null = null;
  if (kind === "image") date = await exifDate(abs).catch(() => null);
  if (!date && info) date = tagDate(info.tags);
  date ??= dateFromName(name);
  a.date = (date ?? mtime).toISOString();

  // ---- media identity (jellyfin / emby)
  if (want.has("media")) {
    const r = await resolveMediaInfo(relPath, kind, info?.tags ?? null, o, want.has("media-ai") ? ctx.chat : null, ctx.signal);
    if (r.aiUsed) a.steps!.push(`media:${ctx.chat!.model}`);
    if (r.warning) warn(r.warning);
    a.media = r.media;
  } else if (o.mode === "immich") {
    a.media = { type: kind === "image" ? "photo" : "video" };
  }

  if (tooBig && (want.has("vision") || want.has("stt") || want.has("docling") || want.has("tag"))) {
    warn(`larger than ${o.maxAnalyzeMb} MB — AI analysis skipped`);
    return a;
  }

  // ---- transcription
  if (want.has("stt")) {
    if (info && !info.hasAudio) warn("no audio stream");
    else
      try {
        await transcribe(ctx, abs, a);
      } catch (e: any) {
        warn(`transcription: ${e.message}`);
      }
  }

  // ---- docling OCR / conversion
  if (want.has("docling") && DOCLING_EXTS.has(ext)) {
    try {
      const buf = await fs.readFile(abs);
      a.ocrText = (await doclingConvert(buf, name, ctx.signal)).trim();
      a.steps!.push("docling");
    } catch (e: any) {
      warn(e.message);
    }
  }

  // ---- plain text content
  let textContent: string | undefined;
  if (kind === "text" && want.has("tag")) {
    try {
      const fh = await fs.open(abs, "r");
      try {
        const buf = Buffer.alloc(Math.min(size, 8192));
        await fh.read(buf, 0, buf.length, 0);
        textContent = buf.toString("utf8").replace(/\u0000/g, "");
      } finally {
        await fh.close();
      }
    } catch (e: any) {
      warn(`read: ${e.message}`);
    }
  }

  // ---- vision (images and video frames): one call gives tags too
  let tagged = false;
  if (want.has("vision")) {
    try {
      const images =
        kind === "image"
          ? [await imageForVision(abs, ext, size, ctx.signal)].filter((x): x is { data: Buffer; mime: string } => !!x)
          : (await extractFrames(abs, info?.duration ?? 0, 3, ctx.signal)).map((d) => ({ data: d, mime: "image/jpeg" }));
      if (!images.length) warn(ctx.ffmpeg ? "could not decode image" : "install ffmpeg to analyse this format");
      else {
        const extra = [
          `File: ${relPath}`,
          a.date ? `Date: ${a.date.slice(0, 10)}` : "",
          a.ocrText ? `Text found in the image (OCR):\n${clip(a.ocrText, 2000)}` : "",
          a.transcript ? `Audio transcript:\n${clip(a.transcript, 3000)}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        const j = await describeImages(
          ctx,
          images,
          kind === "image" ? "Classify this image." : `Classify this video from ${images.length} frames spread over its length.`,
          extra,
        );
        applyTagJson(a, j);
        a.steps!.push(`vision:${ctx.vision!.model}`);
        tagged = !!j;
      }
    } catch (e: any) {
      warn(`vision: ${e.message}`);
    }
  }

  // ---- text tagging from whatever we have
  if (want.has("tag") && !tagged) {
    const context = [
      `File path: ${relPath}`,
      `Size: ${size} bytes`,
      a.date ? `Date: ${a.date.slice(0, 10)}` : "",
      info?.tags && Object.keys(info.tags).length
        ? `Embedded tags: ${JSON.stringify(info.tags).slice(0, 800)}`
        : "",
      info?.duration ? `Duration: ${Math.round(info.duration)}s` : "",
      a.description ? `Visual description: ${a.description}` : "",
      a.transcript ? `Transcript:\n${clip(a.transcript, 4000)}` : "",
      a.ocrText ? `Document text:\n${clip(a.ocrText, 5000)}` : "",
      textContent ? `File content (start):\n${clip(textContent, 5000)}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      const text = await ctx.chat!.chat(
        [
          { role: "system", content: systemPrompt(o) },
          { role: "user", content: `Classify this file.\n${context}` },
        ],
        { json: true, maxTokens: 600, signal: ctx.signal },
      );
      const j = parseJsonLoose(text);
      if (!j) warn("tagging model did not return JSON");
      applyTagJson(a, j);
      a.steps!.push(`tag:${ctx.chat!.model}`);
    } catch (e: any) {
      warn(`tagging: ${e.message}`);
    }
  }

  if (!a.warnings!.length) delete a.warnings;
  return a;
}
