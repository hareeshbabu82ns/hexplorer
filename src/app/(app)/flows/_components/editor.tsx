"use client";

import "@xyflow/react/dist/style.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FlaskConical,
  History,
  LayoutGrid,
  Loader2,
  MoreHorizontal,
  PanelLeft,
  Play,
  Redo2,
  Save,
  Settings2,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";

import { listCmdTargets } from "@/lib/actions/commands";
import {
  cancelFlowRunAction,
  deleteFlow,
  duplicateFlow,
  exportFlows,
  getFlow,
  listFlowPickers,
  pollFlowRun,
  runFlow,
  runFlowTests,
  saveFlow,
  setFlowFlags,
  setFlowWebhook,
  testFlowNode,
} from "@/lib/actions/flows";
import {
  NODE_SPECS,
  nodeOutputs,
  uniqueName,
  validateFlow,
  type FlowDef,
  type FlowEdge,
  type FlowInput,
  type FlowNode,
  type FlowNodeType,
  type FlowRunView,
  type TestResult,
} from "@/lib/flows/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useConfirm } from "../../commands/_components/confirm";
import { FlowSettingsSheet, RunDialog, SaveDialog, VersionsDialog, type FlowMeta, type RunOpts } from "./dialogs";
import { CanvasContext, nodeTypes, type CanvasApi, type NodeRunInfo, type RFNode } from "./flow-node";
import { Inspector, type InspectorCtx } from "./inspector";
import { DRAG_TYPE, Palette } from "./palette";
import { Executions, RunTrace, TestsPanel } from "./run-panel";
import { download, newId, unwrap } from "./shared";

/* -------------------------------- converters ------------------------------- */

const toRFNode = (n: FlowNode): RFNode => ({
  id: n.id,
  type: n.type === "note" ? "note" : "flow",
  position: n.position,
  data: { node: n },
  ...(n.type === "note" ? { zIndex: -1, style: { width: n.size?.w ?? 280, height: n.size?.h ?? 150 } } : {}),
});

const toRFEdge = (e: FlowEdge): Edge => ({
  id: e.id,
  source: e.source,
  target: e.target,
  sourceHandle: e.sourceHandle,
  targetHandle: "in",
});

const fromRF = (nodes: RFNode[], edges: Edge[]): { nodes: FlowNode[]; edges: FlowEdge[] } => ({
  nodes: nodes.map((n) => ({ ...n.data.node, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } })),
  edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? "out" })),
});

type Snapshot = { nodes: FlowNode[]; edges: FlowEdge[] };

function buildDraft(
  id: string,
  meta: FlowMeta & { enabled: boolean; favorite: boolean; tests: FlowDef["tests"] },
  nodes: RFNode[],
  edges: Edge[],
): FlowInput & { id: string } {
  return {
    id,
    name: meta.name,
    description: meta.description,
    tags: meta.tags,
    params: meta.params,
    vars: meta.vars,
    settings: meta.settings,
    tests: meta.tests,
    enabled: meta.enabled,
    favorite: meta.favorite,
    ...fromRF(nodes, edges),
  };
}

/** identity of the saved content (flags are saved instantly, so they don't count) */
const keyOf = (d: FlowInput) => JSON.stringify({ ...d, enabled: undefined, favorite: undefined });

/** downstream reachability (for cycle checks) */
function reaches(edges: { source: string; target: string }[], from: string, to: string) {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of edges) if (e.source === id) stack.push(e.target);
  }
  return false;
}

/** simple layered layout: x by longest path from the trigger, y spread within a layer */
function autoLayout(nodes: FlowNode[], edges: FlowEdge[]): FlowNode[] {
  const layer = new Map<string, number>();
  const work = nodes.filter((n) => n.type !== "note");
  const indeg = new Map(work.map((n) => [n.id, 0]));
  for (const e of edges) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
  const queue = work.filter((n) => !indeg.get(n.id)).map((n) => n.id);
  for (const id of queue) layer.set(id, 0);
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of edges.filter((x) => x.source === id)) {
      layer.set(e.target, Math.max(layer.get(e.target) ?? 0, (layer.get(id) ?? 0) + 1));
      indeg.set(e.target, (indeg.get(e.target) ?? 1) - 1);
      if (!indeg.get(e.target)) queue.push(e.target);
    }
  }
  const cols = new Map<number, FlowNode[]>();
  for (const n of work) {
    const l = layer.get(n.id) ?? 0;
    cols.set(l, [...(cols.get(l) ?? []), n]);
  }
  const pos = new Map<string, { x: number; y: number }>();
  for (const [l, list] of cols) {
    list.sort((a, b) => a.position.y - b.position.y);
    list.forEach((n, i) => pos.set(n.id, { x: 60 + l * 290, y: 160 + (i - (list.length - 1) / 2) * 150 }));
  }
  return nodes.map((n) => (pos.has(n.id) ? { ...n, position: pos.get(n.id)! } : n));
}

/* ---------------------------------- editor --------------------------------- */

export function FlowEditor({ id }: { id: string }) {
  const { data, error, isLoading } = useQuery({ queryKey: ["flow", id], queryFn: () => unwrap(getFlow(id)), refetchOnWindowFocus: false });
  if (error)
    return (
      <div className="p-8">
        <div className="border-destructive/25 bg-destructive/5 text-destructive rounded-xl border px-4 py-3 text-sm">{(error as Error).message}</div>
        <Button asChild variant="link" className="mt-3 px-0">
          <Link href="/flows">
            <ArrowLeft /> Back to flows
          </Link>
        </Button>
      </div>
    );
  if (isLoading || !data)
    return (
      <div className="text-muted-foreground flex h-[60vh] items-center justify-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" /> Loading flow…
      </div>
    );
  return (
    <ReactFlowProvider>
      <EditorInner key={data.id} initial={data} />
    </ReactFlowProvider>
  );
}

function EditorInner({ initial }: { initial: FlowDef }) {
  const router = useRouter();
  const qc = useQueryClient();
  const rf = useReactFlow();
  const { resolvedTheme } = useTheme();
  const [ask, confirmDialog] = useConfirm();

  const [meta, setMeta] = useState<FlowMeta & { enabled: boolean; favorite: boolean; version: number; webhookToken: string | null; tests: FlowDef["tests"] }>(() => ({
    name: initial.name,
    description: initial.description,
    tags: initial.tags,
    params: initial.params,
    vars: initial.vars,
    settings: initial.settings,
    enabled: initial.enabled,
    favorite: initial.favorite,
    version: initial.version,
    webhookToken: initial.webhookToken,
    tests: initial.tests,
  }));
  const [nodes, setNodes] = useState<RFNode[]>(() => initial.nodes.map(toRFNode));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [edges, setEdges] = useState<Edge[]>(() => initial.edges.map(toRFEdge));

  const { data: tdata } = useQuery({ queryKey: ["cmd-targets"], queryFn: async () => {
    const r = await listCmdTargets();
    if (!r.ok) throw new Error(r.error);
    return r.data;
  } });
  const { data: pickers } = useQuery({ queryKey: ["flow-pickers"], queryFn: () => unwrap(listFlowPickers()) });

  /* ----------------------------- serialization ---------------------------- */

  const draft = useCallback(() => buildDraft(initial.id, meta, nodes, edges), [nodes, edges, meta, initial.id]);
  const [savedKey, setSavedKey] = useState(() => keyOf(draft()));
  const currentKey = useMemo(() => keyOf(draft()), [draft]);
  const dirty = currentKey !== savedKey;

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  /* --------------------------------- undo --------------------------------- */

  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastCp = useRef(0);
  const [hist, setHist] = useState({ past: 0, future: 0 });
  const syncHist = () => setHist({ past: past.current.length, future: future.current.length });
  const snapshot = useCallback((): Snapshot => fromRF(nodes, edges), [nodes, edges]);
  const checkpoint = useCallback(
    (throttle = false) => {
      if (throttle && Date.now() - lastCp.current < 1200) return;
      lastCp.current = Date.now();
      past.current.push(snapshot());
      if (past.current.length > 100) past.current.shift();
      future.current = [];
      syncHist();
    },
    [snapshot],
  );
  const restore = (s: Snapshot) => {
    setNodes(s.nodes.map(toRFNode));
    setEdges(s.edges.map(toRFEdge));
  };
  const undo = () => {
    const s = past.current.pop();
    if (!s) return;
    future.current.push(snapshot());
    restore(s);
    syncHist();
  };
  const redo = () => {
    const s = future.current.pop();
    if (!s) return;
    past.current.push(snapshot());
    restore(s);
    syncHist();
  };

  /* -------------------------------- graph ops ------------------------------ */

  const selected = nodes.filter((n) => n.selected);
  const selectedNode = selected.length === 1 ? selected[0] : null;

  const onNodesChange = useCallback(
    (changes: NodeChange<RFNode>[]) => {
      // never delete the trigger with the keyboard
      const filtered = changes.filter((c) => !(c.type === "remove" && nodes.find((n) => n.id === c.id)?.data.node.type === "trigger"));
      if (filtered.some((c) => c.type === "remove")) checkpoint();
      setNodes((ns) => applyNodeChanges(filtered, ns));
    },
    [nodes, checkpoint],
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      if (changes.some((c) => c.type === "remove")) checkpoint();
      setEdges((es) => applyEdgeChanges(changes, es));
    },
    [checkpoint],
  );

  const isValidConnection = useCallback(
    (c: Connection | Edge) => {
      if (!c.source || !c.target || c.source === c.target) return false;
      const target = nodes.find((n) => n.id === c.target)?.data.node;
      if (!target || !NODE_SPECS[target.type].inputs) return false;
      if (edges.some((e) => e.source === c.source && e.target === c.target && (e.sourceHandle ?? "out") === (c.sourceHandle ?? "out"))) return false;
      return !reaches(edges, c.target, c.source);
    },
    [nodes, edges],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      checkpoint();
      setEdges((es) =>
        addEdge({ ...c, id: `e-${newId()}`, targetHandle: "in", sourceHandle: c.sourceHandle ?? "out" }, es),
      );
    },
    [checkpoint],
  );

  const updateNode = useCallback(
    (id: string, patch: Partial<FlowNode>) => {
      checkpoint(true);
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id !== id) return n;
          const node = { ...n.data.node, ...patch };
          return { ...n, data: { node } };
        }),
      );
      // remove edges from handles that no longer exist (switch cases, error branch)
      if (patch.config || patch.onError) {
        setEdges((es) => {
          const n = nodes.find((x) => x.id === id)?.data.node;
          if (!n) return es;
          const outs = new Set(nodeOutputs({ ...n, ...patch }).map((o) => o.id));
          return es.filter((e) => e.source !== id || outs.has(e.sourceHandle ?? "out"));
        });
      }
    },
    [checkpoint, nodes],
  );

  const addNode = useCallback(
    (type: FlowNodeType, at?: { x: number; y: number }) => {
      checkpoint();
      const spec = NODE_SPECS[type];
      const taken = nodes.map((n) => n.data.node.name);
      const from = !at && selectedNode && selectedNode.data.node.type !== "note" ? selectedNode : null;
      let position = at;
      if (!position && from) {
        const siblings = edges.filter((e) => e.source === from.id).length;
        position = { x: from.position.x + 290, y: from.position.y + siblings * 130 };
      }
      if (!position) {
        const el = document.querySelector(".react-flow");
        const r = el?.getBoundingClientRect();
        position = rf.screenToFlowPosition({ x: (r?.left ?? 0) + (r?.width ?? 800) / 2 - 115, y: (r?.top ?? 0) + (r?.height ?? 600) / 2 - 40 });
      }
      const node: FlowNode = {
        id: `n${newId()}`,
        type,
        name: uniqueName(type === "note" ? "Note" : type === "trigger" ? "Start" : spec.label, taken),
        position,
        config: spec.defaults(),
        ...(type === "note" ? { size: { w: 280, h: 150 } } : {}),
      };
      setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { ...toRFNode(node), selected: true }]);
      if (from && spec.inputs) {
        const handle = nodeOutputs(from.data.node).find((o) => o.id !== "error")?.id ?? "out";
        setEdges((es) => [...es, toRFEdge({ id: `e-${newId()}`, source: from.id, sourceHandle: handle, target: node.id })]);
      }
    },
    [checkpoint, nodes, edges, selectedNode, rf],
  );

  const removeNodes = useCallback(
    (ids: string[]) => {
      const del = ids.filter((id) => nodes.find((n) => n.id === id)?.data.node.type !== "trigger");
      if (!del.length) return toast.error("The trigger node cannot be deleted");
      checkpoint();
      setNodes((ns) => ns.filter((n) => !del.includes(n.id)));
      setEdges((es) => es.filter((e) => !del.includes(e.source) && !del.includes(e.target)));
    },
    [nodes, checkpoint],
  );

  const clipboard = useRef<Snapshot | null>(null);
  const copySelection = useCallback(() => {
    const ids = new Set(nodes.filter((n) => n.selected && n.data.node.type !== "trigger").map((n) => n.id));
    if (!ids.size) return;
    const g = fromRF(nodes.filter((n) => ids.has(n.id)), edges.filter((e) => ids.has(e.source) && ids.has(e.target)));
    clipboard.current = g;
    try {
      localStorage.setItem("hexplorer.flows.clipboard", JSON.stringify(g));
    } catch {}
    toast.success(`Copied ${ids.size} node(s)`);
  }, [nodes, edges]);

  const paste = useCallback(
    (src?: Snapshot | null, offset = 40) => {
      let g = src ?? clipboard.current;
      if (!g) {
        try {
          g = JSON.parse(localStorage.getItem("hexplorer.flows.clipboard") || "null");
        } catch {}
      }
      if (!g?.nodes.length) return;
      checkpoint();
      const map = new Map<string, string>();
      const taken = nodes.map((n) => n.data.node.name);
      const fresh = g.nodes.map((n) => {
        const nid = `n${newId()}`;
        map.set(n.id, nid);
        const name = uniqueName(n.name, taken);
        taken.push(name);
        return { ...n, id: nid, name, position: { x: n.position.x + offset, y: n.position.y + offset } };
      });
      const fe = g.edges.map((e) => ({ ...e, id: `e-${newId()}`, source: map.get(e.source)!, target: map.get(e.target)! }));
      setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), ...fresh.map((n) => ({ ...toRFNode(n), selected: true }))]);
      setEdges((es) => [...es, ...fe.map(toRFEdge)]);
    },
    [nodes, checkpoint],
  );

  const duplicateIds = useCallback(
    (ids: string[]) => {
      const set = new Set(ids);
      const g = fromRF(
        nodes.filter((n) => set.has(n.id) && n.data.node.type !== "trigger"),
        edges.filter((e) => set.has(e.source) && set.has(e.target)),
      );
      paste(g, 50);
    },
    [nodes, edges, paste],
  );

  const tidy = () => {
    checkpoint();
    const g = fromRF(nodes, edges);
    const laid = autoLayout(g.nodes, g.edges);
    setNodes((ns) => ns.map((n) => ({ ...n, position: laid.find((x) => x.id === n.id)!.position })));
    setTimeout(() => rf.fitView({ padding: 0.2, duration: 300 }), 50);
  };

  /* ---------------------------------- runs --------------------------------- */

  const [run, setRun] = useState<FlowRunView | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [runOpts, setRunOpts] = useState<RunOpts>({ params: {}, usePinned: true, dryRun: false });
  const [testingNode, setTestingNode] = useState<string | null>(null);
  const [panel, setPanel] = useState<"run" | "executions" | "tests" | "problems">("run");
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelH, setPanelH] = useState(280);
  const [paletteOpen, setPaletteOpen] = useState(true);
  // pending poll timers (a stable Set, cleared on unmount)
  const [timers] = useState(() => new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => timers.forEach(clearTimeout), [timers]);

  const watch = useCallback((runId: string, apply: (v: FlowRunView) => void, done?: (v: FlowRunView) => void) => {
    const tick = async () => {
      const r = await pollFlowRun(runId);
      if (!r.ok) return toast.error(r.error);
      apply(r.data);
      if (r.data.status === "running") {
        const t = setTimeout(tick, 600);
        timers.add(t);
      } else done?.(r.data);
    };
    void tick();
  }, [timers]);

  const startRun = async (o: RunOpts) => {
    setRunOpen(false);
    setRunOpts(o);
    const problems = validateFlow(fromRF(nodes, edges));
    if (problems.length) {
      toast.error(problems[0]);
      setPanel("problems");
      setPanelOpen(true);
      return;
    }
    const r = await runFlow({ draft: draft(), params: o.params, usePinned: o.usePinned, dryRun: o.dryRun });
    if (!r.ok) return toast.error(r.error);
    setPanel("run");
    setPanelOpen(true);
    watch(r.data, setRun, (v) => {
      qc.invalidateQueries({ queryKey: ["flow-runs"] });
      if (v.status === "success") toast.success(`Run finished in ${(v.durationMs ?? 0) / 1000}s`);
      else if (v.status === "failed") toast.error(v.error ?? "Run failed");
    });
  };
  const requestRun = () => {
    if (meta.params.length) setRunOpen(true);
    else void startRun({ ...runOpts, params: {} });
  };

  const openRun = async (runId: string) => {
    setPanel("run");
    setPanelOpen(true);
    watch(runId, setRun);
  };

  const testNode = useCallback(
    async (nodeId: string) => {
      const g = fromRF(nodes, edges);
      const node = g.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      const outputs: Record<string, unknown> = {};
      for (const n of g.nodes) if (n.pinned !== undefined) outputs[n.name] = n.pinned;
      for (const s of run?.steps ?? []) if (s.output !== undefined) outputs[s.name] = s.output;
      const parent = g.edges.find((e) => e.target === nodeId);
      const pnode = parent ? g.nodes.find((n) => n.id === parent.source) : undefined;
      let input: unknown = pnode ? outputs[pnode.name] : undefined;
      if (pnode?.type === "trigger" && input === undefined)
        input = { type: "test", at: new Date().toISOString(), params: runOpts.params };
      if (parent && input === undefined)
        toast.message(`No data from “${pnode?.name}” yet — testing with an empty input. Run the flow or pin data first.`);
      setTestingNode(nodeId);
      const r = await testFlowNode({ draft: draft(), nodeId, nodeInput: input ?? {}, nodeOutputs: outputs, params: runOpts.params, dryRun: false });
      if (!r.ok) {
        setTestingNode(null);
        return toast.error(r.error);
      }
      const merge = (v: FlowRunView) =>
        setRun((prev) =>
          prev && prev.status !== "running"
            ? { ...prev, steps: [...prev.steps.filter((s) => s.nodeId !== nodeId), ...v.steps] }
            : v,
        );
      watch(r.data, merge, (v) => {
        setTestingNode(null);
        const s = v.steps.at(-1);
        if (s?.status === "failed") toast.error(`${node.name}: ${s.error}`);
        else toast.success(`${node.name} ran in ${s?.durationMs ?? 0} ms`);
      });
    },
    [nodes, edges, run, draft, watch, runOpts.params],
  );

  const runInfo = useMemo(() => {
    const m = new Map<string, NodeRunInfo>();
    for (const s of run?.steps ?? []) {
      const prev = m.get(s.nodeId);
      if (prev && s.status === "skipped") continue;
      m.set(s.nodeId, {
        status: prev?.status === "failed" && s.status !== "failed" ? "failed" : s.status,
        count: (prev?.count ?? 0) + (s.status === "skipped" ? 0 : 1),
        durationMs: (prev?.durationMs ?? 0) + (s.durationMs ?? 0),
        error: s.error ?? prev?.error,
      });
    }
    return m;
  }, [run]);

  /* --------------------------------- tests --------------------------------- */

  const [testResults, setTestResults] = useState<TestResult[] | null>(null);
  const [testsRunning, setTestsRunning] = useState(false);
  const runTests = async (ids?: string[]) => {
    setTestsRunning(true);
    try {
      const res = await unwrap(runFlowTests({ draft: draft(), testIds: ids }));
      setTestResults((prev) => (ids?.length && prev ? [...prev.filter((p) => !ids.includes(p.testId)), ...res] : res));
      const failed = res.filter((r) => !r.pass).length;
      if (failed) toast.error(`${failed} of ${res.length} test(s) failed`);
      else toast.success(`${res.length} test(s) passed`);
      qc.invalidateQueries({ queryKey: ["flow-runs"] });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setTestsRunning(false);
    }
  };

  /* --------------------------------- saving -------------------------------- */

  const [saving, setSaving] = useState(false);
  const [saveMsgOpen, setSaveMsgOpen] = useState(false);
  const save = async (message?: string) => {
    setSaveMsgOpen(false);
    setSaving(true);
    try {
      const d = draft();
      const saved = await unwrap(saveFlow({ ...d, baseVersion: meta.version, message }));
      setMeta((m) => ({ ...m, version: saved.version, vars: saved.vars }));
      setSavedKey(keyOf({ ...d, vars: saved.vars }));
      qc.invalidateQueries({ queryKey: ["flows"] });
      qc.invalidateQueries({ queryKey: ["flow-pickers"] });
      toast.success(`Saved v${saved.version}`);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  /* -------------------------------- shortcuts ------------------------------ */

  type Keys = {
    save: () => Promise<void>;
    requestRun: () => void;
    undo: () => void;
    redo: () => void;
    copySelection: () => void;
    paste: () => void;
    duplicate: () => void;
  };
  const keys = useRef<Keys | null>(null);
  useEffect(() => {
    keys.current = {
      save: () => save(),
      requestRun,
      undo,
      redo,
      copySelection,
      paste: () => paste(),
      duplicate: () => duplicateIds(nodes.filter((n) => n.selected).map((n) => n.id)),
    };
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const t = e.target as HTMLElement;
      const typing = t.closest("input, textarea, select, [contenteditable=true]");
      const k = e.key.toLowerCase();
      if (k === "s") {
        e.preventDefault();
        void keys.current?.save();
      } else if (k === "enter") {
        e.preventDefault();
        keys.current?.requestRun();
      } else if (typing || document.querySelector("[role=dialog]")) {
        return;
      } else if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        keys.current?.undo();
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        keys.current?.redo();
      } else if (k === "c") {
        keys.current?.copySelection();
      } else if (k === "v") {
        keys.current?.paste();
      } else if (k === "d") {
        e.preventDefault();
        keys.current?.duplicate();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  /* -------------------------------- problems ------------------------------- */

  const g = useMemo(() => fromRF(nodes, edges), [nodes, edges]);
  const flowProblems = useMemo(() => validateFlow(g), [g]);
  const nodeProblems = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of g.nodes) {
      if (n.type === "note") continue;
      if (n.type !== "trigger" && !g.edges.some((e) => e.target === n.id)) m.set(n.id, "Not connected — this node never runs");
      else if (n.type === "shell" && !String(n.config.command ?? "").trim()) m.set(n.id, "Script is empty");
      else if (n.type === "script" && !n.config.scriptId) m.set(n.id, "Pick a saved script");
      else if (n.type === "subflow" && !n.config.flowId) m.set(n.id, "Pick a flow");
      else if (n.type === "http" && !String(n.config.url ?? "").trim()) m.set(n.id, "URL is empty");
    }
    return m;
  }, [g]);
  const problemCount = flowProblems.length + nodeProblems.size;

  /* ------------------------------ canvas api ------------------------------- */

  const api: CanvasApi = useMemo(
    () => ({
      runInfo,
      problems: nodeProblems,
      testNode: (nid) => void testNode(nid),
      toggleDisabled: (nid) => {
        const n = nodes.find((x) => x.id === nid)?.data.node;
        if (n) updateNode(nid, { disabled: !n.disabled });
      },
      duplicate: (nid) => duplicateIds([nid]),
      remove: (nid) => removeNodes([nid]),
      updateNote: (nid, size) => updateNode(nid, { size }),
    }),
    [runInfo, nodeProblems, testNode, nodes, updateNode, duplicateIds, removeNodes],
  );

  const styledEdges = useMemo(() => {
    const fired = new Map<string, Set<string>>();
    for (const s of run?.steps ?? []) if (s.branch) fired.set(s.nodeId, new Set([...(fired.get(s.nodeId) ?? []), ...s.branch.split(",")]));
    return edges.map((e) => {
      const h = e.sourceHandle ?? "out";
      const live = fired.get(e.source)?.has(h);
      const isErr = h === "error";
      const runningTarget = run?.status === "running" && runInfo.get(e.target)?.status === "running";
      return {
        ...e,
        type: "smoothstep",
        animated: !!runningTarget,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        style: {
          strokeWidth: live ? 2.5 : 1.75,
          stroke: isErr ? "var(--color-destructive)" : live ? "var(--color-success)" : undefined,
          strokeDasharray: isErr ? "5 4" : undefined,
        },
      } as Edge;
    });
  }, [edges, run, runInfo]);

  /* ----------------------------- inspector ctx ----------------------------- */

  const inspectorCtx: InspectorCtx | null = useMemo(() => {
    if (!selectedNode) return null;
    const sid = selectedNode.id;
    const upstreamIds = new Set<string>();
    const stack = [sid];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const e of g.edges)
        if (e.target === cur && !upstreamIds.has(e.source)) {
          upstreamIds.add(e.source);
          stack.push(e.source);
        }
    }
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const insideLoop = g.edges.some((e) => e.sourceHandle === "item" && (e.target === sid || reaches(g.edges, e.target, sid)));
    return {
      params: meta.params,
      vars: meta.vars,
      upstream: [...upstreamIds].map((x) => byId.get(x)?.name).filter(Boolean) as string[],
      targets: tdata?.targets ?? [],
      groups: tdata?.groups ?? [],
      pickers: pickers ?? { flows: [], scripts: [] },
      flowId: initial.id,
      webhookToken: meta.webhookToken,
      onWebhook: async (enable) => {
        const r = await setFlowWebhook(initial.id, enable);
        if (!r.ok) return toast.error(r.error);
        setMeta((m) => ({ ...m, webhookToken: r.data }));
        toast.success(enable ? "Webhook URL ready" : "Webhook disabled");
      },
      steps: (run?.steps ?? []).filter((s) => s.nodeId === sid && s.status !== "skipped"),
      insideLoop,
      onTest: () => void testNode(sid),
      testing: testingNode === sid,
      openSettings: () => setSettingsOpen(true),
    };
  }, [selectedNode, g, meta.params, meta.vars, meta.webhookToken, tdata, pickers, initial.id, run, testNode, testingNode]);

  /* ---------------------------------- misc --------------------------------- */

  const hasTrigger = nodes.some((n) => n.data.node.type === "trigger");

  const onDrop = (e: React.DragEvent) => {
    const type = e.dataTransfer.getData(DRAG_TYPE) as FlowNodeType;
    if (!type || !NODE_SPECS[type]) return;
    e.preventDefault();
    addNode(type, rf.screenToFlowPosition({ x: e.clientX - 115, y: e.clientY - 30 }));
  };

  const dragStart = useRef<number | null>(null);
  const startResize = (e: React.PointerEvent) => {
    dragStart.current = e.clientY + panelH;
    const move = (ev: PointerEvent) => setPanelH(Math.min(Math.max((dragStart.current ?? 0) - ev.clientY, 140), window.innerHeight * 0.75));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const commands = g.nodes.flatMap((n) => [n.config?.command, n.config?.code, n.config?.url, n.config?.message].filter(Boolean) as string[]);

  return (
    <div className="flex h-[calc(100dvh-3.5rem-env(safe-area-inset-top))] flex-col max-md:h-[calc(100dvh-8rem-env(safe-area-inset-top))]">
      {confirmDialog}
      {/* top bar */}
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Button asChild variant="ghost" size="icon-sm" title="All flows">
          <Link href="/flows">
            <ArrowLeft className="size-4" />
          </Link>
        </Button>
        <Input
          value={meta.name}
          onChange={(e) => setMeta((m) => ({ ...m, name: e.target.value }))}
          className="h-8 w-56 border-transparent px-2 font-semibold shadow-none hover:border-input focus:border-input"
        />
        <Badge variant="outline" className="font-mono">
          v{meta.version}
        </Badge>
        {dirty && (
          <span className="text-warning flex items-center gap-1 text-xs">
            <span className="bg-warning size-1.5 rounded-full" /> unsaved
          </span>
        )}
        <span className="flex-1" />
        <label className="text-muted-foreground mr-1 flex items-center gap-2 text-xs" title="Schedules and webhooks only fire while enabled">
          <Switch
            checked={meta.enabled}
            onCheckedChange={async (v) => {
              setMeta((m) => ({ ...m, enabled: v }));
              const r = await setFlowFlags(initial.id, { enabled: v });
              if (!r.ok) toast.error(r.error);
              qc.invalidateQueries({ queryKey: ["flows"] });
            }}
          />
          {meta.enabled ? "Active" : "Inactive"}
        </label>
        <div className="flex items-center">
          <IconBtn title="Undo (Ctrl+Z)" onClick={undo} disabled={!hist.past}>
            <Undo2 className="size-4" />
          </IconBtn>
          <IconBtn title="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!hist.future}>
            <Redo2 className="size-4" />
          </IconBtn>
          <IconBtn title="Tidy up layout" onClick={tidy}>
            <LayoutGrid className="size-4" />
          </IconBtn>
          <IconBtn title="Flow settings: parameters, variables, targets" onClick={() => setSettingsOpen(true)}>
            <Settings2 className="size-4" />
          </IconBtn>
          <IconBtn title="Version history" onClick={() => setVersionsOpen(true)}>
            <History className="size-4" />
          </IconBtn>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setSaveMsgOpen(true)}>
              <Save /> Save with note…
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={async () => {
                const json = await unwrap(exportFlows([initial.id]));
                download(`${meta.name.replace(/[^\w.-]+/g, "_")}.flow.json`, json);
              }}
            >
              <Download /> Export JSON
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={async () => {
                const nid = await unwrap(duplicateFlow(initial.id));
                router.push(`/flows/${nid}`);
              }}
            >
              <Copy /> Duplicate flow
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void runTests()}>
              <FlaskConical /> Run all tests
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive"
              onClick={async () => {
                if (!(await ask({ title: "Delete flow?", body: <>“{meta.name}”, its versions and run history are removed.</>, confirm: "Delete" }))) return;
                await unwrap(deleteFlow(initial.id));
                qc.invalidateQueries({ queryKey: ["flows"] });
                router.push("/flows");
              }}
            >
              <Trash2 /> Delete flow
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="outline" size="sm" onClick={() => void save()} disabled={saving || !dirty}>
          {saving ? <Loader2 className="animate-spin" /> : <Save />} Save
        </Button>
        {run?.status === "running" ? (
          <Button size="sm" variant="destructive" onClick={() => cancelFlowRunAction(run.id)}>
            <Square className="size-3.5" /> Stop
          </Button>
        ) : (
          <Button size="sm" onClick={requestRun} title="Run (Ctrl+Enter)">
            <Play /> Run
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        {paletteOpen && (
          <aside className="bg-card/40 hidden w-56 shrink-0 border-r md:block">
            <Palette onAdd={(t) => addNode(t)} hasTrigger={hasTrigger} />
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1" onDragOver={(e) => (e.preventDefault(), (e.dataTransfer.dropEffect = "move"))} onDrop={onDrop}>
            <CanvasContext.Provider value={api}>
              <ReactFlow
                nodes={nodes}
                edges={styledEdges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                isValidConnection={isValidConnection}
                onNodeDragStart={() => checkpoint()}
                deleteKeyCode={["Delete", "Backspace"]}
                multiSelectionKeyCode={["Shift", "Meta", "Control"]}
                colorMode={resolvedTheme === "dark" ? "dark" : "light"}
                fitView
                fitViewOptions={{ padding: 0.25, maxZoom: 1.1 }}
                minZoom={0.15}
                snapToGrid
                snapGrid={[10, 10]}
                proOptions={{ hideAttribution: true }}
                className="bg-background"
              >
                <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} />
                <Controls showInteractive={false} position="bottom-left">
                  <ControlButton onClick={() => setPaletteOpen(!paletteOpen)} title="Toggle node panel">
                    <PanelLeft />
                  </ControlButton>
                </Controls>
                <MiniMap pannable zoomable position="bottom-right" className="!hidden lg:!block" nodeStrokeWidth={3} />
                {!paletteOpen && (
                  <Panel position="top-left">
                    <Button size="xs" variant="outline" onClick={() => setPaletteOpen(true)}>
                      <PanelLeft /> Nodes
                    </Button>
                  </Panel>
                )}
                <Panel position="top-right" className="flex gap-1.5">
                  {run && (
                    <Button size="xs" variant="outline" onClick={() => setRun(null)} title="Clear run highlighting">
                      Clear run
                    </Button>
                  )}
                </Panel>
              </ReactFlow>
            </CanvasContext.Provider>
          </div>

          {/* bottom panel */}
          <div className="bg-card/40 shrink-0 border-t" style={{ height: panelOpen ? panelH : 36 }}>
            {panelOpen && <div onPointerDown={startResize} className="hover:bg-primary/40 h-1 -mt-0.5 cursor-row-resize" />}
            <div className="flex h-8 items-center gap-1 border-b px-2">
              {(
                [
                  ["run", "Run"],
                  ["executions", "Executions"],
                  ["tests", `Tests${meta.tests.length ? ` (${meta.tests.length})` : ""}`],
                  ["problems", `Problems${problemCount ? ` (${problemCount})` : ""}`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setPanel(k);
                    setPanelOpen(true);
                  }}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium",
                    panel === k && panelOpen ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                    k === "problems" && problemCount > 0 && "text-warning",
                  )}
                >
                  {label}
                  {k === "run" && run?.status === "running" && <Loader2 className="ml-1 inline size-3 animate-spin" />}
                </button>
              ))}
              <span className="flex-1" />
              <Button variant="ghost" size="icon-sm" className="size-6" onClick={() => setPanelOpen(!panelOpen)}>
                {panelOpen ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
              </Button>
            </div>
            {panelOpen && (
              <div className="h-[calc(100%-2.25rem)] min-h-0">
                {panel === "run" && (
                  <RunTrace
                    run={run}
                    selectedNode={selectedNode?.id}
                    onSelectNode={(nid) => {
                      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === nid })));
                      const n = nodes.find((x) => x.id === nid);
                      if (n) rf.setCenter(n.position.x + 115, n.position.y + 40, { zoom: rf.getZoom(), duration: 300 });
                    }}
                    onCancel={() => run && cancelFlowRunAction(run.id)}
                  />
                )}
                {panel === "executions" && <Executions flowId={initial.id} onOpen={openRun} activeId={run?.id} />}
                {panel === "tests" && (
                  <TestsPanel
                    tests={meta.tests}
                    onChange={(t) => setMeta((m) => ({ ...m, tests: t }))}
                    nodes={g.nodes}
                    params={meta.params}
                    results={testResults}
                    running={testsRunning}
                    onRun={(ids) => void runTests(ids)}
                    lastRun={run}
                    onOpenRun={openRun}
                  />
                )}
                {panel === "problems" && (
                  <div className="h-full overflow-auto p-2 text-[12.5px]">
                    {!problemCount && <div className="text-muted-foreground p-4 text-center">No problems found.</div>}
                    {flowProblems.map((p) => (
                      <div key={p} className="text-destructive flex items-center gap-2 px-2 py-1">
                        <AlertTriangle className="size-3.5" /> {p}
                      </div>
                    ))}
                    {[...nodeProblems].map(([nid, p]) => (
                      <button
                        key={nid}
                        type="button"
                        className="hover:bg-accent flex w-full items-center gap-2 rounded px-2 py-1 text-left"
                        onClick={() => setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === nid })))}
                      >
                        <AlertTriangle className="text-warning size-3.5" />
                        <b>{g.nodes.find((n) => n.id === nid)?.name}</b>
                        <span className="text-muted-foreground">{p}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {selectedNode && inspectorCtx && (
          <aside className="bg-card w-[min(400px,100vw)] shrink-0 border-l max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-40">
            <Inspector
              key={selectedNode.id}
              node={selectedNode.data.node}
              onChange={(p) => updateNode(selectedNode.id, p)}
              onClose={() => setNodes((ns) => ns.map((n) => ({ ...n, selected: false })))}
              ctx={inspectorCtx}
            />
          </aside>
        )}
      </div>

      <FlowSettingsSheet
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        meta={meta}
        onChange={(p) => setMeta((m) => ({ ...m, ...p }))}
        targets={tdata?.targets ?? []}
        groups={tdata?.groups ?? []}
        commands={commands}
      />
      <RunDialog open={runOpen} onOpenChange={setRunOpen} params={meta.params} initial={runOpts} onRun={(o) => void startRun(o)} />
      <VersionsDialog
        open={versionsOpen}
        onOpenChange={setVersionsOpen}
        flowId={initial.id}
        current={meta.version}
        onRestore={(f) => {
          checkpoint();
          setNodes(f.nodes.map(toRFNode));
          setEdges(f.edges.map(toRFEdge));
          setMeta((m) => ({ ...m, name: f.name, description: f.description, tags: f.tags, params: f.params, vars: f.vars, settings: f.settings, tests: f.tests }));
          toast.success("Version loaded — save to keep it");
        }}
      />
      <SaveDialog open={saveMsgOpen} onOpenChange={setSaveMsgOpen} onSave={(m) => void save(m)} />
    </div>
  );
}

function IconBtn({ title, onClick, disabled, children }: { title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" onClick={onClick} disabled={disabled} aria-label={title}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
}
