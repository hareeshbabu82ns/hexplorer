/**
 * Folder organizer jobs.
 *
 *  1. create: walk the selected folder (optionally recursive), one item per file
 *  2. analyze (background): AI / metadata analysis per file → proposed destination
 *  3. review in the UI (select / edit destinations)
 *  4. apply: move files (+ companions), write sidecars (.srt/.xmp/.json/.md), rescan
 *
 * Works on local and mounted data folders (files are renamed with node fs).
 */
import { constants as fsc } from "fs";
import fs from "fs/promises";
import path from "path";
import { Filter, ObjectId } from "mongodb";
import { collections, escapeRegex, FolderDoc, getDb, normDir } from "@/lib/db";
import { background, isJobRunning } from "@/lib/jobs";
import { assertFolderOnline, safeJoin, scanFolder } from "@/lib/scanner";
import { resolveClient } from "@/lib/ai/providers";
import { getDoclingSettings } from "@/lib/ai/docling";
import { hasFfmpeg, probe } from "@/lib/ai/media-tools";
import { analyzeFile, AnalyzeCtx, resolveMediaInfo, wantedFeatures } from "./analyze";
import {
  COMPANION_EXTS,
  companionName,
  fileKind,
  IMAGE_EXTS,
  KIND_FOLDER,
  mediaDestination,
  renderTemplate,
  sanitizeSegment,
  splitExt,
} from "./media-names";
import {
  DEFAULT_OPTIONS,
  FileAnalysis,
  FileKind,
  ItemScope,
  MediaInfo,
  MediaPatch,
  OrganizeItemStatus,
  OrganizeItemView,
  OrganizeJobStatus,
  OrganizeJobView,
  OrganizeOptions,
} from "./types";

export interface OrganizeJobDoc {
  _id: ObjectId;
  folderId: ObjectId;
  folderName: string;
  options: OrganizeOptions;
  status: OrganizeJobStatus;
  message?: string | null;
  total: number;
  processed: number;
  createdById?: string;
  createdAt: Date;
  finishedAt?: Date | null;
}

export interface OrganizeItemDoc {
  _id: ObjectId;
  jobId: ObjectId;
  /** walk order */
  seq: number;
  relPath: string;
  size: number;
  mtime: Date;
  kind: FileKind;
  status: OrganizeItemStatus;
  dest: string | null;
  companions: string[];
  selected: boolean;
  /** destination typed by hand: kept when the plan is recomputed */
  destManual?: boolean;
  analysis?: FileAnalysis | null;
  error?: string | null;
  cached?: boolean;
}

/** analysis cache, keyed by folder + path (moved along on apply) */
export interface FileAiDoc {
  _id: ObjectId;
  folderId: ObjectId;
  relPath: string;
  size: number;
  mtimeMs: number;
  features: string[];
  analysis: FileAnalysis;
  tags: string[];
  category?: string | null;
  updatedAt: Date;
}

export async function orgCollections() {
  const db = await getDb();
  const c = {
    jobs: db.collection<OrganizeJobDoc>("organize_jobs"),
    items: db.collection<OrganizeItemDoc>("organize_items"),
    fileAi: db.collection<FileAiDoc>("file_ai"),
  };
  const g = globalThis as unknown as { _hexOrgIdx?: Promise<unknown> };
  g._hexOrgIdx ??= Promise.all([
    c.items.createIndex({ jobId: 1, seq: 1 }),
    c.items.createIndex({ jobId: 1, status: 1 }),
    c.jobs.createIndex({ createdAt: -1 }),
    c.fileAi.createIndex({ folderId: 1, relPath: 1 }, { unique: true }),
    c.fileAi.createIndex({ tags: 1 }),
    c.fileAi.createIndex({ category: 1 }),
  ]).catch((e) => {
    g._hexOrgIdx = undefined;
    console.error("organizer indexes", e);
  });
  await g._hexOrgIdx;
  return c;
}

const g = globalThis as unknown as { _hexOrgRuns?: Map<string, AbortController> };
const runs = (g._hexOrgRuns ??= new Map());

/* ---------------------------------- views --------------------------------- */

export async function jobView(job: OrganizeJobDoc): Promise<OrganizeJobView> {
  const { items } = await orgCollections();
  const agg = await items.aggregate<{ _id: OrganizeItemStatus; n: number }>([
    { $match: { jobId: job._id } },
    { $group: { _id: "$status", n: { $sum: 1 } } },
  ]).toArray();
  return {
    id: job._id.toHexString(),
    folderId: job.folderId.toHexString(),
    folderName: job.folderName,
    options: job.options,
    status: job.status,
    message: job.message ?? null,
    total: job.total,
    processed: job.processed,
    counts: Object.fromEntries(agg.map((a) => [a._id, a.n])),
    createdAt: job.createdAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
  };
}

export function itemView(i: OrganizeItemDoc, withAnalysis = true): OrganizeItemView {
  return {
    id: i._id.toHexString(),
    relPath: i.relPath,
    size: i.size,
    kind: i.kind,
    status: i.status,
    dest: i.dest,
    companions: i.companions,
    selected: i.selected,
    destManual: !!i.destManual,
    analysis: withAnalysis ? (i.analysis ?? null) : undefined,
    error: i.error ?? null,
    cached: i.cached,
  };
}

/* --------------------------------- create --------------------------------- */

function normalizeOptions(o: OrganizeOptions): OrganizeOptions {
  const opts = { ...DEFAULT_OPTIONS, ...o };
  opts.dir = normDir(opts.dir);
  opts.destDir = normDir(opts.destDir);
  opts.concurrency = Math.min(8, Math.max(1, Math.round(Number(opts.concurrency) || 1)));
  opts.maxAnalyzeMb = Math.max(0, Number(opts.maxAnalyzeMb) || 0);
  opts.template = (opts.template || DEFAULT_OPTIONS.template).replace(/\\/g, "/");
  if (opts.mode === "immich") opts.kinds = opts.kinds.filter((k) => k === "image" || k === "video");
  if (opts.mode === "jellyfin" || opts.mode === "emby") opts.kinds = opts.kinds.filter((k) => k === "video" || k === "audio");
  if (!opts.kinds.length) throw new Error("Select at least one file type for this mode");
  return opts;
}

const SKIP_NAMES = /^(\.|@eaDir$|#recycle$|\$RECYCLE\.BIN$|System Volume Information$|lost\+found$|Thumbs\.db$|desktop\.ini$)/i;

/** our own sidecars are never organised as items on their own */
const isSidecar = (name: string) => /\.(ai\.json|xmp)$/i.test(name);

async function localRoot(folder: FolderDoc) {
  if (folder.mount?.access === "direct")
    throw new Error(
      "Organizing needs a local or mounted folder — direct SSH/SMB folders can't be reorganized. Switch the folder to mount mode.",
    );
  await assertFolderOnline(folder);
  return folder.path;
}

export async function createJob(input: OrganizeOptions, userId?: string) {
  const opts = normalizeOptions(input);
  const { folders } = await collections();
  const folder = await folders.findOne({ _id: new ObjectId(opts.folderId) });
  if (!folder) throw new Error("Folder not found");
  if (isJobRunning(opts.folderId)) throw new Error("A scan / backup job is running for this folder");
  const root = await localRoot(folder);
  const { jobs, items } = await orgCollections();
  const busy = await jobs.findOne({ folderId: folder._id, status: { $in: ["analyzing", "applying"] } });
  if (busy) throw new Error("An organize job is already running for this folder");

  await buildCtx(opts, new AbortController().signal); // fail fast on missing models / docling / ffmpeg

  const start = opts.dir ? safeJoin(root, opts.dir) : root;
  const st = await fs.stat(start).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`Not a directory: ${opts.dir || "/"}`);

  // walk
  const destAbs = opts.destDir ? safeJoin(root, opts.destDir) : null;
  const files: { relPath: string; size: number; mtime: Date; kind: FileKind }[] = [];
  const allNames = new Map<string, string[]>(); // dir → file names (for companions)
  const walk = async (rel: string) => {
    const abs = rel ? safeJoin(root, rel) : root;
    let ents: import("fs").Dirent[];
    try {
      ents = await fs.readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    const names: string[] = [];
    const subs: string[] = [];
    for (const d of ents) {
      if (SKIP_NAMES.test(d.name)) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        // never descend into the destination when it lies inside the source
        if (destAbs && safeJoin(root, r) === destAbs && opts.destDir !== opts.dir) continue;
        subs.push(r);
      } else if (d.isFile()) names.push(d.name);
    }
    allNames.set(rel, names);
    for (const n of names) {
      if (isSidecar(n)) continue;
      const kind = fileKind(splitExt(n).ext);
      if (!opts.kinds.includes(kind)) continue;
      const r = rel ? `${rel}/${n}` : n;
      const s = await fs.stat(safeJoin(root, r)).catch(() => null);
      if (s) files.push({ relPath: r, size: s.size, mtime: s.mtime, kind });
    }
    if (opts.recursive) for (const s of subs) await walk(s);
  };
  await walk(opts.dir);
  if (!files.length) throw new Error("No matching files found");
  if (files.length > 100_000) throw new Error(`Too many files (${files.length}); pick a smaller folder`);

  // companions: same-stem files next to a media file (subtitles, nfo, sidecars, posters)
  const primary = new Set(files.map((f) => f.relPath));
  const companionsOf = (relPath: string, kind: FileKind) => {
    const dir = relPath.split("/").slice(0, -1).join("/");
    const name = relPath.split("/").pop()!;
    const { stem } = splitExt(name);
    const out: string[] = [];
    for (const n of allNames.get(dir) ?? []) {
      if (n === name) continue;
      const r = dir ? `${dir}/${n}` : n;
      const lower = n.toLowerCase();
      const ext = splitExt(n).ext.toLowerCase();
      const sameStem = n.startsWith(stem + ".") || n.startsWith(stem + "-");
      if (!sameStem) continue;
      if (lower === `${name.toLowerCase()}.xmp` || lower === `${name.toLowerCase()}.ai.json`) out.push(r);
      else if (COMPANION_EXTS.has(ext) && !(primary.has(r) && ext !== "srt")) out.push(r);
      else if ((kind === "video" || kind === "audio") && IMAGE_EXTS.has(ext)) out.push(r); // poster / thumb
    }
    return out;
  };
  const companionSet = new Set<string>();
  const docs: OrganizeItemDoc[] = [];
  const jobId = new ObjectId();
  files.forEach((f) => {
    if (companionSet.has(f.relPath)) return;
    const companions = f.kind === "video" || f.kind === "audio" || f.kind === "image" ? companionsOf(f.relPath, f.kind) : [];
    companions.forEach((c) => companionSet.add(c));
    docs.push({
      _id: new ObjectId(),
      jobId,
      seq: docs.length,
      relPath: f.relPath,
      size: f.size,
      mtime: f.mtime,
      kind: f.kind,
      status: "pending",
      dest: null,
      companions,
      selected: true,
    });
  });
  // files claimed as a companion of an earlier media file are not separate items
  const finalDocs = docs.filter((d) => !companionSet.has(d.relPath)).map((d, i) => ({ ...d, seq: i }));

  await jobs.insertOne({
    _id: jobId,
    folderId: folder._id,
    folderName: folder.name,
    options: opts,
    status: "analyzing",
    total: finalDocs.length,
    processed: 0,
    createdById: userId,
    createdAt: new Date(),
  });
  for (let i = 0; i < finalDocs.length; i += 1000) await items.insertMany(finalDocs.slice(i, i + 1000));
  background(runAnalysis(jobId), "organize analysis");
  return jobId.toHexString();
}

/* -------------------------------- analysis -------------------------------- */

async function buildCtx(opts: OrganizeOptions, signal: AbortSignal): Promise<AnalyzeCtx> {
  const needChat = opts.mode === "ai" || ((opts.mode === "jellyfin" || opts.mode === "emby") && opts.aiMediaNames);
  const [chat, vision, stt, docling, ffmpeg] = await Promise.all([
    needChat ? resolveClient("chat", opts.chatModel) : null,
    opts.useVision ? resolveClient("vision", opts.visionModel) : null,
    opts.transcribe ? resolveClient("transcription", opts.transcriptionModel) : null,
    opts.useDocling ? getDoclingSettings().then((s) => s.enabled && !!s.url) : false,
    hasFfmpeg(),
  ]);
  if (opts.mode === "ai" && !chat && !vision)
    throw new Error("No AI model configured — add a provider with a chat or vision model in Settings → AI");
  if (opts.transcribe && !stt) throw new Error("No speech-to-text model configured (Settings → AI)");
  if (opts.useDocling && !docling) throw new Error("Docling is not configured (Settings → AI)");
  if (opts.transcribe && !ffmpeg) throw new Error("Transcription needs ffmpeg installed on the server");
  return { opts, chat, vision, stt, docling, ffmpeg, signal };
}

async function runAnalysis(jobId: ObjectId) {
  const ctl = new AbortController();
  runs.set(jobId.toHexString(), ctl);
  const { jobs, items, fileAi, folders } = await Promise.all([orgCollections(), collections()]).then(([a, b]) => ({
    ...a,
    folders: b.folders,
  }));
  try {
    const job = await jobs.findOne({ _id: jobId });
    if (!job) return;
    const folder = await folders.findOne({ _id: job.folderId });
    if (!folder) throw new Error("Folder was removed");
    const root = await localRoot(folder);
    const ctx = await buildCtx(job.options, ctl.signal);

    let processed = 0;
    let lastFlush = 0;
    const flush = async (force = false) => {
      if (!force && Date.now() - lastFlush < 1000) return;
      lastFlush = Date.now();
      await jobs.updateOne({ _id: jobId }, { $set: { processed } });
    };

    const cursor = items.find({ jobId, status: { $in: ["pending", "analyzing"] } }).sort({ seq: 1 });
    const queue: OrganizeItemDoc[] = await cursor.toArray();
    processed = job.total - queue.length;
    const worker = async () => {
      while (queue.length && !ctl.signal.aborted) {
        const it = queue.shift()!;
        await items.updateOne({ _id: it._id }, { $set: { status: "analyzing" } });
        try {
          const abs = safeJoin(root, it.relPath);
          const features = wantedFeatures(ctx, it.kind);
          let analysis: FileAnalysis | null = null;
          let cached = false;
          const c = await fileAi.findOne({ folderId: job.folderId, relPath: it.relPath });
          const unchanged = !!c && c.size === it.size && c.mtimeMs === it.mtime.getTime();
          if (job.options.useCache && unchanged && features.every((f) => c!.features.includes(f))) {
            analysis = c!.analysis;
            cached = true;
          }
          if (!analysis) {
            analysis = await analyzeFile(ctx, abs, it.relPath, it.size, it.mtime);
            if (ctl.signal.aborted) break;
            // an identity the user fixed by hand wins over a fresh guess
            if (unchanged && c!.analysis.media?.source === "manual" && analysis.media) analysis.media = c!.analysis.media;
            if (features.length)
              await fileAi.updateOne(
                { folderId: job.folderId, relPath: it.relPath },
                {
                  $set: {
                    size: it.size,
                    mtimeMs: it.mtime.getTime(),
                    features,
                    analysis,
                    tags: analysis.tags ?? [],
                    category: analysis.category ?? null,
                    updatedAt: new Date(),
                  },
                },
                { upsert: true },
              );
          }
          await items.updateOne({ _id: it._id }, { $set: { analysis, cached, status: "ready", error: null } });
        } catch (e: any) {
          if (ctl.signal.aborted) break;
          await items.updateOne({ _id: it._id }, { $set: { status: "error", error: e?.message || String(e) } });
        }
        processed++;
        await flush();
      }
    };
    await Promise.all(Array.from({ length: job.options.concurrency }, worker));
    await flush(true);
    if (ctl.signal.aborted) {
      await items.updateMany({ jobId, status: { $in: ["pending", "analyzing"] } }, { $set: { status: "skipped" } });
      await jobs.updateOne({ _id: jobId }, { $set: { status: "cancelled", finishedAt: new Date(), message: "Cancelled" } });
      return;
    }
    await planJob(jobId);
    const errors = await items.countDocuments({ jobId, status: "error" });
    await jobs.updateOne(
      { _id: jobId },
      { $set: { status: "ready", message: errors ? `${errors} file(s) failed to analyse` : null } },
    );
  } catch (e: any) {
    await jobs.updateOne(
      { _id: jobId },
      { $set: { status: "error", message: e?.message || String(e), finishedAt: new Date() } },
    );
  } finally {
    runs.delete(jobId.toHexString());
  }
}

/* --------------------------------- planning -------------------------------- */

const pad = (n: number) => String(n).padStart(2, "0");

/** destination (folder relative) for an analysed item, or null when it stays */
export function destinationFor(opts: OrganizeOptions, it: Pick<OrganizeItemDoc, "relPath" | "kind" | "mtime">, a: FileAnalysis | null | undefined) {
  const name = it.relPath.split("/").pop()!;
  const { stem, ext } = splitExt(name);
  const base = opts.destDir || opts.dir;
  const join = (rel: string | null) => (rel ? (base ? `${base}/${rel}` : rel) : null);
  const date = a?.date ? new Date(a.date) : it.mtime;

  if (opts.mode !== "ai") {
    const media = a?.media ?? { type: "unknown" as const };
    return join(mediaDestination(opts.mode, media, ext, name, date));
  }
  if (!a || (!a.category && !a.tags?.length && !a.suggestedName)) return null;
  const newStem = opts.renameFiles && a.suggestedName ? sanitizeSegment(a.suggestedName, 100) : stem;
  const fileName = ext ? `${newStem}.${ext.toLowerCase()}` : newStem;
  const dirOf = it.relPath.split("/").slice(0, -1).join("/");
  const vars: Record<string, string> = {
    category: a.category || "Uncategorized",
    subcategory: a.subcategory || "",
    type: KIND_FOLDER[it.kind],
    year: String(date.getUTCFullYear()),
    month: pad(date.getUTCMonth() + 1),
    day: pad(date.getUTCDate()),
    date: date.toISOString().slice(0, 10),
    tag: a.tags?.[0] ?? "",
    name: fileName,
    stem: newStem,
    ext: ext.toLowerCase(),
    dir: opts.dir && dirOf.startsWith(opts.dir) ? dirOf.slice(opts.dir.length).replace(/^\//, "") : dirOf,
  };
  let rel = renderTemplate(opts.template, vars);
  if (ext && !rel.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) rel += `.${ext.toLowerCase()}`;
  return join(rel);
}

async function exists(abs: string) {
  return fs.access(abs, fsc.F_OK).then(
    () => true,
    () => false,
  );
}

/** "a/b/x.mkv" → "a/b/x (1).mkv" */
function numbered(rel: string, n: number) {
  const { stem, ext } = splitExt(rel);
  return `${stem} (${n})${ext ? "." + ext : ""}`;
}

/** compute destinations for all analysed items; resolves collisions */
export async function planJob(jobId: ObjectId) {
  const { jobs, items } = await orgCollections();
  const { folders } = await collections();
  const job = await jobs.findOne({ _id: jobId });
  if (!job) throw new Error("Job not found");
  const folder = await folders.findOne({ _id: job.folderId });
  if (!folder) throw new Error("Folder not found");
  const root = folder.path;
  const all = await items.find({ jobId, status: { $in: ["ready", "skipped"] } }).sort({ seq: 1 }).toArray();
  const sources = new Set(all.map((i) => i.relPath.toLowerCase()));
  const used = new Set<string>(all.filter((i) => i.destManual && i.dest).map((i) => i.dest!.toLowerCase()));
  const ops = [];
  for (const it of all) {
    if (it.destManual && it.dest) continue;
    let dest = destinationFor(job.options, it, it.analysis);
    if (dest === it.relPath) dest = null;
    if (dest) {
      let candidate = dest;
      for (let n = 1; ; n++) {
        const key = candidate.toLowerCase();
        // taken by another planned move, or an existing file that is not itself moving away
        const taken = used.has(key) || (!sources.has(key) && (await exists(safeJoin(root, candidate))));
        if (!taken) break;
        candidate = numbered(dest, n);
        if (n > 999) break;
      }
      dest = candidate;
      used.add(dest.toLowerCase());
    }
    const status: OrganizeItemStatus = it.status === "skipped" && it.analysis ? "ready" : it.status;
    // a file that newly got a destination (e.g. after fixing its identity) is selected
    const selected = !!dest && (it.dest == null || it.selected);
    ops.push({ updateOne: { filter: { _id: it._id }, update: { $set: { dest, status, selected } } } });
  }
  if (ops.length) await items.bulkWrite(ops);
}

/** recompute destinations after changing the template / rename / dest options (no re-analysis) */
export async function replanJob(jobId: string, patch: Partial<Pick<OrganizeOptions, "template" | "renameFiles" | "destDir" | "mode">>) {
  const { jobs, items } = await orgCollections();
  const id = new ObjectId(jobId);
  const job = await jobs.findOne({ _id: id });
  if (!job) throw new Error("Job not found");
  if (job.status !== "ready") throw new Error("Only a finished analysis can be re-planned");
  const options = { ...job.options };
  if (patch.template !== undefined) options.template = patch.template || DEFAULT_OPTIONS.template;
  if (patch.renameFiles !== undefined) options.renameFiles = patch.renameFiles;
  if (patch.destDir !== undefined) options.destDir = normDir(patch.destDir);
  await jobs.updateOne({ _id: id }, { $set: { options } });
  await items.updateMany({ jobId: id, status: "ready" }, { $set: { selected: true } });
  await planJob(id);
}

/* ------------------------- review: steer identification ------------------------ */

export type ItemFilter = "all" | "moving" | "staying" | "unidentified" | "error" | "applied" | "failed" | OrganizeItemStatus;

/** mongo filter for the items a review view / bulk action covers */
export function itemsFilter(jobId: ObjectId, f: ItemFilter = "all", search?: string): Filter<OrganizeItemDoc> {
  const where: Filter<OrganizeItemDoc> = { jobId };
  if (f === "moving") Object.assign(where, { status: "ready", dest: { $ne: null } });
  else if (f === "staying" || f === "unidentified") Object.assign(where, { status: "ready", dest: null });
  else if (f !== "all") where.status = f;
  if (search?.trim()) {
    const re = { $regex: escapeRegex(search.trim()), $options: "i" };
    where.$or = [
      { relPath: re },
      { dest: re },
      { "analysis.tags": re },
      { "analysis.category": re },
      { "analysis.media.title": re },
    ];
  }
  return where;
}

async function readyJob(jobId: string) {
  const { jobs } = await orgCollections();
  const job = await jobs.findOne({ _id: new ObjectId(jobId) });
  if (!job) throw new Error("Job not found");
  if (job.status !== "ready") throw new Error("Identities can only be changed while the run is in review");
  return job;
}

async function scopedItems(job: OrganizeJobDoc, scope: ItemScope) {
  const { items } = await orgCollections();
  const where: Filter<OrganizeItemDoc> =
    "itemIds" in scope
      ? { jobId: job._id, _id: { $in: scope.itemIds.map((i) => new ObjectId(i)) } }
      : itemsFilter(job._id, scope.filter, scope.search);
  const list = await items.find({ ...where, status: "ready" }).toArray();
  // natural order: "2.mkv" before "10.mkv"
  return list.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: "base" }));
}

async function saveMedia(job: OrganizeJobDoc, it: OrganizeItemDoc, media: MediaInfo) {
  const { items, fileAi } = await orgCollections();
  const analysis: FileAnalysis = { ...(it.analysis ?? { kind: it.kind }), media };
  await items.updateOne({ _id: it._id }, { $set: { analysis, destManual: false } });
  // remember it for later runs on the same (unchanged) file
  await fileAi.updateOne({ folderId: job.folderId, relPath: it.relPath }, { $set: { "analysis.media": media, updatedAt: new Date() } });
}

/**
 * set identity fields on many files at once (undefined = keep, null = clear).
 * `autoNumber` numbers episodes start, start+1… in natural file name order.
 */
export async function setMediaIdentity(
  jobId: string,
  scope: ItemScope,
  patch: MediaPatch,
  autoNumber?: { start: number } | null,
) {
  const job = await readyJob(jobId);
  if (job.options.mode !== "jellyfin" && job.options.mode !== "emby") throw new Error("Only for Jellyfin / Emby runs");
  const list = await scopedItems(job, scope);
  if (!list.length) throw new Error("No files in review match");
  let n = autoNumber ? Math.max(0, Math.round(autoNumber.start)) : 0;
  for (const it of list) {
    const media: MediaInfo = { ...(it.analysis?.media ?? { type: "unknown" }) };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (v === null || v === "") delete (media as any)[k];
      else (media as any)[k] = typeof v === "string" ? v.trim() : v;
    }
    if (autoNumber) {
      media.episode = n++;
      delete media.episodeEnd;
      media.type = "episode";
    }
    if (media.type === "episode" && media.season === undefined) media.season = 1;
    media.source = "manual";
    await saveMedia(job, it, media);
  }
  await planJob(job._id);
  return list.length;
}

/** ask the chat model again for these files, with an extra hint from the user */
export async function reidentifyMedia(jobId: string, scope: ItemScope, hint: string) {
  const job = await readyJob(jobId);
  const o = job.options;
  if (o.mode !== "jellyfin" && o.mode !== "emby") throw new Error("Only for Jellyfin / Emby runs");
  const chat = await resolveClient("chat", o.chatModel);
  if (!chat) throw new Error("No chat model configured (Settings → AI)");
  const list = await scopedItems(job, scope);
  if (!list.length) throw new Error("No files in review match");
  if (list.length > 300) throw new Error(`${list.length} files match — narrow it down to 300 or fewer`);
  const { folders } = await collections();
  const folder = await folders.findOne({ _id: job.folderId });
  if (!folder) throw new Error("Folder not found");
  const root = await localRoot(folder);
  const ffmpeg = await hasFfmpeg();
  const queue = [...list];
  const failures: string[] = [];
  const worker = async () => {
    while (queue.length) {
      const it = queue.shift()!;
      const tags = ffmpeg ? ((await probe(safeJoin(root, it.relPath)).catch(() => null))?.tags ?? null) : null;
      const r = await resolveMediaInfo(it.relPath, it.kind, tags, o, chat, undefined, hint.trim() || "Identify this file again carefully.");
      if (r.warning) failures.push(`${it.relPath}: ${r.warning}`);
      else await saveMedia(job, it, r.media);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, o.concurrency || 1) }, worker));
  await planJob(job._id);
  return { count: list.length - failures.length, failures: failures.slice(0, 5) };
}

/* ---------------------------------- apply ---------------------------------- */

async function move(root: string, from: string, to: string) {
  const a = safeJoin(root, from);
  const b = safeJoin(root, to);
  if (a === b) return;
  if (await exists(b)) {
    // case-only rename on case-insensitive file systems is fine, anything else is a conflict
    if (a.toLowerCase() !== b.toLowerCase()) throw new Error(`destination exists: ${to}`);
  }
  await fs.mkdir(path.dirname(b), { recursive: true });
  try {
    await fs.rename(a, b);
  } catch (e: any) {
    if (e.code !== "EXDEV") throw e;
    await fs.cp(a, b, { preserveTimestamps: true, errorOnExist: true, force: false });
    await fs.rm(a);
  }
}

const xmlEsc = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

/** XMP sidecar readable by Immich (TagsList / HierarchicalSubject / description / date), digiKam, Lightroom */
export function buildXmp(a: FileAnalysis) {
  const tags = [...new Set([...(a.tags ?? []), ...(a.category ? [a.category] : [])])];
  const li = (arr: string[]) => arr.map((t) => `<rdf:li>${xmlEsc(t)}</rdf:li>`).join("");
  const hier = tags.map((t) => (a.category && t !== a.category ? `${a.category}|${t}` : t));
  const date = a.date ? a.date.replace(/\.\d{3}Z$/, "") : null;
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="hexplorer">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:digiKam="http://www.digikam.org/ns/1.0/"
    xmlns:lr="http://ns.adobe.com/lightroom/1.0/"
    xmlns:exif="http://ns.adobe.com/exif/1.0/"
    xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">
${a.description ? `   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(a.description)}</rdf:li></rdf:Alt></dc:description>\n` : ""}${
    tags.length
      ? `   <dc:subject><rdf:Bag>${li(tags)}</rdf:Bag></dc:subject>
   <digiKam:TagsList><rdf:Seq>${li(hier.map((h) => h.replace(/\|/g, "/")))}</rdf:Seq></digiKam:TagsList>
   <lr:hierarchicalSubject><rdf:Bag>${li(hier)}</rdf:Bag></lr:hierarchicalSubject>\n`
      : ""
  }${date ? `   <exif:DateTimeOriginal>${date}</exif:DateTimeOriginal>\n   <photoshop:DateCreated>${date}</photoshop:DateCreated>\n` : ""}  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
}

async function writeIfAbsent(abs: string, content: string) {
  try {
    await fs.writeFile(abs, content, { flag: "wx" });
    return true;
  } catch (e: any) {
    if (e.code === "EEXIST") return false;
    throw e;
  }
}

export async function applyJob(jobId: string) {
  const { jobs } = await orgCollections();
  const id = new ObjectId(jobId);
  const job = await jobs.findOne({ _id: id });
  if (!job) throw new Error("Job not found");
  if (job.status !== "ready") throw new Error(`Job is ${job.status}`);
  if (isJobRunning(job.folderId.toHexString())) throw new Error("A scan / backup job is running for this folder");
  const r = await jobs.updateOne({ _id: id, status: "ready" }, { $set: { status: "applying", message: null } });
  if (!r.modifiedCount) throw new Error("Job is already being applied");
  runs.set(jobId, new AbortController()); // registered before any await so the job never looks stale
  background(runApply(id), "organize apply");
}

async function runApply(jobId: ObjectId) {
  const ctl = runs.get(jobId.toHexString()) ?? new AbortController();
  runs.set(jobId.toHexString(), ctl);
  const { jobs, items, fileAi } = await orgCollections();
  const { folders } = await collections();
  const job = (await jobs.findOne({ _id: jobId }))!;
  const o = job.options;
  try {
    const folder = await folders.findOne({ _id: job.folderId });
    if (!folder) throw new Error("Folder not found");
    const root = await localRoot(folder);
    const todo = await items.find({ jobId, status: "ready", selected: true }).sort({ seq: 1 }).toArray();
    await jobs.updateOne({ _id: jobId }, { $set: { processed: 0, total: todo.length } });
    const touchedDirs = new Set<string>();
    let done = 0;
    let failed = 0;
    for (const it of todo) {
      if (ctl.signal.aborted) break;
      const warnings: string[] = [];
      try {
        const a = it.analysis ?? null;
        const final = it.dest ?? it.relPath;
        if (it.dest) {
          await move(root, it.relPath, it.dest);
          touchedDirs.add(it.relPath.split("/").slice(0, -1).join("/"));
          const oldStem = splitExt(it.relPath.split("/").pop()!).stem;
          const newStem = splitExt(it.dest.split("/").pop()!).stem;
          const destDir = it.dest.split("/").slice(0, -1).join("/");
          for (const c of it.companions) {
            const cName = c.split("/").pop()!;
            const target = [destDir, companionName(cName, oldStem, newStem)].filter(Boolean).join("/");
            try {
              await move(root, c, target);
            } catch (e: any) {
              warnings.push(`${cName}: ${e.message}`);
            }
          }
          await fileAi.updateOne({ folderId: job.folderId, relPath: it.relPath }, { $set: { relPath: final } }).catch(
            () => fileAi.deleteOne({ folderId: job.folderId, relPath: it.relPath }),
          );
        }
        if (a) {
          const abs = safeJoin(root, final);
          const stemAbs = abs.slice(0, abs.length - (path.extname(abs).length || 0));
          if (o.writeSubtitles && a.srt && !(await writeIfAbsent(`${stemAbs}.srt`, a.srt)))
            warnings.push("subtitle exists, not overwritten");
          if (o.writeXmp && (a.tags?.length || a.description || a.date) && !(await writeIfAbsent(`${abs}.xmp`, buildXmp(a))))
            warnings.push("xmp sidecar exists, not overwritten");
          if (o.writeJson) await fs.writeFile(`${abs}.ai.json`, JSON.stringify({ file: path.basename(abs), ...a, srt: undefined }, null, 2));
          if (o.writeOcrText && a.ocrText && !(await writeIfAbsent(`${stemAbs}.md`, a.ocrText)))
            warnings.push("text file exists, not overwritten");
        }
        await items.updateOne(
          { _id: it._id },
          { $set: { status: "applied", error: warnings.length ? warnings.join("; ") : null } },
        );
      } catch (e: any) {
        failed++;
        await items.updateOne({ _id: it._id }, { $set: { status: "failed", error: e?.message || String(e) } });
      }
      done++;
      if (done % 10 === 0) await jobs.updateOne({ _id: jobId }, { $set: { processed: done } });
    }
    // drop directories that the moves left empty (never above the organize root)
    for (const d of [...touchedDirs].sort((x, y) => y.length - x.length)) {
      let cur = d;
      while (cur && cur !== o.dir && cur.startsWith(o.dir)) {
        try {
          const left = (await fs.readdir(safeJoin(root, cur))).filter((n) => !/^(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(n));
          if (left.length) break;
          await fs.rm(safeJoin(root, cur), { recursive: true });
        } catch {
          break;
        }
        cur = cur.split("/").slice(0, -1).join("/");
      }
    }
    await jobs.updateOne(
      { _id: jobId },
      {
        $set: {
          status: "done",
          processed: done,
          finishedAt: new Date(),
          message: `${done - failed} file(s) organized${failed ? `, ${failed} failed` : ""}${ctl.signal.aborted ? " (stopped)" : ""}`,
        },
      },
    );
    // refresh the index below the common root of source and destination
    const scanRoot = commonDir(o.dir, o.destDir || o.dir);
    if (!isJobRunning(job.folderId.toHexString())) {
      const f = await folders.findOne({ _id: job.folderId });
      if (f) {
        await folders.updateOne({ _id: f._id }, { $set: { status: "scanning", progress: 0, statusMessage: null } });
        background(scanFolder(f, scanRoot), "scanFolder after organize");
      }
    }
  } catch (e: any) {
    await jobs.updateOne({ _id: jobId }, { $set: { status: "error", message: e?.message || String(e), finishedAt: new Date() } });
  } finally {
    runs.delete(jobId.toHexString());
  }
}

function commonDir(a: string, b: string) {
  const x = a.split("/").filter(Boolean);
  const y = b.split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < Math.min(x.length, y.length) && x[i] === y[i]; i++) out.push(x[i]);
  return out.join("/");
}

/* ---------------------------------- misc ---------------------------------- */

export async function cancelJob(jobId: string) {
  const ctl = runs.get(jobId);
  if (ctl) return void ctl.abort(new Error("cancelled"));
  // not running in this process (e.g. after a restart): just mark it
  const { jobs } = await orgCollections();
  await jobs.updateOne(
    { _id: new ObjectId(jobId), status: "analyzing" },
    { $set: { status: "cancelled", message: "Cancelled", finishedAt: new Date() } },
  );
}

/** jobs left "analyzing" by a restart are resumed when looked at */
export async function resumeIfStale(job: OrganizeJobDoc) {
  if (job.status === "analyzing" && !runs.has(job._id.toHexString())) background(runAnalysis(job._id), "organize resume");
  if (job.status === "applying" && !runs.has(job._id.toHexString())) {
    // apply is not resumable mid-way: mark for review
    const { jobs } = await orgCollections();
    await jobs.updateOne(
      { _id: job._id, status: "applying" },
      { $set: { status: "error", message: "Interrupted while applying (server restart?)" } },
    );
  }
}

export async function deleteJob(jobId: string) {
  const { jobs, items } = await orgCollections();
  const id = new ObjectId(jobId);
  const job = await jobs.findOne({ _id: id });
  if (job && (job.status === "analyzing" || job.status === "applying") && runs.has(jobId))
    throw new Error("Cancel the job first");
  await items.deleteMany({ jobId: id });
  await jobs.deleteOne({ _id: id });
}
