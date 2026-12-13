/**
 * ffmpeg / ffprobe helpers for the organizer: video frames for vision models,
 * audio extraction for transcription, metadata tags and capture dates.
 * Everything degrades gracefully when ffmpeg is not installed.
 */
import { spawn } from "child_process";
import { createReadStream } from "fs";
import fs from "fs/promises";
import os from "os";
import path from "path";

type RunResult = { code: number; stdout: Buffer; stderr: string };

function run(cmd: string, args: string[], timeoutMs = 120_000, signal?: AbortSignal): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
    const kill = () => child.kill("SIGKILL");
    const t = setTimeout(kill, timeoutMs);
    signal?.addEventListener("abort", kill);
    child.on("error", (e: any) => {
      clearTimeout(t);
      reject(e.code === "ENOENT" ? new Error(`${cmd} is not installed`) : e);
    });
    child.on("close", (code) => {
      clearTimeout(t);
      signal?.removeEventListener("abort", kill);
      resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr });
    });
  });
}

const g = globalThis as unknown as { _hexFfmpeg?: Promise<boolean> };
export function hasFfmpeg(): Promise<boolean> {
  g._hexFfmpeg ??= Promise.all([run("ffmpeg", ["-version"], 10_000), run("ffprobe", ["-version"], 10_000)])
    .then(([a, b]) => a.code === 0 && b.code === 0)
    .catch(() => false);
  return g._hexFfmpeg;
}

export interface ProbeInfo {
  duration: number;
  hasVideo: boolean;
  hasAudio: boolean;
  width?: number;
  height?: number;
  /** lower cased format + stream tags */
  tags: Record<string, string>;
}

export async function probe(abs: string): Promise<ProbeInfo | null> {
  if (!(await hasFfmpeg())) return null;
  const r = await run(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", abs],
    60_000,
  );
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout.toString("utf8"));
    const tags: Record<string, string> = {};
    const add = (t?: Record<string, string>) => {
      for (const [k, v] of Object.entries(t ?? {})) if (!(k.toLowerCase() in tags)) tags[k.toLowerCase()] = String(v);
    };
    add(j.format?.tags);
    const streams: any[] = j.streams ?? [];
    streams.forEach((s) => add(s.tags));
    const v = streams.find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
    return {
      duration: Number(j.format?.duration) || 0,
      hasVideo: !!v,
      hasAudio: streams.some((s) => s.codec_type === "audio"),
      width: v?.width,
      height: v?.height,
      tags,
    };
  } catch {
    return null;
  }
}

/** a JPEG frame (max 1024px) at `at` seconds */
async function frameAt(abs: string, at: number, maxSide = 1024, signal?: AbortSignal) {
  const r = await run(
    "ffmpeg",
    [
      "-v", "error",
      "-ss", String(Math.max(0, at)),
      "-i", abs,
      "-frames:v", "1",
      "-vf", `scale='min(${maxSide},iw)':-2`,
      "-f", "image2pipe",
      "-vcodec", "mjpeg",
      "-q:v", "4",
      "-",
    ],
    120_000,
    signal,
  );
  return r.code === 0 && r.stdout.length ? r.stdout : null;
}

/** `count` frames spread over the video (skipping intro/outro) */
export async function extractFrames(abs: string, duration: number, count = 3, signal?: AbortSignal) {
  if (!(await hasFfmpeg())) return [];
  const frames: Buffer[] = [];
  const d = duration > 0 ? duration : 10;
  for (let i = 0; i < count; i++) {
    const at = d * ((i + 1) / (count + 1));
    const f = await frameAt(abs, at, 1024, signal).catch(() => null);
    if (f) frames.push(f);
  }
  return frames;
}

const DIRECT_IMAGE = new Set(["jpg", "jpeg", "png", "webp", "gif"]);

/**
 * image bytes for a vision model: downscaled JPEG via ffmpeg when available,
 * otherwise the original for common formats (when small enough).
 */
export async function imageForVision(abs: string, ext: string, size: number, signal?: AbortSignal) {
  if (await hasFfmpeg()) {
    const f = await frameAt(abs, 0, 1280, signal).catch(() => null);
    // ffmpeg -ss 0 on a still image: just decodes it
    if (f) return { data: f, mime: "image/jpeg" };
  }
  if (DIRECT_IMAGE.has(ext) && size <= 15 * 1024 * 1024) {
    const mime = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
    return { data: await fs.readFile(abs), mime };
  }
  return null;
}

/**
 * extract mono 16 kHz audio as mp3 segments (whisper friendly, ~14 MB/hour).
 * Returns the segment files (in a fresh temp dir) with their start offsets.
 */
export async function extractAudioSegments(abs: string, segmentSec = 1200, signal?: AbortSignal) {
  if (!(await hasFfmpeg())) throw new Error("ffmpeg is needed to extract audio for transcription");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hex-audio-"));
  const r = await run(
    "ffmpeg",
    [
      "-v", "error",
      "-i", abs,
      "-vn",
      "-ac", "1",
      "-ar", "16000",
      "-b:a", "32k",
      "-f", "segment",
      "-segment_time", String(segmentSec),
      "-reset_timestamps", "1",
      path.join(dir, "part-%04d.mp3"),
    ],
    6 * 3600_000,
    signal,
  );
  if (r.code !== 0) {
    await fs.rm(dir, { recursive: true, force: true });
    throw new Error(`ffmpeg audio extraction failed: ${r.stderr.trim().slice(-400)}`);
  }
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".mp3")).sort();
  return {
    dir,
    segments: files.map((f, i) => ({ file: path.join(dir, f), offset: i * segmentSec })),
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

/* ---------------------------------- dates --------------------------------- */

function validDate(y: number, mo: number, d: number, h = 0, mi = 0, s = 0) {
  if (y < 1971 || y > new Date().getFullYear() + 1 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (h > 23 || mi > 59 || s > 59) return null;
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

/** EXIF DateTimeOriginal-ish date from the start of an image file (JPEG/HEIC/TIFF/RAW) */
export async function exifDate(abs: string): Promise<Date | null> {
  const head = await readHead(abs, 512 * 1024).catch(() => null);
  if (!head) return null;
  const s = head.toString("latin1");
  const re = /(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/g;
  let m: RegExpExecArray | null;
  let first: Date | null = null;
  // prefer the earliest plausible date (DateTimeOriginal <= DateTime/ModifyDate)
  while ((m = re.exec(s))) {
    const d = validDate(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
    if (d && (!first || d < first)) first = d;
  }
  return first;
}

async function readHead(abs: string, bytes: number) {
  const chunks: Buffer[] = [];
  for await (const c of createReadStream(abs, { start: 0, end: bytes - 1 })) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** dates embedded in names: IMG_20230512_101010, PXL_20230512…, 2023-05-12 10.10.10, VID-20230512-WA0001 */
export function dateFromName(name: string): Date | null {
  const m =
    name.match(/(?:^|[^\d])((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})[ _T.-]?(\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2})(?!\d)/) ??
    name.match(/(?:^|[^\d])((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?!\d)/);
  if (!m) return null;
  return validDate(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
}

export function tagDate(tags: Record<string, string>): Date | null {
  for (const k of ["creation_time", "com.apple.quicktime.creationdate", "date", "date_recorded"]) {
    const v = tags[k];
    if (!v) continue;
    const d = new Date(v);
    if (!isNaN(+d) && d.getUTCFullYear() > 1971) return d;
  }
  return null;
}

/* ----------------------------------- srt ---------------------------------- */

const SRT_TIME = /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/g;

function fmtSrt(ms: number) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = Math.floor(ms % 1000);
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

/** merge srt parts, shifting each by its offset and renumbering the cues */
export function mergeSrt(parts: { srt: string; offset: number }[]) {
  const cues: string[] = [];
  for (const { srt, offset } of parts) {
    const blocks = srt.replace(/\r/g, "").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
    for (const b of blocks) {
      const lines = b.split("\n");
      const ti = lines.findIndex((l) => l.includes("-->"));
      if (ti < 0) continue;
      const time = lines[ti].replace(SRT_TIME, (_, h, m, s, ms) => fmtSrt((+h * 3600 + +m * 60 + +s + offset) * 1000 + +ms));
      const text = lines.slice(ti + 1).join("\n").trim();
      if (text) cues.push(`${time}\n${text}`);
    }
  }
  return cues.map((c, i) => `${i + 1}\n${c}`).join("\n\n") + (cues.length ? "\n" : "");
}

/** plain text out of an srt */
export function srtToText(srt: string) {
  return srt
    .replace(/\r/g, "")
    .split("\n")
    .filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !l.includes("-->"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
