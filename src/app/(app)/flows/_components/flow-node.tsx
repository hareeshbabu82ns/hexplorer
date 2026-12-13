"use client";

import { createContext, memo, useContext } from "react";
import { Handle, NodeResizer, NodeToolbar, Position, type Node, type NodeProps } from "@xyflow/react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Copy, FlaskConical, Pin, Play, Power, RotateCcw, Trash2 } from "lucide-react";

import { NODE_SPECS, nodeOutputs, type FlowNode, type StepStatus } from "@/lib/flows/types";
import { cn } from "@/lib/utils";
import { describeSchedule, fmtDuration, hueStyle, NODE_ICONS } from "./shared";

export type RFData = { node: FlowNode };
export type RFNode = Node<RFData>;

export interface NodeRunInfo {
  status: StepStatus;
  count: number;
  durationMs: number | null;
  error?: string;
}

export interface CanvasApi {
  runInfo: Map<string, NodeRunInfo>;
  problems: Map<string, string>;
  testNode: (id: string) => void;
  toggleDisabled: (id: string) => void;
  duplicate: (id: string) => void;
  remove: (id: string) => void;
  updateNote: (id: string, size: { w: number; h: number }) => void;
}

export const CanvasContext = createContext<CanvasApi | null>(null);

/** one line summary shown under the node title */
export function nodeSummary(n: FlowNode): string {
  const c = n.config ?? {};
  const first = (s: unknown) => String(s ?? "").split("\n").find((l) => l.trim() && !l.trim().startsWith("//") && !l.trim().startsWith("#"))?.trim() ?? "";
  switch (n.type) {
    case "trigger": {
      const parts = ["manual"];
      const s = describeSchedule(c.schedule);
      if (s) parts.push(s);
      if (c.webhook) parts.push("webhook");
      return parts.join(" · ");
    }
    case "shell":
      return `${c.interpreter && c.interpreter !== "bash" ? c.interpreter + ": " : "$ "}${first(c.command)}`;
    case "code":
      return first(c.code);
    case "http":
      return `${c.method ?? "GET"} ${c.url ?? ""}`;
    case "if":
      return c.condition ?? "";
    case "switch":
      return c.value ?? "";
    case "loop":
      return `each of ${c.items || "$input"}${Number(c.concurrency) > 1 ? ` ×${c.concurrency}` : ""}`;
    case "merge":
      return `combine as ${c.mode ?? "object"}`;
    case "set":
      return (c.fields ?? []).map((f: any) => (f.asVar ? `$vars.${f.name}` : f.name)).filter(Boolean).join(", ");
    case "wait":
      return `${c.seconds ?? 0}s`;
    case "log":
      return first(c.message);
    case "assert":
      return c.condition ?? "";
    case "script":
      return c.scriptName ?? (c.scriptId ? "saved script" : "pick a script");
    case "subflow":
      return c.flowName ?? (c.flowId ? "flow" : "pick a flow");
    default:
      return "";
  }
}

const ringFor = (s?: StepStatus) =>
  s === "success"
    ? "ring-success/70"
    : s === "failed"
      ? "ring-destructive/80"
      : s === "running"
        ? "ring-info animate-pulse"
        : s === "pinned" || s === "mocked"
          ? "ring-primary/60"
          : s === "skipped"
            ? "ring-muted-foreground/30"
            : "ring-transparent";

export const FlowNodeView = memo(function FlowNodeView({ id, data, selected }: NodeProps<RFNode>) {
  const api = useContext(CanvasContext);
  const n = data.node;
  const spec = NODE_SPECS[n.type];
  const Icon = NODE_ICONS[n.type];
  const info = api?.runInfo.get(id);
  const problem = api?.problems.get(id);
  const outs = nodeOutputs(n);
  const summary = nodeSummary(n);
  const isTrigger = n.type === "trigger";

  return (
    <div
      style={hueStyle(spec.hue)}
      className={cn(
        "bg-card text-card-foreground group/node relative w-[230px] rounded-xl border shadow-sm ring-2 ring-offset-0 transition-shadow",
        ringFor(info?.status),
        selected && "border-primary shadow-md",
        n.disabled && "opacity-55",
        info?.status === "skipped" && "opacity-60",
        isTrigger && "rounded-l-[28px]",
      )}
    >
      <NodeToolbar isVisible={selected} position={Position.Top} className="flex gap-0.5 rounded-lg border bg-card p-0.5 shadow-md">
        {!isTrigger && (
          <ToolBtn title="Test this node" onClick={() => api?.testNode(id)}>
            <Play className="size-3.5" />
          </ToolBtn>
        )}
        {!isTrigger && (
          <ToolBtn title={n.disabled ? "Enable" : "Disable"} onClick={() => api?.toggleDisabled(id)}>
            <Power className="size-3.5" />
          </ToolBtn>
        )}
        {!isTrigger && (
          <ToolBtn title="Duplicate (Ctrl+D)" onClick={() => api?.duplicate(id)}>
            <Copy className="size-3.5" />
          </ToolBtn>
        )}
        <ToolBtn title="Delete (Del)" onClick={() => api?.remove(id)} danger>
          <Trash2 className="size-3.5" />
        </ToolBtn>
      </NodeToolbar>

      {spec.inputs && (
        <Handle
          type="target"
          position={Position.Left}
          id="in"
          className="!bg-card !size-3 !border-2 !border-[var(--node-accent)]"
        />
      )}

      <div className="flex items-start gap-2.5 p-2.5">
        <span
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg",
            isTrigger && "rounded-full",
          )}
          style={{ background: "var(--node-accent-soft)", color: "var(--node-accent)" }}
        >
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <div className="truncate text-[13px] font-semibold leading-5">{n.name}</div>
            {n.pinned !== undefined && <Pin className="text-primary size-3 shrink-0" />}
            {(n.retry?.times ?? 0) > 0 && <RotateCcw className="text-muted-foreground size-3 shrink-0" />}
            {problem && (
              <span title={problem}>
                <AlertTriangle className="text-warning size-3.5 shrink-0" />
              </span>
            )}
          </div>
          <div className="text-muted-foreground truncate text-[11px] leading-4">{spec.label}</div>
          {summary && (
            <div className="text-muted-foreground/90 mt-1 truncate font-mono text-[10.5px] leading-4" title={summary}>
              {summary}
            </div>
          )}
        </div>
      </div>

      {info && (
        <div
          className={cn(
            "flex items-center justify-between border-t px-2.5 py-1 text-[10.5px]",
            info.status === "failed" ? "text-destructive" : "text-muted-foreground",
          )}
          title={info.error}
        >
          <span className="truncate">
            {info.status === "failed" && info.error ? info.error : info.status}
            {info.count > 1 ? ` · ${info.count}×` : ""}
          </span>
          <span className="tabular-nums">{fmtDuration(info.durationMs)}</span>
        </div>
      )}

      {/* output handles, stacked on the right with labels for branches */}
      {outs.map((o, i) => {
        const pct = `${outs.length === 1 ? 50 : 28 + (i * 60) / (outs.length - 1)}%`;
        return (
          <div key={o.id}>
            {o.label && (
              <span
                className={cn(
                  "pointer-events-none absolute right-3 -translate-y-1/2 rounded px-1 text-[9.5px] font-medium",
                  o.id === "error" ? "text-destructive" : o.id === "false" ? "text-muted-foreground" : "text-[var(--node-accent)]",
                )}
                style={{ top: pct }}
              >
                {o.label}
              </span>
            )}
            <Handle
              type="source"
              position={Position.Right}
              id={o.id}
              style={{ top: pct }}
              className={cn(
                "!size-3 !border-2 !border-card",
                o.id === "error" ? "!bg-destructive" : o.id === "false" ? "!bg-muted-foreground" : "!bg-[var(--node-accent)]",
              )}
            />
          </div>
        );
      })}
      {outs.length > 3 && <div style={{ height: (outs.length - 3) * 18 }} />}
    </div>
  );
});

function ToolBtn({
  children,
  title,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  title: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "hover:bg-accent flex size-7 items-center justify-center rounded-md",
        danger && "hover:bg-destructive/10 hover:text-destructive",
      )}
    >
      {children}
    </button>
  );
}

export const NoteNodeView = memo(function NoteNodeView({ id, data, selected }: NodeProps<RFNode>) {
  const api = useContext(CanvasContext);
  const n = data.node;
  const size = n.size ?? { w: 280, h: 150 };
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-lg border border-amber-300/70 bg-amber-50 text-amber-950 shadow-sm dark:border-amber-400/30 dark:bg-amber-950/40 dark:text-amber-100",
        selected && "ring-primary ring-2",
      )}
      style={{ width: size.w, height: size.h }}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={80}
        onResizeEnd={(_, p) => api?.updateNote(id, { w: Math.round(p.width), h: Math.round(p.height) })}
      />
      <NodeToolbar isVisible={selected} position={Position.Top} className="rounded-lg border bg-card p-0.5 shadow-md">
        <ToolBtn title="Delete" onClick={() => api?.remove(id)} danger>
          <Trash2 className="size-3.5" />
        </ToolBtn>
      </NodeToolbar>
      <div className="prose-sm h-full overflow-auto px-3 py-2 text-[12px] leading-relaxed [&_code]:rounded [&_code]:bg-black/5 [&_code]:px-1 [&_h1]:text-sm [&_h1]:font-semibold [&_h2]:text-[13px] [&_h2]:font-semibold [&_li]:ml-4 [&_li]:list-disc [&_p]:my-1">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{String(n.config?.text ?? "")}</ReactMarkdown>
      </div>
    </div>
  );
});

export const nodeTypes = { flow: FlowNodeView, note: NoteNodeView };

/** small badge used in lists for a node */
export function NodeChip({ node }: { node: Pick<FlowNode, "type" | "name"> }) {
  const Icon = NODE_ICONS[node.type] ?? FlaskConical;
  const spec = NODE_SPECS[node.type];
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" style={hueStyle(spec?.hue ?? 0)}>
      <Icon className="size-3.5 shrink-0" style={{ color: "var(--node-accent)" }} />
      <span className="truncate">{node.name}</span>
    </span>
  );
}
