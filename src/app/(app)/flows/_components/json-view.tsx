"use client";

import { useState } from "react";
import { ChevronRight, Copy } from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";

/**
 * Collapsible JSON tree. Clicking a key copies an expression that reads it
 * (e.g. {{ $node["Disk usage"].targets[0].stdout }}) when `root` is given.
 */
export function JsonView({
  value,
  root,
  className,
  defaultDepth = 2,
}: {
  value: unknown;
  /** expression prefix for copied paths, e.g. `$node["Shell"]` or `$input` */
  root?: string;
  className?: string;
  defaultDepth?: number;
}) {
  if (value === undefined)
    return <div className={cn("text-muted-foreground px-1 py-2 text-xs italic", className)}>no data</div>;
  return (
    <div className={cn("overflow-auto font-mono text-[12px] leading-5", className)}>
      <Node k={null} v={value} path={root ?? ""} depth={0} defaultDepth={defaultDepth} copyable={root !== undefined} />
    </div>
  );
}

const keyPath = (base: string, k: string | number) =>
  typeof k === "number" ? `${base}[${k}]` : /^[A-Za-z_$][\w$]*$/.test(k) ? `${base}.${k}` : `${base}[${JSON.stringify(k)}]`;

function copyExpr(path: string) {
  const expr = `{{ ${path} }}`;
  navigator.clipboard?.writeText(expr).then(
    () => toast.success(`Copied ${expr}`),
    () => toast.error("Clipboard not available"),
  );
}

function Node({
  k,
  v,
  path,
  depth,
  defaultDepth,
  copyable,
}: {
  k: string | number | null;
  v: unknown;
  path: string;
  depth: number;
  defaultDepth: number;
  copyable: boolean;
}) {
  const [open, setOpen] = useState(depth < defaultDepth);
  const isArr = Array.isArray(v);
  const isObj = v !== null && typeof v === "object";
  const label =
    k === null ? null : (
      <button
        type="button"
        className={cn("text-info shrink-0", copyable && "hover:underline")}
        title={copyable ? `Copy {{ ${path} }}` : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (copyable) copyExpr(path);
        }}
      >
        {typeof k === "number" ? k : JSON.stringify(k).slice(1, -1)}
        <span className="text-muted-foreground">: </span>
      </button>
    );

  if (!isObj) {
    return (
      <div className="flex min-w-0 items-start gap-0 pl-4">
        {label}
        <Scalar v={v} />
      </div>
    );
  }
  const entries: [string | number, unknown][] = isArr
    ? (v as unknown[]).map((x, i) => [i, x])
    : Object.entries(v as Record<string, unknown>);
  const summary = isArr ? `[${entries.length}]` : `{${entries.length}}`;
  return (
    <div className={cn(depth > 0 && "pl-4")}>
      <div className="group/row hover:bg-muted/60 -ml-4 flex cursor-pointer items-center rounded" onClick={() => setOpen(!open)}>
        <ChevronRight className={cn("text-muted-foreground size-4 shrink-0 transition-transform", open && "rotate-90")} />
        {label}
        <span className="text-muted-foreground">{summary}</span>
        {copyable && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground ml-2 opacity-0 group-hover/row:opacity-100"
            onClick={(e) => {
              e.stopPropagation();
              navigator.clipboard?.writeText(JSON.stringify(v, null, 2)).then(() => toast.success("Copied JSON"));
            }}
            title="Copy JSON"
          >
            <Copy className="size-3" />
          </button>
        )}
      </div>
      {open && (
        <div>
          {entries.slice(0, 500).map(([ck, cv]) => (
            <Node
              key={String(ck)}
              k={ck}
              v={cv}
              path={keyPath(path, ck)}
              depth={depth + 1}
              defaultDepth={defaultDepth}
              copyable={copyable}
            />
          ))}
          {entries.length > 500 && <div className="text-muted-foreground pl-4">… {entries.length - 500} more</div>}
        </div>
      )}
    </div>
  );
}

function Scalar({ v }: { v: unknown }) {
  const [more, setMore] = useState(false);
  if (v === null) return <span className="text-muted-foreground">null</span>;
  if (typeof v === "boolean") return <span className="text-warning">{String(v)}</span>;
  if (typeof v === "number") return <span className="text-success">{v}</span>;
  const s = String(v);
  const long = s.length > 300 || s.includes("\n");
  if (!long) return <span className="break-all">&quot;{s}&quot;</span>;
  return (
    <span className="min-w-0">
      {more ? (
        <pre className="bg-muted/50 my-0.5 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded px-2 py-1">{s}</pre>
      ) : (
        <span className="break-all">&quot;{s.slice(0, 120).replace(/\n/g, "↵")}…&quot;</span>
      )}
      <button type="button" className="text-primary ml-1 text-[11px]" onClick={() => setMore(!more)}>
        {more ? "less" : `more (${s.length})`}
      </button>
    </span>
  );
}
