"use client";

import {
  Braces,
  CheckCircle2,
  Clock,
  Code2,
  FlaskConical,
  GitBranch,
  GitFork,
  GitMerge,
  Globe,
  Library,
  Loader2,
  Network,
  OctagonX,
  PinIcon,
  Play,
  Repeat,
  ScrollText,
  ShieldCheck,
  SkipForward,
  StickyNote,
  Terminal,
  Timer,
  Workflow,
  XCircle,
  Zap,
  type LucideIcon,
} from "lucide-react";

import type { FlowResult } from "@/lib/actions/flows";
import type { FlowNodeType, RunStatus, StepStatus, TriggerType } from "@/lib/flows/types";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export async function unwrap<T>(p: Promise<FlowResult<T>>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

export const newId = () => Math.random().toString(36).slice(2, 10);

export const NODE_ICONS: Record<FlowNodeType, LucideIcon> = {
  trigger: Zap,
  shell: Terminal,
  code: Code2,
  http: Globe,
  if: GitBranch,
  switch: GitFork,
  loop: Repeat,
  merge: GitMerge,
  set: Braces,
  wait: Timer,
  log: ScrollText,
  assert: ShieldCheck,
  script: Library,
  subflow: Workflow,
  note: StickyNote,
};

/** accent colours per node hue, readable in light and dark */
export const hueStyle = (hue: number) =>
  ({
    "--node-accent": `oklch(0.62 0.16 ${hue})`,
    "--node-accent-soft": `oklch(0.62 0.16 ${hue} / 0.12)`,
  }) as React.CSSProperties;

const RUN_META: Record<RunStatus, { label: string; variant: any; icon: LucideIcon }> = {
  running: { label: "running", variant: "info", icon: Loader2 },
  success: { label: "success", variant: "success", icon: CheckCircle2 },
  failed: { label: "failed", variant: "destructive", icon: XCircle },
  cancelled: { label: "cancelled", variant: "warning", icon: OctagonX },
};

export function RunStatusBadge({ status, className }: { status: RunStatus; className?: string }) {
  const m = RUN_META[status] ?? RUN_META.failed;
  const Icon = m.icon;
  return (
    <Badge variant={m.variant} className={className}>
      <Icon className={status === "running" ? "animate-spin" : undefined} />
      {m.label}
    </Badge>
  );
}

const STEP_META: Record<StepStatus, { label: string; variant: any; icon: LucideIcon }> = {
  running: { label: "running", variant: "info", icon: Loader2 },
  success: { label: "ok", variant: "success", icon: CheckCircle2 },
  failed: { label: "failed", variant: "destructive", icon: XCircle },
  skipped: { label: "skipped", variant: "outline", icon: SkipForward },
  pinned: { label: "pinned", variant: "secondary", icon: PinIcon },
  mocked: { label: "mocked", variant: "secondary", icon: FlaskConical },
};

export function StepStatusBadge({ status }: { status: StepStatus }) {
  const m = STEP_META[status] ?? STEP_META.failed;
  const Icon = m.icon;
  return (
    <Badge variant={m.variant}>
      <Icon className={status === "running" ? "animate-spin" : undefined} />
      {m.label}
    </Badge>
  );
}

export function StatusDot({ status, className }: { status: RunStatus | StepStatus | "idle"; className?: string }) {
  const c =
    status === "success"
      ? "bg-success"
      : status === "failed"
        ? "bg-destructive"
        : status === "running"
          ? "bg-info animate-pulse"
          : status === "cancelled"
            ? "bg-warning"
            : status === "pinned" || status === "mocked"
              ? "bg-primary"
              : "bg-muted-foreground/40";
  return <span className={cn("inline-block size-2 shrink-0 rounded-full", c, className)} />;
}

export const TRIGGER_META: Record<TriggerType, { label: string; icon: LucideIcon }> = {
  manual: { label: "manual", icon: Play },
  schedule: { label: "schedule", icon: Clock },
  webhook: { label: "webhook", icon: Network },
  test: { label: "editor", icon: FlaskConical },
  subflow: { label: "sub-flow", icon: Workflow },
};

export function fmtDuration(ms: number | null | undefined) {
  if (ms == null) return "";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60000);
  return `${m}m ${Math.round((ms % 60000) / 1000)}s`;
}

export function fmtAgo(iso: string | null | undefined) {
  if (!iso) return "";
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 0) {
    const f = -s;
    if (f < 3600) return `in ${Math.max(1, Math.round(f / 60))} min`;
    if (f < 86400) return `in ${Math.round(f / 3600)} h`;
    return new Date(iso).toLocaleString();
  }
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function download(name: string, text: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


export function describeSchedule(s: { type: string; every?: number; minute?: number; hour?: number; weekday?: number } | null) {
  if (!s || s.type === "off") return null;
  const hm = `${String(s.hour ?? 0).padStart(2, "0")}:${String(s.minute ?? 0).padStart(2, "0")}`;
  switch (s.type) {
    case "interval":
      return `every ${s.every ?? 15} min`;
    case "hourly":
      return `hourly at :${String(s.minute ?? 0).padStart(2, "0")}`;
    case "daily":
      return `daily ${hm}`;
    case "weekly":
      return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][s.weekday ?? 0]} ${hm}`;
  }
  return null;
}
