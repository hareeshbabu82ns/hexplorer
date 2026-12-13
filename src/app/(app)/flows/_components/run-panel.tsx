"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  FlaskConical,
  Loader2,
  Play,
  Plus,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";

import { deleteFlowRuns, listFlowRuns } from "@/lib/actions/flows";
import type { ScriptParam } from "@/lib/commands/template";
import type { FlowAssertion, FlowNode, FlowRunView, FlowStep, FlowTest, TestResult } from "@/lib/flows/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ParamInputs } from "../../commands/_components/params";
import { CodeEditor } from "./code-editor";
import { NodeChip } from "./flow-node";
import { JsonView } from "./json-view";
import { fmtAgo, fmtDuration, newId, RunStatusBadge, StatusDot, StepStatusBadge, TRIGGER_META, unwrap } from "./shared";

/* ---------------------------------- trace ---------------------------------- */

export function RunTrace({
  run,
  selectedNode,
  onSelectNode,
  onCancel,
  className,
}: {
  run: FlowRunView | null;
  selectedNode?: string | null;
  onSelectNode?: (id: string) => void;
  onCancel?: () => void;
  className?: string;
}) {
  const [sel, setSel] = useState<number | null>(null);
  if (!run)
    return (
      <div className={cn("text-muted-foreground flex h-full items-center justify-center p-6 text-sm", className)}>
        <div className="text-center">
          <Play className="mx-auto mb-2 size-5 opacity-60" />
          Run the flow (Ctrl+Enter) to see each step here.
        </div>
      </div>
    );
  const steps = run.steps.filter((s) => s.status !== "skipped" || !run.steps.some((x) => x.nodeId === s.nodeId && x.status !== "skipped"));
  const idx = sel ?? (selectedNode ? findLastIndex(steps, (s) => s.nodeId === selectedNode) : -1);
  const step: FlowStep | undefined = steps[idx >= 0 ? idx : steps.length - 1];
  const T = TRIGGER_META[run.trigger];

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs">
        <RunStatusBadge status={run.status} />
        {T && (
          <Badge variant="outline">
            <T.icon /> {T.label}
          </Badge>
        )}
        <span className="text-muted-foreground tabular-nums">{fmtDuration(run.durationMs)}</span>
        <span className="text-muted-foreground">{new Date(run.startedAt).toLocaleTimeString()}</span>
        {run.error && <span className="text-destructive min-w-0 flex-1 truncate" title={run.error}>{run.error}</span>}
        <span className="flex-1" />
        {run.status === "running" && onCancel && (
          <Button size="xs" variant="outline" onClick={onCancel}>
            <Square className="size-3" /> Stop
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="w-60 shrink-0 overflow-auto border-r py-1">
          {steps.map((s, i) => (
            <button
              key={i}
              type="button"
              onClick={() => {
                setSel(i);
                onSelectNode?.(s.nodeId);
              }}
              className={cn(
                "hover:bg-accent flex w-full items-center gap-2 px-3 py-1 text-left text-[12px]",
                step === s && "bg-accent",
                s.status === "skipped" && "opacity-55",
              )}
            >
              <StatusDot status={s.status} />
              <span className="min-w-0 flex-1 truncate">
                <NodeChip node={s} />
              </span>
              {s.iteration !== undefined && <span className="text-muted-foreground font-mono text-[10px]">#{s.iteration}</span>}
              <span className="text-muted-foreground text-[10.5px] tabular-nums">{fmtDuration(s.durationMs)}</span>
            </button>
          ))}
          {run.status !== "running" && run.output !== undefined && (
            <button
              type="button"
              onClick={() => setSel(-2)}
              className={cn("hover:bg-accent mt-1 flex w-full items-center gap-2 border-t px-3 py-1.5 text-left text-[12px] font-medium", sel === -2 && "bg-accent")}
            >
              <CheckCircle2 className="text-success size-3.5" /> Flow output
            </button>
          )}
        </div>
        <div className="min-w-0 flex-1 overflow-auto p-3">
          {sel === -2 ? (
            <div className="grid gap-3 lg:grid-cols-2">
              <Block title="Output">
                <JsonView value={run.output} />
              </Block>
              <Block title="Variables at the end">
                <JsonView value={run.vars} root="$vars" defaultDepth={1} />
              </Block>
            </div>
          ) : step ? (
            <StepDetail step={step} />
          ) : (
            <div className="text-muted-foreground text-sm">Waiting for the first step…</div>
          )}
        </div>
      </div>
    </div>
  );
}

function findLastIndex<T>(arr: T[], fn: (x: T) => boolean) {
  for (let i = arr.length - 1; i >= 0; i--) if (fn(arr[i])) return i;
  return -1;
}

function Block({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 rounded-lg border", className)}>
      <div className="text-muted-foreground border-b px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider">{title}</div>
      <div className="max-h-[50vh] overflow-auto p-1.5">{children}</div>
    </div>
  );
}

export function StepDetail({ step }: { step: FlowStep }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-sm font-semibold">
          <NodeChip node={step} />
        </span>
        <StepStatusBadge status={step.status} />
        {step.branch && <Badge variant="outline">→ {step.branch}</Badge>}
        {(step.attempts ?? 1) > 1 && <Badge variant="warning">{step.attempts} attempts</Badge>}
        {step.iteration !== undefined && <Badge variant="secondary">iteration {step.iteration}</Badge>}
        {step.cmdRunIds?.length ? (
          <a href="/commands" className="text-primary text-[11px] hover:underline">
            {step.cmdRunIds.length} command run(s) in Commands history
          </a>
        ) : null}
      </div>
      {step.error && (
        <pre className="border-destructive/30 bg-destructive/5 text-destructive whitespace-pre-wrap rounded-lg border p-2 text-[12px]">{step.error}</pre>
      )}
      {step.logs.length > 0 && (
        <Block title="Logs">
          <div className="font-mono text-[11.5px] leading-5">
            {step.logs.map((l, i) => (
              <div key={i} className={cn("flex gap-2", l.level === "error" ? "text-destructive" : l.level === "warn" ? "text-warning" : "")}>
                <span className="text-muted-foreground shrink-0 tabular-nums">{new Date(l.at).toLocaleTimeString()}</span>
                <span className="whitespace-pre-wrap break-all">{l.text}</span>
              </div>
            ))}
          </div>
        </Block>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        <Block title="Input">
          <JsonView value={step.input} root="$input" />
        </Block>
        <Block title="Output">
          <JsonView value={step.output} root={`$node[${JSON.stringify(step.name)}]`} />
        </Block>
      </div>
    </div>
  );
}

/* -------------------------------- executions ------------------------------- */

export function Executions({ flowId, onOpen, activeId }: { flowId: string; onOpen: (id: string) => void; activeId?: string | null }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState("all");
  const { data, isLoading } = useQuery({
    queryKey: ["flow-runs", flowId, status],
    queryFn: () => unwrap(listFlowRuns({ flowId, status })),
    refetchInterval: 5000,
  });
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="h-7 w-32 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {["all", "success", "failed", "cancelled", "running"].map((s) => (
              <SelectItem key={s} value={s}>
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-muted-foreground text-xs">{data?.length ?? 0} runs</span>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="xs"
          onClick={async () => {
            await unwrap(deleteFlowRuns({ flowId }));
            qc.invalidateQueries({ queryKey: ["flow-runs"] });
            toast.success("History cleared");
          }}
        >
          <Trash2 /> Clear
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {isLoading && <div className="text-muted-foreground p-3 text-sm">Loading…</div>}
        {data?.length === 0 && <div className="text-muted-foreground p-6 text-center text-sm">No runs yet.</div>}
        <table className="w-full text-[12px]">
          <tbody>
            {data?.map((r) => {
              const T = TRIGGER_META[r.trigger];
              return (
                <tr
                  key={r.id}
                  onClick={() => onOpen(r.id)}
                  className={cn("hover:bg-accent cursor-pointer border-b last:border-0", activeId === r.id && "bg-accent")}
                >
                  <td className="py-1.5 pl-3">
                    <RunStatusBadge status={r.status} />
                  </td>
                  <td className="text-muted-foreground px-2 whitespace-nowrap">
                    {T && (
                      <span className="inline-flex items-center gap-1">
                        <T.icon className="size-3" /> {T.label}
                      </span>
                    )}
                  </td>
                  <td className="px-2 whitespace-nowrap" title={new Date(r.startedAt).toLocaleString()}>
                    {fmtAgo(r.startedAt)}
                  </td>
                  <td className="text-muted-foreground px-2 tabular-nums">{fmtDuration(r.durationMs)}</td>
                  <td className="text-muted-foreground px-2">{r.stepCount} steps</td>
                  <td className="text-destructive max-w-0 truncate px-2 pr-3" title={r.error ?? ""}>
                    {r.error}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ----------------------------------- tests --------------------------------- */

export function TestsPanel({
  tests,
  onChange,
  nodes,
  params,
  results,
  running,
  onRun,
  lastRun,
  onOpenRun,
}: {
  tests: FlowTest[];
  onChange: (t: FlowTest[]) => void;
  nodes: FlowNode[];
  params: ScriptParam[];
  results: TestResult[] | null;
  running: boolean;
  onRun: (ids?: string[]) => void;
  lastRun: FlowRunView | null;
  onOpenRun: (runId: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(tests[0]?.id ?? null);
  const test = tests.find((t) => t.id === openId);
  const set = (id: string, p: Partial<FlowTest>) => onChange(tests.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const resultOf = (id: string) => results?.find((r) => r.testId === id);
  const passed = results?.filter((r) => r.pass).length ?? 0;
  const runnable = nodes.filter((n) => n.type !== "note" && n.type !== "trigger");

  const addTest = () => {
    const t: FlowTest = {
      id: newId(),
      name: `Test ${tests.length + 1}`,
      params: {},
      mocks: {},
      assertions: [{ id: newId(), kind: "flowStatus", expected: "success" }],
    };
    onChange([...tests, t]);
    setOpenId(t.id);
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-64 shrink-0 flex-col border-r">
        <div className="flex items-center gap-1.5 border-b px-2 py-1.5">
          <Button size="xs" onClick={() => onRun()} disabled={running || !tests.length}>
            {running ? <Loader2 className="animate-spin" /> : <FlaskConical />} Run all
          </Button>
          <Button size="xs" variant="outline" onClick={addTest}>
            <Plus /> Test
          </Button>
          {results && (
            <span className={cn("ml-auto text-[11px] font-medium", passed === results.length ? "text-success" : "text-destructive")}>
              {passed}/{results.length}
            </span>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-auto py-1">
          {!tests.length && (
            <div className="text-muted-foreground p-4 text-center text-xs leading-relaxed">
              Tests run the flow with fixed parameters, replace risky nodes with mocked output, and check the result.
            </div>
          )}
          {tests.map((t) => {
            const r = resultOf(t.id);
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setOpenId(t.id)}
                className={cn("hover:bg-accent flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px]", openId === t.id && "bg-accent")}
              >
                {r ? (
                  r.pass ? (
                    <CheckCircle2 className="text-success size-3.5 shrink-0" />
                  ) : (
                    <XCircle className="text-destructive size-3.5 shrink-0" />
                  )
                ) : (
                  <CircleSlash className="text-muted-foreground size-3.5 shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">{t.name}</span>
                {r && <span className="text-muted-foreground text-[10.5px] tabular-nums">{fmtDuration(r.durationMs)}</span>}
              </button>
            );
          })}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-auto p-3">
        {test ? (
          <TestEditor
            key={test.id}
            test={test}
            onChange={(p) => set(test.id, p)}
            onDelete={() => {
              onChange(tests.filter((t) => t.id !== test.id));
              setOpenId(null);
            }}
            onRun={() => onRun([test.id])}
            running={running}
            nodes={runnable}
            params={params}
            result={resultOf(test.id)}
            lastRun={lastRun}
            onOpenRun={onOpenRun}
          />
        ) : (
          <div className="text-muted-foreground flex h-full items-center justify-center text-sm">Select or add a test.</div>
        )}
      </div>
    </div>
  );
}

function TestEditor({
  test,
  onChange,
  onDelete,
  onRun,
  running,
  nodes,
  params,
  result,
  lastRun,
  onOpenRun,
}: {
  test: FlowTest;
  onChange: (p: Partial<FlowTest>) => void;
  onDelete: () => void;
  onRun: () => void;
  running: boolean;
  nodes: FlowNode[];
  params: ScriptParam[];
  result?: TestResult;
  lastRun: FlowRunView | null;
  onOpenRun: (runId: string) => void;
}) {
  const [mockText, setMockText] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(test.mocks).map(([k, v]) => [k, JSON.stringify(v, null, 2)])),
  );
  const [badMock, setBadMock] = useState<Record<string, boolean>>({});
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const setAssert = (id: string, p: Partial<FlowAssertion>) =>
    onChange({ assertions: test.assertions.map((a) => (a.id === id ? { ...a, ...p } : a)) });

  const setMock = (nodeId: string, text: string) => {
    setMockText({ ...mockText, [nodeId]: text });
    try {
      const v = JSON.parse(text);
      setBadMock({ ...badMock, [nodeId]: false });
      onChange({ mocks: { ...test.mocks, [nodeId]: v } });
    } catch {
      setBadMock({ ...badMock, [nodeId]: true });
    }
  };
  const lastOutput = (nodeId: string) => lastRun?.steps.filter((s) => s.nodeId === nodeId && s.output !== undefined).at(-1)?.output;

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex items-center gap-2">
        <Input value={test.name} onChange={(e) => onChange({ name: e.target.value })} className="h-8 max-w-sm font-medium" />
        <Button size="sm" onClick={onRun} disabled={running}>
          {running ? <Loader2 className="animate-spin" /> : <Play />} Run test
        </Button>
        <Button size="icon-sm" variant="ghost" onClick={onDelete} title="Delete test">
          <Trash2 className="size-4" />
        </Button>
      </div>

      {result && (
        <div className={cn("rounded-lg border p-3", result.pass ? "border-success/30 bg-success/5" : "border-destructive/30 bg-destructive/5")}>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium">
            {result.pass ? <CheckCircle2 className="text-success size-4" /> : <XCircle className="text-destructive size-4" />}
            {result.pass ? "Passed" : "Failed"}
            <span className="text-muted-foreground text-xs font-normal">{fmtDuration(result.durationMs)}</span>
            {result.runId && (
              <Button variant="link" size="xs" className="ml-auto h-auto" onClick={() => onOpenRun(result.runId)}>
                Show run on canvas
              </Button>
            )}
          </div>
          {result.error && !result.assertions.length && <div className="text-destructive text-xs">{result.error}</div>}
          <div className="space-y-1">
            {result.assertions.map((a) => (
              <div key={a.id} className="flex items-start gap-2 text-[12px]">
                {a.pass ? <CheckCircle2 className="text-success mt-0.5 size-3.5 shrink-0" /> : <XCircle className="text-destructive mt-0.5 size-3.5 shrink-0" />}
                <span className="font-mono">{a.label}</span>
                <span className="text-muted-foreground truncate">{a.detail}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {params.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider">Parameters</h4>
          <ParamInputs params={params} values={test.params} onChange={(p) => onChange({ params: p })} />
        </section>
      )}

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider">Mocks</h4>
            <p className="text-muted-foreground text-[11px]">These nodes do not execute; the JSON below is used as their output.</p>
          </div>
          <Select
            value=""
            onValueChange={(id) => {
              const init = lastOutput(id) ?? byId.get(id)?.pinned ?? { ok: true, stdout: "", lines: [] };
              setMock(id, JSON.stringify(init, null, 2));
            }}
          >
            <SelectTrigger className="h-7 w-44 text-xs">
              <SelectValue placeholder="+ Mock a node" />
            </SelectTrigger>
            <SelectContent>
              {nodes
                .filter((n) => !(n.id in test.mocks))
                .map((n) => (
                  <SelectItem key={n.id} value={n.id}>
                    {n.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
        {Object.keys(test.mocks).map((id) => (
          <div key={id} className="rounded-lg border">
            <div className="flex items-center justify-between border-b px-2.5 py-1 text-[12px]">
              {byId.get(id) ? <NodeChip node={byId.get(id)!} /> : <span className="text-muted-foreground">deleted node</span>}
              <div className="flex items-center gap-1">
                {badMock[id] && (
                  <span className="text-destructive flex items-center gap-1 text-[11px]">
                    <AlertTriangle className="size-3" /> invalid JSON
                  </span>
                )}
                {lastOutput(id) !== undefined && (
                  <Button variant="ghost" size="xs" className="h-6 text-[11px]" onClick={() => setMock(id, JSON.stringify(lastOutput(id), null, 2))}>
                    Use last output
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-6"
                  onClick={() => {
                    const { [id]: _, ...rest } = test.mocks;
                    onChange({ mocks: rest });
                  }}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </div>
            <div className="p-1.5">
              <CodeEditor value={mockText[id] ?? JSON.stringify(test.mocks[id], null, 2)} onChange={(v) => setMock(id, v)} language="json" minRows={4} maxHeight={240} />
            </div>
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wider">Assertions</h4>
          <Button
            variant="outline"
            size="xs"
            onClick={() => onChange({ assertions: [...test.assertions, { id: newId(), kind: "expr", expr: "$status === 'success'" }] })}
          >
            <Plus /> Assertion
          </Button>
        </div>
        {test.assertions.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center gap-1.5 rounded-lg border p-2">
            <Select value={a.kind} onValueChange={(k) => setAssert(a.id, { kind: k as any })}>
              <SelectTrigger className="h-8 w-36 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="flowStatus">Run status</SelectItem>
                <SelectItem value="nodeStatus">Node status</SelectItem>
                <SelectItem value="expr">Expression</SelectItem>
              </SelectContent>
            </Select>
            {a.kind === "nodeStatus" && (
              <Select value={a.nodeId ?? ""} onValueChange={(v) => setAssert(a.id, { nodeId: v })}>
                <SelectTrigger className="h-8 w-44 text-xs">
                  <SelectValue placeholder="node…" />
                </SelectTrigger>
                <SelectContent>
                  {nodes.map((n) => (
                    <SelectItem key={n.id} value={n.id}>
                      {n.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {a.kind !== "expr" ? (
              <>
                <span className="text-muted-foreground text-xs">is</span>
                <Select value={a.expected ?? "success"} onValueChange={(v) => setAssert(a.id, { expected: v })}>
                  <SelectTrigger className="h-8 w-32 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(a.kind === "flowStatus" ? ["success", "failed"] : ["success", "failed", "skipped"]).map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            ) : (
              <Input
                className="h-8 min-w-60 flex-1 font-mono text-[12px]"
                value={a.expr ?? ""}
                onChange={(e) => setAssert(a.id, { expr: e.target.value })}
                placeholder="$node['Find full disks'].count === 1"
              />
            )}
            <Input
              className="h-8 w-40 text-xs"
              placeholder="label (optional)"
              value={a.label ?? ""}
              onChange={(e) => setAssert(a.id, { label: e.target.value })}
            />
            <Button variant="ghost" size="icon-sm" onClick={() => onChange({ assertions: test.assertions.filter((x) => x.id !== a.id) })}>
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        ))}
        <p className="text-muted-foreground text-[11px]">
          Expressions see <code>$node[&quot;Name&quot;]</code> (outputs), <code>$status</code>, <code>$output</code>, <code>$vars</code>, <code>$steps</code>, <code>$error</code>.
          No assertions = the run must succeed.
        </p>
      </section>
      <details className="text-muted-foreground text-[11px]">
        <summary className="cursor-pointer">
          <ChevronDown className="inline size-3" /> How tests run
        </summary>
        Tests run the current editor version (unsaved changes included). Each test is recorded in Executions with the trigger “editor”.
      </details>
    </div>
  );
}
