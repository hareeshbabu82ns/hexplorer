import type { ActionResult, FileKind, OrganizeItemStatus, OrganizeJobStatus } from "@/lib/organizer/types";

export const unwrap = async <T>(p: Promise<ActionResult<T>>) => {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

export const JOB_STATUS: Record<OrganizeJobStatus, "info" | "success" | "destructive" | "outline" | "warning"> = {
  analyzing: "info",
  ready: "warning",
  applying: "info",
  done: "success",
  error: "destructive",
  cancelled: "outline",
};

export const ITEM_STATUS: Record<OrganizeItemStatus, "info" | "success" | "destructive" | "outline" | "warning"> = {
  pending: "outline",
  analyzing: "info",
  ready: "outline",
  skipped: "outline",
  error: "destructive",
  applied: "success",
  failed: "destructive",
};

export const KIND_LABEL: Record<FileKind, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  document: "Documents",
  text: "Text",
  subtitle: "Subtitles",
  other: "Other",
};
