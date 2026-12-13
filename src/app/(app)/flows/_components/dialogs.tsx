"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, History, Lock, Play, Plus, RotateCcw, Trash2 } from "lucide-react";

import { getFlowVersion, listFlowVersions } from "@/lib/actions/flows";
import type { CmdGroup, CmdTarget } from "@/lib/actions/commands";
import type { ScriptParam } from "@/lib/commands/template";
import type { FlowDef, FlowSettings, FlowVar } from "@/lib/flows/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { ParamInputs, ParamsEditor } from "../../commands/_components/params";
import { TargetPicker } from "../../commands/_components/target-picker";
import { fmtAgo, unwrap } from "./shared";

/* ------------------------------ flow settings ------------------------------ */

export interface FlowMeta {
  name: string;
  description: string;
  tags: string[];
  params: ScriptParam[];
  vars: FlowVar[];
  settings: FlowSettings;
}

export function FlowSettingsSheet({
  open,
  onOpenChange,
  meta,
  onChange,
  targets,
  groups,
  commands,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  meta: FlowMeta;
  onChange: (m: Partial<FlowMeta>) => void;
  targets: CmdTarget[];
  groups: CmdGroup[];
  commands: string[];
}) {
  const [paramsOpen, setParamsOpen] = useState(false);
  const [tagText, setTagText] = useState("");
  const [reveal, setReveal] = useState<Record<number, boolean>>({});
  const vars = meta.vars;
  const setVar = (i: number, p: Partial<FlowVar>) => onChange({ vars: vars.map((v, j) => (j === i ? { ...v, ...p } : v)) });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>Flow settings</SheetTitle>
          <SheetDescription>Name, inputs, variables and defaults. Changes apply when you save the flow.</SheetDescription>
        </SheetHeader>
        <div className="space-y-6 px-4 pb-8">
          <section className="space-y-3">
            <div className="grid gap-1.5">
              <Label className="text-xs">Name</Label>
              <Input value={meta.name} onChange={(e) => onChange({ name: e.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs">Description</Label>
              <Textarea rows={3} value={meta.description} onChange={(e) => onChange({ description: e.target.value })} />
            </div>
            <div className="grid gap-1.5">
              <Label className="text-xs">Tags</Label>
              <div className="flex flex-wrap items-center gap-1.5">
                {meta.tags.map((t) => (
                  <Badge key={t} variant="secondary" className="gap-1">
                    {t}
                    <button type="button" onClick={() => onChange({ tags: meta.tags.filter((x) => x !== t) })}>
                      ×
                    </button>
                  </Badge>
                ))}
                <Input
                  value={tagText}
                  onChange={(e) => setTagText(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === ",") && tagText.trim()) {
                      e.preventDefault();
                      onChange({ tags: [...new Set([...meta.tags, tagText.trim().toLowerCase()])] });
                      setTagText("");
                    }
                  }}
                  placeholder="add tag…"
                  className="h-7 w-32 text-xs"
                />
              </div>
            </div>
          </section>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">Parameters</h3>
                <p className="text-muted-foreground text-xs">Asked for when the flow runs. Use as <code>{"{{ $params.name }}"}</code>.</p>
              </div>
              <Button variant="outline" size="xs" onClick={() => setParamsOpen(true)}>
                Edit
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {meta.params.length ? (
                meta.params.map((p) => (
                  <Badge key={p.name} variant="outline" className="font-mono">
                    {p.name}
                    {p.required && <span className="text-destructive">*</span>}
                    <span className="text-muted-foreground font-sans">· {p.type}</span>
                  </Badge>
                ))
              ) : (
                <span className="text-muted-foreground text-xs italic">No parameters</span>
              )}
            </div>
            <ParamsEditor open={paramsOpen} onOpenChange={setParamsOpen} params={meta.params} commands={commands} onSave={(p) => onChange({ params: p })} />
          </section>

          <section className="space-y-2">
            <div>
              <h3 className="text-sm font-semibold">Variables</h3>
              <p className="text-muted-foreground text-xs">
                Constants for this flow: <code>{"{{ $vars.name }}"}</code>. Secret values are encrypted and masked in logs. Nodes can change
                them during a run.
              </p>
            </div>
            <div className="space-y-1.5">
              {vars.map((v, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <Input className="h-8 w-[34%] font-mono text-xs" placeholder="name" value={v.name} onChange={(e) => setVar(i, { name: e.target.value })} />
                  <div className="relative flex-1">
                    <Input
                      className="h-8 pr-8 font-mono text-xs"
                      placeholder="value"
                      type={v.secret && !reveal[i] ? "password" : "text"}
                      value={v.value}
                      onChange={(e) => setVar(i, { value: e.target.value })}
                      onFocus={(e) => {
                        if (v.secret && v.value === "••••••••") e.target.select();
                      }}
                    />
                    {v.secret && (
                      <button
                        type="button"
                        className="text-muted-foreground absolute right-2 top-1/2 -translate-y-1/2"
                        onClick={() => setReveal({ ...reveal, [i]: !reveal[i] })}
                      >
                        {reveal[i] ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                      </button>
                    )}
                  </div>
                  <Button
                    variant={v.secret ? "soft" : "ghost"}
                    size="icon-sm"
                    title="Secret"
                    onClick={() => setVar(i, { secret: !v.secret, value: v.secret && v.value === "••••••••" ? "" : v.value })}
                  >
                    <Lock className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon-sm" onClick={() => onChange({ vars: vars.filter((_, j) => j !== i) })}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="xs" onClick={() => onChange({ vars: [...vars, { name: "", value: "" }] })}>
                <Plus /> Add variable
              </Button>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Execution</h3>
            <div className="grid gap-1.5">
              <Label className="text-xs">Default targets for shell nodes</Label>
              <TargetPicker targets={targets} groups={groups} value={meta.settings.targets} onChange={(t) => onChange({ settings: { ...meta.settings, targets: t } })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label className="text-xs">Shell timeout (s)</Label>
                <Input
                  type="number"
                  className="h-8"
                  value={meta.settings.timeoutSec}
                  onChange={(e) => onChange({ settings: { ...meta.settings, timeoutSec: Number(e.target.value) } })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Keep runs (0 = all)</Label>
                <Input
                  type="number"
                  className="h-8"
                  value={meta.settings.keepRuns}
                  onChange={(e) => onChange({ settings: { ...meta.settings, keepRuns: Number(e.target.value) } })}
                />
              </div>
            </div>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/* --------------------------------- run dialog ------------------------------ */

export interface RunOpts {
  params: Record<string, string>;
  usePinned: boolean;
  dryRun: boolean;
}

export function RunDialog({
  open,
  onOpenChange,
  params,
  initial,
  onRun,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  params: ScriptParam[];
  initial: RunOpts;
  onRun: (o: RunOpts) => void;
}) {
  const [o, setO] = useState(initial);
  const [prev, setPrev] = useState(open);
  if (prev !== open) {
    setPrev(open);
    if (open) setO(initial);
  }
  const missing = params.filter((p) => p.required && !(o.params[p.name] ?? p.default));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Run flow</DialogTitle>
          <DialogDescription>Runs the current editor version (saved or not).</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          {params.length ? (
            <ParamInputs params={params} values={o.params} onChange={(p) => setO({ ...o, params: p })} />
          ) : (
            <p className="text-muted-foreground text-sm">This flow has no parameters.</p>
          )}
          <div className="space-y-2">
            <label className="flex items-start gap-2.5 text-sm">
              <Checkbox checked={o.usePinned} onCheckedChange={(v) => setO({ ...o, usePinned: !!v })} className="mt-0.5" />
              <span>
                Use pinned data
                <span className="text-muted-foreground block text-xs">Nodes with pinned output are not executed.</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-sm">
              <Checkbox checked={o.dryRun} onCheckedChange={(v) => setO({ ...o, dryRun: !!v })} className="mt-0.5" />
              <span>
                Dry run
                <span className="text-muted-foreground block text-xs">Shell, HTTP, script and sub-flow nodes show what they would do instead of doing it.</span>
              </span>
            </label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={missing.length > 0} onClick={() => onRun(o)}>
            <Play /> Run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------- versions -------------------------------- */

export function VersionsDialog({
  open,
  onOpenChange,
  flowId,
  current,
  onRestore,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  flowId: string;
  current: number;
  onRestore: (f: FlowDef) => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["flow-versions", flowId, current],
    queryFn: () => unwrap(listFlowVersions(flowId)),
    enabled: open,
  });
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="size-4" /> Version history
          </DialogTitle>
          <DialogDescription>Every save keeps the previous version (last 50). Restoring loads it into the editor — save to keep it.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-1 overflow-auto">
          <div className="bg-primary/5 flex items-center justify-between rounded-lg border px-3 py-2 text-sm">
            <span className="font-medium">v{current}</span>
            <Badge>current</Badge>
          </div>
          {isLoading && <p className="text-muted-foreground p-3 text-sm">Loading…</p>}
          {error && <p className="text-destructive p-3 text-sm">{(error as Error).message}</p>}
          {data?.length === 0 && <p className="text-muted-foreground p-3 text-sm">No earlier versions yet.</p>}
          {data?.map((v) => (
            <div key={v.id} className="hover:bg-accent/50 flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
              <div className="min-w-0">
                <div className="text-sm font-medium">
                  v{v.version} <span className="text-muted-foreground font-normal">· {v.name}</span>
                </div>
                <div className="text-muted-foreground truncate text-xs">
                  {new Date(v.savedAt).toLocaleString()} · {fmtAgo(v.savedAt)}
                  {v.message ? ` · ${v.message}` : ""}
                </div>
              </div>
              <Button
                variant="outline"
                size="xs"
                disabled={busy === v.id}
                onClick={async () => {
                  setBusy(v.id);
                  try {
                    onRestore(await unwrap(getFlowVersion(v.id)));
                    onOpenChange(false);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                <RotateCcw /> Restore
              </Button>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------- save message ------------------------------ */

export function SaveDialog({
  open,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onSave: (message: string) => void;
}) {
  const [msg, setMsg] = useState("");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Save with a note</DialogTitle>
          <DialogDescription>Describe the change; it shows in version history.</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={msg}
          onChange={(e) => setMsg(e.target.value)}
          placeholder="e.g. retry the API call twice"
          onKeyDown={(e) => e.key === "Enter" && (onSave(msg), setMsg(""))}
        />
        <DialogFooter>
          <Button
            onClick={() => {
              onSave(msg);
              setMsg("");
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
