"use server";

import { Filter, ObjectId } from "mongodb";
import { escapeRegex, normDir } from "@/lib/db";
import {
  applyJob,
  cancelJob,
  createJob,
  deleteJob,
  itemView,
  ItemFilter,
  itemsFilter,
  jobView,
  OrganizeItemDoc,
  reidentifyMedia,
  setMediaIdentity,
  orgCollections,
  replanJob,
  resumeIfStale,
} from "@/lib/organizer/engine";
import type {
  ActionResult,
  ItemScope,
  MediaPatch,
  OrganizeItemView,
  OrganizeJobView,
  OrganizeOptions,
} from "@/lib/organizer/types";

async function requireUser() {
  const [{ headers }, { auth }] = await Promise.all([import("next/headers"), import("@/lib/auth")]);
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  if (!session?.user) throw new Error("Not signed in");
  return session.user;
}

async function guarded<T>(fn: (userId: string) => Promise<T>): Promise<ActionResult<T>> {
  try {
    const u = await requireUser();
    return { ok: true, data: await fn(u.id) };
  } catch (e: any) {
    return { ok: false, error: (e?.message || String(e)).trim() };
  }
}

const oid = (id: string) => {
  if (!ObjectId.isValid(id)) throw new Error(`invalid id: ${id}`);
  return new ObjectId(id);
};

export async function startOrganize(options: OrganizeOptions) {
  return guarded((uid) => createJob(options, uid));
}

export async function listOrganizeJobs(): Promise<ActionResult<OrganizeJobView[]>> {
  return guarded(async () => {
    const { jobs } = await orgCollections();
    const all = await jobs.find({}).sort({ createdAt: -1 }).limit(30).toArray();
    return Promise.all(all.map(jobView));
  });
}

export async function getOrganizeJob(id: string): Promise<ActionResult<OrganizeJobView>> {
  return guarded(async () => {
    const { jobs } = await orgCollections();
    const job = await jobs.findOne({ _id: oid(id) });
    if (!job) throw new Error("Job not found");
    await resumeIfStale(job);
    return jobView(job);
  });
}

export async function listOrganizeItems(
  id: string,
  q: { page?: number; pageSize?: number; status?: ItemFilter; search?: string },
): Promise<ActionResult<{ items: OrganizeItemView[]; total: number; selected: number }>> {
  return guarded(async () => {
    const { items } = await orgCollections();
    const jobId = oid(id);
    const where = itemsFilter(jobId, q.status ?? "all", q.search);
    const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 200);
    const page = Math.max(q.page ?? 1, 1);
    const [total, docs, selected] = await Promise.all([
      items.countDocuments(where),
      items
        .find(where)
        .sort({ seq: 1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .toArray(),
      items.countDocuments({ jobId, status: "ready", selected: true, dest: { $ne: null } }),
    ]);
    return { items: docs.map((d) => itemView(d)), total, selected };
  });
}

export async function setOrganizeItems(
  id: string,
  change: { itemIds?: string[]; all?: boolean; selected?: boolean; dest?: string | null },
) {
  return guarded(async () => {
    const { items, jobs } = await orgCollections();
    const jobId = oid(id);
    const job = await jobs.findOne({ _id: jobId });
    if (job?.status !== "ready") throw new Error("Items can only be changed while the job is ready");
    const ids = (change.itemIds ?? []).map(oid);
    const filter: Filter<OrganizeItemDoc> = { jobId, status: "ready" };
    if (!change.all) filter._id = { $in: ids };
    const set: Partial<OrganizeItemDoc> = {};
    if (change.selected !== undefined) set.selected = change.selected;
    if (change.dest !== undefined) {
      if (change.all) throw new Error("Set destinations one file at a time");
      const d = change.dest ? normDir(change.dest) : null;
      if (d !== null && !d) throw new Error("Invalid destination");
      if (d) {
        const clash = await items.findOne({ jobId, dest: { $regex: `^${escapeRegex(d)}$`, $options: "i" }, _id: { $nin: ids } });
        if (clash) throw new Error(`Another file already goes to ${d}`);
      }
      set.dest = d;
      set.destManual = !!d;
      if (d) set.selected = true;
    }
    await items.updateMany(change.all ? { ...filter, dest: { $ne: null } } : filter, { $set: set });
  });
}

/** fix the media identity of files (one, a selection, or all matching a filter / search) */
export async function setOrganizeMedia(
  id: string,
  scope: ItemScope,
  patch: MediaPatch,
  autoNumber?: { start: number } | null,
) {
  return guarded(() => setMediaIdentity(id, scope, patch, autoNumber));
}

/** ask the AI again for these files, with a hint */
export async function reidentifyOrganize(id: string, scope: ItemScope, hint: string) {
  return guarded(() => reidentifyMedia(id, scope, hint));
}

export async function replanOrganize(id: string, patch: { template?: string; renameFiles?: boolean; destDir?: string }) {
  return guarded(() => replanJob(id, patch));
}

export async function applyOrganize(id: string) {
  return guarded(() => applyJob(id));
}

export async function cancelOrganize(id: string) {
  return guarded(() => cancelJob(id));
}

export async function deleteOrganize(id: string) {
  return guarded(() => deleteJob(id));
}

/** search the AI tag index (file_ai) */
export async function searchAiTags(q: { folderId?: string; query: string; limit?: number }) {
  return guarded(async () => {
    const { fileAi } = await orgCollections();
    const where: Record<string, unknown> = {};
    if (q.folderId) where.folderId = oid(q.folderId);
    const s = q.query.trim();
    if (s) {
      const re = { $regex: escapeRegex(s), $options: "i" };
      where.$or = [
        { tags: re },
        { category: re },
        { "analysis.description": re },
        { "analysis.transcript": re },
        { "analysis.ocrText": re },
        { relPath: re },
      ];
    }
    const docs = await fileAi.find(where).sort({ updatedAt: -1 }).limit(Math.min(q.limit ?? 100, 500)).toArray();
    return docs.map((d) => ({
      id: d._id.toHexString(),
      folderId: d.folderId.toHexString(),
      relPath: d.relPath,
      tags: d.tags,
      category: d.category ?? null,
      description: d.analysis.description ?? null,
      hasTranscript: !!d.analysis.transcript,
      hasOcr: !!d.analysis.ocrText,
    }));
  });
}
