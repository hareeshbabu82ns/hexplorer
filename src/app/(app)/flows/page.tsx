"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Clock,
  Copy,
  Download,
  FlaskConical,
  History,
  Loader2,
  MoreHorizontal,
  Network,
  Play,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
  Workflow,
} from "lucide-react";

import {
  createFlow,
  deleteFlow,
  deleteFlowRuns,
  duplicateFlow,
  exportFlows,
  importFlows,
  listFlowRuns,
  listFlows,
  listFlowTemplates,
  pollFlowRun,
  runFlow,
  setFlowFlags,
} from "@/lib/actions/flows";
import type { FlowRunView, FlowSummary } from "@/lib/flows/types";
import { EmptyState, ErrorBanner, Page, PageHeader, StatCard } from "@/components/app/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useConfirm } from "../commands/_components/confirm";
import { RunTrace } from "./_components/run-panel";
import { describeSchedule, download, fmtAgo, fmtDuration, RunStatusBadge, TRIGGER_META, unwrap } from "./_components/shared";

export default function FlowsPage() {
  const [tab, setTab] = useState("flows");
  const { data: flows, error, isLoading } = useQuery({ queryKey: ["flows"], queryFn: () => unwrap(listFlows()), refetchInterval: 15000 });
  const [newOpen, setNewOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [runView, setRunView] = useState<string | null>(null);

  const stats = useMemo(() => {
    const f = flows ?? [];
    return {
      total: f.length,
      active: f.filter((x) => x.enabled).length,
      scheduled: f.filter((x) => x.enabled && x.schedule).length,
      failing: f.filter((x) => x.lastRun?.status === "failed").length,
    };
  }, [flows]);

  return (
    <Page>
      <PageHeader
        icon={Workflow}
        title="Flows"
        description="Design automations visually: chain shell scripts, JavaScript code, HTTP calls and logic on a canvas, run them on a schedule or webhook, and test them with mocks and assertions."
        actions={
          <>
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload /> Import
            </Button>
            <Button onClick={() => setNewOpen(true)}>
              <Plus /> New flow
            </Button>
          </>
        }
      />
      {error && <ErrorBanner>{(error as Error).message}</ErrorBanner>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Flows" value={stats.total} icon={Workflow} />
        <StatCard label="Active" value={stats.active} icon={Play} tone="success" />
        <StatCard label="Scheduled" value={stats.scheduled} icon={Clock} tone="info" />
        <StatCard label="Last run failed" value={stats.failing} icon={FlaskConical} tone="warning" />
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-5">
        <TabsList>
          <TabsTrigger value="flows" className="gap-1.5">
            <Workflow className="size-4" /> Flows
          </TabsTrigger>
          <TabsTrigger value="runs" className="gap-1.5">
            <History className="size-4" /> Runs
          </TabsTrigger>
        </TabsList>
        <TabsContent value="flows">
          <FlowList flows={flows ?? []} loading={isLoading} onNew={() => setNewOpen(true)} onShowRun={setRunView} />
        </TabsContent>
        <TabsContent value="runs">
          <AllRuns onOpen={setRunView} />
        </TabsContent>
      </Tabs>

      <NewFlowDialog open={newOpen} onOpenChange={setNewOpen} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <RunSheet runId={runView} onClose={() => setRunView(null)} />
    </Page>
  );
}

/* ---------------------------------- list ----------------------------------- */

function FlowList({
  flows,
  loading,
  onNew,
  onShowRun,
}: {
  flows: FlowSummary[];
  loading: boolean;
  onNew: () => void;
  onShowRun: (id: string) => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const [ask, confirmDialog] = useConfirm();
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("all");
  const [status, setStatus] = useState("all");
  const tags = useMemo(() => [...new Set(flows.flatMap((f) => f.tags))].sort(), [flows]);
  const shown = flows.filter(
    (f) =>
      (!q || `${f.name} ${f.description} ${f.tags.join(" ")}`.toLowerCase().includes(q.toLowerCase())) &&
      (tag === "all" || f.tags.includes(tag)) &&
      (status === "all" ||
        (status === "active" && f.enabled) ||
        (status === "inactive" && !f.enabled) ||
        (status === "failing" && f.lastRun?.status === "failed") ||
        (status === "scheduled" && !!f.schedule)),
  );
  const refresh = () => qc.invalidateQueries({ queryKey: ["flows"] });

  const flags = useMutation({
    mutationFn: (a: { id: string; enabled?: boolean; favorite?: boolean }) => unwrap(setFlowFlags(a.id, a)),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });

  const runNow = async (f: FlowSummary) => {
    if (f.lastRun?.status === "running") return;
    const r = await runFlow({ id: f.id });
    if (!r.ok) {
      toast.error(r.error.includes("required") ? `${r.error} — open the flow to run it with parameters` : r.error);
      return;
    }
    toast.success(`Started “${f.name}”`, { action: { label: "View", onClick: () => onShowRun(r.data) } });
    setTimeout(refresh, 1500);
  };

  if (loading)
    return (
      <div className="text-muted-foreground flex items-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" /> Loading…
      </div>
    );
  if (!flows.length)
    return (
      <EmptyState
        icon={Workflow}
        title="No flows yet"
        description="Start from a template — disk alerts, API health checks, container restarts — or a blank canvas."
        action={
          <Button onClick={onNew}>
            <Plus /> New flow
          </Button>
        }
      />
    );

  return (
    <div className="space-y-4">
      {confirmDialog}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <Search className="text-muted-foreground absolute left-3 top-1/2 size-4 -translate-y-1/2" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search flows…" className="pl-9" />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All flows</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="scheduled">Scheduled</SelectItem>
            <SelectItem value="failing">Last run failed</SelectItem>
          </SelectContent>
        </Select>
        {tags.length > 0 && (
          <Select value={tag} onValueChange={setTag}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All tags</SelectItem>
              {tags.map((t) => (
                <SelectItem key={t} value={t}>
                  #{t}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => download(`flows-${new Date().toISOString().slice(0, 10)}.json`, await unwrap(exportFlows(shown.map((f) => f.id))))}
        >
          <Download /> Export {shown.length === flows.length ? "all" : shown.length}
        </Button>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {shown.map((f) => {
          const sched = describeSchedule(f.schedule);
          return (
            <div key={f.id} className={cn("surface group relative flex flex-col p-4 transition-shadow hover:shadow-md", !f.enabled && "opacity-75")}>
              <div className="flex items-start gap-3">
                <span className="bg-primary/10 text-primary flex size-9 shrink-0 items-center justify-center rounded-lg">
                  <Workflow className="size-[18px]" />
                </span>
                <div className="min-w-0 flex-1">
                  <Link href={`/flows/${f.id}`} className="block truncate font-semibold hover:underline">
                    {f.name}
                  </Link>
                  <p className="text-muted-foreground line-clamp-2 min-h-8 text-xs">{f.description || "No description"}</p>
                </div>
                <button
                  type="button"
                  title={f.favorite ? "Unfavorite" : "Favorite"}
                  onClick={() => flags.mutate({ id: f.id, favorite: !f.favorite })}
                  className={cn("text-muted-foreground hover:text-warning", f.favorite && "text-warning")}
                >
                  <Star className={cn("size-4", f.favorite && "fill-current")} />
                </button>
              </div>

              <div className="mb-4 mt-3 flex flex-wrap gap-1.5">
                <Badge variant="outline">{f.nodeCount} nodes</Badge>
                {sched && (
                  <Badge variant="info" title={f.nextRunAt ? `next ${new Date(f.nextRunAt).toLocaleString()}` : undefined}>
                    <Clock /> {sched}
                  </Badge>
                )}
                {f.webhook && (
                  <Badge variant="secondary">
                    <Network /> webhook
                  </Badge>
                )}
                {f.testCount > 0 && (
                  <Badge variant="secondary">
                    <FlaskConical /> {f.testCount} test{f.testCount > 1 ? "s" : ""}
                  </Badge>
                )}
                {f.tags.map((t) => (
                  <Badge key={t} variant="outline" className="text-muted-foreground">
                    #{t}
                  </Badge>
                ))}
              </div>

              <div className="mt-auto flex items-center gap-2 border-t pt-3 text-xs">
                {f.lastRun ? (
                  <button type="button" className="flex min-w-0 items-center gap-1.5" onClick={() => onShowRun(f.lastRun!.id)}>
                    <RunStatusBadge status={f.lastRun.status} />
                    <span className="text-muted-foreground truncate">
                      {fmtAgo(f.lastRun.at)} · {fmtDuration(f.lastRun.durationMs)}
                    </span>
                  </button>
                ) : (
                  <span className="text-muted-foreground">Never run</span>
                )}
                <span className="flex-1" />
                <Switch
                  checked={f.enabled}
                  onCheckedChange={(v) => flags.mutate({ id: f.id, enabled: v })}
                  title={f.enabled ? "Active — schedule & webhook fire" : "Inactive"}
                />
                <Button variant="ghost" size="icon-sm" title="Run now" onClick={() => runNow(f)}>
                  <Play className="size-4" />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm">
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem asChild>
                      <Link href={`/flows/${f.id}`}>
                        <Workflow /> Open editor
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={async () => {
                        const id = await unwrap(duplicateFlow(f.id));
                        refresh();
                        router.push(`/flows/${id}`);
                      }}
                    >
                      <Copy /> Duplicate
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={async () => download(`${f.name.replace(/[^\w.-]+/g, "_")}.flow.json`, await unwrap(exportFlows([f.id])))}
                    >
                      <Download /> Export JSON
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive"
                      onClick={async () => {
                        if (!(await ask({ title: "Delete flow?", body: <>“{f.name}”, its versions and run history are removed.</>, confirm: "Delete" })))
                          return;
                        await unwrap(deleteFlow(f.id));
                        refresh();
                        toast.success("Flow deleted");
                      }}
                    >
                      <Trash2 /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          );
        })}
      </div>
      {!shown.length && <p className="text-muted-foreground text-sm">No flows match the filters.</p>}
    </div>
  );
}

/* ---------------------------------- runs ----------------------------------- */

function AllRuns({ onOpen }: { onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const [ask, confirmDialog] = useConfirm();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const { data, isLoading } = useQuery({
    queryKey: ["flow-runs", "all", q, status],
    queryFn: () => unwrap(listFlowRuns({ q, status, limit: 200 })),
    refetchInterval: 5000,
  });
  return (
    <div className="space-y-3">
      {confirmDialog}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1 sm:max-w-sm">
          <Search className="text-muted-foreground absolute left-3 top-1/2 size-4 -translate-y-1/2" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by flow name…" className="pl-9" />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {["all", "success", "failed", "cancelled", "running"].map((s) => (
              <SelectItem key={s} value={s}>
                {s === "all" ? "All statuses" : s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            if (!(await ask({ title: "Clear all run history?", body: "Every flow's runs are deleted.", confirm: "Clear" }))) return;
            await unwrap(deleteFlowRuns({ all: true }));
            qc.invalidateQueries({ queryKey: ["flow-runs"] });
          }}
        >
          <Trash2 /> Clear history
        </Button>
      </div>
      <div className="surface overflow-hidden">
        {isLoading && <div className="text-muted-foreground p-4 text-sm">Loading…</div>}
        {data?.length === 0 && <div className="text-muted-foreground p-8 text-center text-sm">No runs.</div>}
        {!!data?.length && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-muted-foreground border-b text-left text-xs">
                <tr>
                  <th className="px-4 py-2 font-medium">Status</th>
                  <th className="px-2 py-2 font-medium">Flow</th>
                  <th className="px-2 py-2 font-medium">Trigger</th>
                  <th className="px-2 py-2 font-medium">Started</th>
                  <th className="px-2 py-2 font-medium">Duration</th>
                  <th className="px-2 py-2 font-medium">Steps</th>
                  <th className="px-2 py-2 pr-4 font-medium">Error</th>
                </tr>
              </thead>
              <tbody>
                {data.map((r) => {
                  const T = TRIGGER_META[r.trigger];
                  return (
                    <tr key={r.id} className="hover:bg-accent/50 cursor-pointer border-b last:border-0" onClick={() => onOpen(r.id)}>
                      <td className="px-4 py-2">
                        <RunStatusBadge status={r.status} />
                      </td>
                      <td className="px-2 font-medium">
                        {r.flowId ? (
                          <Link href={`/flows/${r.flowId}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>
                            {r.flowName}
                          </Link>
                        ) : (
                          r.flowName
                        )}
                      </td>
                      <td className="text-muted-foreground px-2 whitespace-nowrap">
                        {T && (
                          <span className="inline-flex items-center gap-1">
                            <T.icon className="size-3.5" /> {T.label}
                          </span>
                        )}
                      </td>
                      <td className="px-2 whitespace-nowrap" title={new Date(r.startedAt).toLocaleString()}>
                        {fmtAgo(r.startedAt)}
                      </td>
                      <td className="text-muted-foreground px-2 tabular-nums">{fmtDuration(r.durationMs)}</td>
                      <td className="text-muted-foreground px-2">
                        {r.stepCount}
                        {r.failedSteps ? <span className="text-destructive"> · {r.failedSteps} failed</span> : null}
                      </td>
                      <td className="text-destructive max-w-xs truncate px-2 pr-4 text-xs" title={r.error ?? ""}>
                        {r.error}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function RunSheet({ runId, onClose }: { runId: string | null; onClose: () => void }) {
  const { data } = useQuery({
    queryKey: ["flow-run", runId],
    queryFn: () => unwrap(pollFlowRun(runId!)),
    enabled: !!runId,
    refetchInterval: (q) => ((q.state.data as FlowRunView | undefined)?.status === "running" ? 800 : false),
  });
  return (
    <Sheet open={!!runId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-4xl">
        <SheetHeader className="border-b">
          <SheetTitle className="flex items-center gap-2">
            {data?.flowName ?? "Run"}
            {data?.flowId && (
              <Button asChild variant="link" size="xs">
                <Link href={`/flows/${data.flowId}`}>open flow</Link>
              </Button>
            )}
          </SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1">{data ? <RunTrace run={data} /> : <div className="text-muted-foreground p-6 text-sm">Loading…</div>}</div>
      </SheetContent>
    </Sheet>
  );
}

/* --------------------------------- dialogs --------------------------------- */

function NewFlowDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { data: templates } = useQuery({ queryKey: ["flow-templates"], queryFn: () => unwrap(listFlowTemplates()), enabled: open });
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState("blank");
  const create = useMutation({
    mutationFn: () => unwrap(createFlow({ name: name.trim(), template: tpl })),
    onSuccess: (id) => {
      qc.invalidateQueries({ queryKey: ["flows"] });
      onOpenChange(false);
      setName("");
      router.push(`/flows/${id}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New flow</DialogTitle>
          <DialogDescription>Pick a starting point. Everything can be changed in the editor.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={templates?.find((t) => t.key === tpl)?.name ?? "Flow name"}
            onKeyDown={(e) => e.key === "Enter" && create.mutate()}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            {templates?.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTpl(t.key)}
                className={cn(
                  "rounded-xl border p-3 text-left transition-colors",
                  tpl === t.key ? "border-primary bg-primary/5 ring-primary/30 ring-2" : "hover:bg-accent/50",
                )}
              >
                <div className="text-sm font-medium">{t.name}</div>
                <div className="text-muted-foreground text-xs">{t.description}</div>
              </button>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending}>
            {create.isPending ? <Loader2 className="animate-spin" /> : <Plus />} Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [text, setText] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const imp = useMutation({
    mutationFn: () => unwrap(importFlows(text)),
    onSuccess: (ids) => {
      qc.invalidateQueries({ queryKey: ["flows"] });
      onOpenChange(false);
      setText("");
      toast.success(`Imported ${ids.length} flow(s) — they start inactive`);
      if (ids.length === 1) router.push(`/flows/${ids[0]}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import flows</DialogTitle>
          <DialogDescription>Paste exported JSON or pick a .json file. Secret variables are not part of exports — set them again after importing.</DialogDescription>
        </DialogHeader>
        <Textarea rows={12} className="font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder='[{ "name": "…", "nodes": [...], "edges": [...] }]' />
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) setText(await f.text());
            e.target.value = "";
          }}
        />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => file.current?.click()}>
            <Upload /> Choose file
          </Button>
          <Button onClick={() => imp.mutate()} disabled={!text.trim() || imp.isPending}>
            Import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
