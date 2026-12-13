"use client";

import { Fragment, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Check, ChevronDown, ChevronRight, Loader2, Pencil, Play, RefreshCw, Square, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  applyOrganize,
  cancelOrganize,
  deleteOrganize,
  getOrganizeJob,
  listOrganizeItems,
  replanOrganize,
  setOrganizeItems,
} from "@/lib/actions/organize";
import { ORGANIZE_MODES, OrganizeItemView, OrganizeJobView } from "@/lib/organizer/types";
import { cn, formatSize } from "@/lib/utils";
import { BulkMediaFix, MediaEditor } from "./media-fix";
import { ITEM_STATUS, JOB_STATUS, unwrap } from "./shared";

const FILTERS = [
  { value: "all", label: "All" },
  { value: "moving", label: "Will move" },
  { value: "staying", label: "Stays" },
  { value: "error", label: "Errors" },
  { value: "applied", label: "Applied" },
  { value: "failed", label: "Failed" },
] as const;
type Filter = (typeof FILTERS)[number]["value"] | "unidentified";

/** media runs: "stays" means the file could not be identified */
const filtersFor = (media: boolean) =>
  media ? FILTERS.map((f) => (f.value === "staying" ? { value: "unidentified" as const, label: "Not identified" } : f)) : FILTERS;

const PAGE = 50;

export function JobView({ jobId, onDeleted }: { jobId: string; onDeleted: () => void }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);

  const job = useQuery({
    queryKey: ["organize-job", jobId],
    queryFn: () => unwrap(getOrganizeJob(jobId)),
    refetchInterval: (q) => (q.state.data && ["analyzing", "applying"].includes(q.state.data.status) ? 1500 : false),
  });
  const j = job.data;
  const busy = j?.status === "analyzing" || j?.status === "applying";
  const items = useQuery({
    queryKey: ["organize-items", jobId, filter, search, page, j?.status, busy ? j?.processed : 0],
    queryFn: () => unwrap(listOrganizeItems(jobId, { status: filter, search, page, pageSize: PAGE })),
    placeholderData: keepPreviousData,
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["organize-job", jobId] });
    qc.invalidateQueries({ queryKey: ["organize-items", jobId] });
    qc.invalidateQueries({ queryKey: ["organize-jobs"] });
  };
  const err = (e: any) => toast.error(e.message, { duration: 8000 });

  const setItems = useMutation({
    mutationFn: (c: Parameters<typeof setOrganizeItems>[1]) => unwrap(setOrganizeItems(jobId, c)),
    onSuccess: refresh,
    onError: err,
  });
  const apply = useMutation({
    mutationFn: () => unwrap(applyOrganize(jobId)),
    onSuccess: () => (toast.info("Moving files…"), refresh()),
    onError: err,
  });
  const cancel = useMutation({ mutationFn: () => unwrap(cancelOrganize(jobId)), onSuccess: refresh, onError: err });
  const del = useMutation({
    mutationFn: () => unwrap(deleteOrganize(jobId)),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ["organize-jobs"] }), onDeleted()),
    onError: err,
  });

  if (job.isLoading) return <div className="surface h-64 animate-pulse" />;
  if (job.error || !j) return <div className="text-destructive text-sm">{(job.error as Error)?.message}</div>;

  const pct = j.total ? Math.round((j.processed / j.total) * 100) : 0;
  const media = j.options.mode === "jellyfin" || j.options.mode === "emby";
  const total = items.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <div className="surface space-y-4 p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{j.folderName}</span>
            <span className="text-muted-foreground font-mono text-xs">/{j.options.dir}</span>
            <Badge variant="outline">{ORGANIZE_MODES.find((m) => m.value === j.options.mode)?.label}</Badge>
            <Badge variant={JOB_STATUS[j.status]} className="capitalize">
              {busy && <Loader2 className="animate-spin" />}
              {j.status === "ready" ? "review" : j.status}
            </Badge>
          </div>
          <div className="text-muted-foreground mt-1 text-xs">
            {j.total} file(s) · {new Date(j.createdAt).toLocaleString()}
            {j.options.destDir ? ` · into /${j.options.destDir}` : ""}
            {j.message ? ` · ${j.message}` : ""}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {busy && (
            <Button variant="outline" size="sm" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
              <Square className="size-4" /> Stop
            </Button>
          )}
          {j.status === "ready" && (
            <Button
              size="sm"
              onClick={() => confirm(`Move ${items.data?.selected ?? 0} file(s) now?`) && apply.mutate()}
              disabled={apply.isPending || !items.data?.selected}
            >
              <Play className="size-4" /> Apply {items.data?.selected ?? 0} move(s)
            </Button>
          )}
          {!busy && (
            <Button variant="ghost" size="icon" title="Delete this run (files are not touched)" onClick={() => confirm("Delete this run? Files are not touched.") && del.mutate()}>
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
      </div>

      {busy && (
        <div className="space-y-1">
          <Progress value={pct} />
          <div className="text-muted-foreground text-xs tabular-nums">
            {j.status === "analyzing" ? "Analyzing" : "Moving"} {j.processed} / {j.total}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 text-xs">
        {Object.entries(j.counts).map(([k, n]) => (
          <Badge key={k} variant={ITEM_STATUS[k as keyof typeof ITEM_STATUS]} className="capitalize">
            {k}: {n}
          </Badge>
        ))}
      </div>

      {j.status === "ready" && <Replan job={j} onDone={refresh} />}

      <div className="flex flex-wrap items-center gap-2">
        <div className="bg-muted/50 flex flex-wrap rounded-lg p-0.5">
          {filtersFor(media).map((f) => (
            <button
              key={f.value}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs",
                filter === f.value ? "bg-card shadow-card font-medium" : "text-muted-foreground",
              )}
              onClick={() => (setFilter(f.value), setPage(1))}
            >
              {f.label}
            </button>
          ))}
        </div>
        <Input value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} placeholder="Search path, tag, category…" className="h-8 max-w-xs" />
        {j.status === "ready" && (
          <div className="ml-auto flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setItems.mutate({ all: true, selected: true })}>
              Select all
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setItems.mutate({ all: true, selected: false })}>
              Select none
            </Button>
          </div>
        )}
      </div>

      {media && j.status === "ready" && (
        <BulkMediaFix jobId={jobId} filter={filter} search={search} count={total} onDone={refresh} />
      )}

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-muted-foreground text-xs">
            <tr>
              <th className="w-8 p-2" />
              <th className="p-2 text-left font-medium">File → destination</th>
              <th className="hidden p-2 text-left font-medium lg:table-cell">AI</th>
              <th className="w-24 p-2 text-left font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {items.data?.items.map((it) => (
              <Fragment key={it.id}>
                <ItemRow
                  it={it}
                  editable={j.status === "ready"}
                  expanded={open === it.id}
                  onExpand={() => setOpen(open === it.id ? null : it.id)}
                  onSelect={(v) => setItems.mutate({ itemIds: [it.id], selected: v })}
                  onDest={(d) => setItems.mutate({ itemIds: [it.id], dest: d })}
                />
                {open === it.id && (
                  <tr className="bg-muted/20">
                    <td />
                    <td colSpan={3} className="p-3">
                      <Details it={it} />
                      {media && j.status === "ready" && it.status === "ready" && (
                        <div className="mt-3">
                          <MediaEditor key={JSON.stringify(it.analysis?.media ?? null)} jobId={jobId} item={it} onDone={refresh} />
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {items.data && !items.data.items.length && (
              <tr>
                <td colSpan={4} className="text-muted-foreground p-6 text-center text-sm">
                  Nothing here
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Prev
          </Button>
          <span className="tabular-nums">
            {page} / {pages}
          </span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function ItemRow({
  it,
  editable,
  expanded,
  onExpand,
  onSelect,
  onDest,
}: {
  it: OrganizeItemView;
  editable: boolean;
  expanded: boolean;
  onExpand: () => void;
  onSelect: (v: boolean) => void;
  onDest: (d: string | null) => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const a = it.analysis;
  return (
    <tr className="border-t align-top">
      <td className="p-2">
        {editable && it.status === "ready" && it.dest && <Checkbox checked={it.selected} onCheckedChange={(v) => onSelect(!!v)} />}
      </td>
      <td className="min-w-0 p-2">
        <button className="flex w-full min-w-0 items-start gap-1 text-left" onClick={onExpand}>
          {expanded ? <ChevronDown className="mt-0.5 size-3.5 shrink-0" /> : <ChevronRight className="mt-0.5 size-3.5 shrink-0" />}
          <span className="min-w-0 break-all font-mono text-xs">{it.relPath}</span>
          <span className="text-muted-foreground ml-1 shrink-0 text-[11px]">{formatSize(it.size)}</span>
        </button>
        {it.companions.length > 0 && (
          <div className="text-muted-foreground ml-5 text-[11px]">+ {it.companions.map((c) => c.split("/").pop()).join(", ")}</div>
        )}
        {edit !== null ? (
          <div className="mt-1 ml-5 flex gap-1">
            <Input value={edit} onChange={(e) => setEdit(e.target.value)} className="h-7 font-mono text-xs" autoFocus />
            <Button size="icon" variant="ghost" className="size-7" onClick={() => (onDest(edit.trim() || null), setEdit(null))}>
              <Check className="size-3.5" />
            </Button>
            <Button size="icon" variant="ghost" className="size-7" onClick={() => setEdit(null)}>
              <X className="size-3.5" />
            </Button>
          </div>
        ) : (
          <div className="mt-0.5 ml-5 flex items-start gap-1">
            {it.dest ? (
              <>
                <ArrowRight className="text-primary mt-0.5 size-3.5 shrink-0" />
                <span className={cn("break-all font-mono text-xs", it.status === "applied" ? "text-success" : "text-primary")}>{it.dest}</span>
              </>
            ) : (
              it.status === "ready" &&
              (a?.media && ["unknown", "movie", "episode", "music"].includes(a.media.type) ? (
                <span className="text-warning text-xs">not identified — open it to set what it is</span>
              ) : (
                <span className="text-muted-foreground text-xs">stays where it is</span>
              ))
            )}
            {it.destManual && <span className="text-muted-foreground ml-1 text-[10px]">(edited)</span>}
            {editable && it.status === "ready" && (
              <button className="text-muted-foreground hover:text-foreground ml-1" title="Edit destination" onClick={() => setEdit(it.dest ?? it.relPath)}>
                <Pencil className="size-3" />
              </button>
            )}
          </div>
        )}
      </td>
      <td className="hidden max-w-sm p-2 lg:table-cell">
        {a?.category && <div className="text-xs font-medium">{[a.category, a.subcategory].filter(Boolean).join(" › ")}</div>}
        {a?.media && a.media.type !== "unknown" && a.media.title && (
          <div className="text-xs">
            {a.media.type}: {a.media.title}
            {a.media.year ? ` (${a.media.year})` : ""}
            {a.media.season !== undefined ? ` S${a.media.season}E${a.media.episode}` : ""}
            {a.media.source === "ai" && <span className="text-muted-foreground"> · AI</span>}
            {a.media.source === "manual" && <span className="text-muted-foreground"> · set by you</span>}
          </div>
        )}
        {a?.tags?.length ? <div className="text-muted-foreground line-clamp-2 text-[11px]">{a.tags.join(", ")}</div> : null}
        {a?.warnings?.length ? <div className="text-warning line-clamp-2 text-[11px]">{a.warnings.join("; ")}</div> : null}
      </td>
      <td className="p-2">
        <Badge variant={ITEM_STATUS[it.status]} className="capitalize">
          {it.status === "analyzing" && <Loader2 className="animate-spin" />}
          {it.status}
        </Badge>
        {it.cached && <div className="text-muted-foreground mt-0.5 text-[10px]">cached</div>}
      </td>
    </tr>
  );
}

function Details({ it }: { it: OrganizeItemView }) {
  const a = it.analysis;
  return (
    <div className="grid gap-2 text-xs">
      {it.error && <div className="text-destructive">{it.error}</div>}
      {!a && !it.error && <div className="text-muted-foreground">No analysis yet</div>}
      {a?.description && (
        <div>
          <span className="text-muted-foreground">Description: </span>
          {a.description}
        </div>
      )}
      {a?.suggestedName && (
        <div>
          <span className="text-muted-foreground">Suggested name: </span>
          {a.suggestedName}
        </div>
      )}
      {a?.date && (
        <div>
          <span className="text-muted-foreground">Date: </span>
          {a.date.slice(0, 10)}
        </div>
      )}
      {a?.media && (
        <div>
          <span className="text-muted-foreground">Media: </span>
          <code>{JSON.stringify(a.media)}</code>
        </div>
      )}
      {a?.steps?.length ? (
        <div>
          <span className="text-muted-foreground">Analysed with: </span>
          {a.steps.join(", ")}
        </div>
      ) : null}
      {a?.transcript && (
        <details>
          <summary className="text-muted-foreground cursor-pointer">Transcript ({a.transcript.length} chars)</summary>
          <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap">{a.transcript}</p>
        </details>
      )}
      {a?.ocrText && (
        <details>
          <summary className="text-muted-foreground cursor-pointer">OCR text ({a.ocrText.length} chars)</summary>
          <pre className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap font-sans">{a.ocrText}</pre>
        </details>
      )}
      {a?.warnings?.length ? <div className="text-warning">{a.warnings.join("; ")}</div> : null}
    </div>
  );
}

function Replan({ job, onDone }: { job: OrganizeJobView; onDone: () => void }) {
  const [template, setTemplate] = useState(job.options.template);
  const [rename, setRename] = useState(job.options.renameFiles);
  const [destDir, setDestDir] = useState(job.options.destDir);
  const m = useMutation({
    mutationFn: () => unwrap(replanOrganize(job.id, { template, renameFiles: rename, destDir })),
    onSuccess: () => (toast.success("Destinations recomputed"), onDone()),
    onError: (e: any) => toast.error(e.message),
  });
  const ai = job.options.mode === "ai";
  return (
    <div className="bg-muted/30 flex flex-wrap items-end gap-2 rounded-lg border p-3 text-xs">
      <label className="grid gap-1">
        <span className="text-muted-foreground">Target folder</span>
        <Input value={destDir} onChange={(e) => setDestDir(e.target.value)} className="h-8 w-48 font-mono" placeholder="in place" />
      </label>
      {ai && (
        <>
          <label className="grid flex-1 gap-1">
            <span className="text-muted-foreground">Template</span>
            <Input value={template} onChange={(e) => setTemplate(e.target.value)} className="h-8 min-w-48 font-mono" />
          </label>
          <label className="flex items-center gap-2 pb-2">
            <Switch checked={rename} onCheckedChange={setRename} /> AI names
          </label>
        </>
      )}
      <Button size="sm" variant="outline" onClick={() => m.mutate()} disabled={m.isPending}>
        <RefreshCw className={cn("size-4", m.isPending && "animate-spin")} /> Re-plan
      </Button>
    </div>
  );
}
