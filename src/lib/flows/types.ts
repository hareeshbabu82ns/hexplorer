/**
 * Flows: visual, node based automations (shared by the editor and the server engine).
 *
 * A flow is a directed acyclic graph of nodes. Every node receives the output of the
 * node(s) wired into it and produces a JSON value. Edges leave from a named handle
 * ("out", "true"/"false", "case-0"…, "item"/"done", "error") so branching nodes decide
 * which downstream nodes run; nodes that can no longer be reached are skipped.
 *
 * Expressions: any text field may contain {{ js expression }}. Inside an expression:
 *   $input            output of the node wired in (first live one)
 *   $inputs           { [nodeName]: output } of every live input
 *   $node["Name"]     output of any node that already ran      ($("Name") works too)
 *   $params / $vars   flow parameters / variables (params are also top level: {{ path }})
 *   $item / $index    current loop item / index (inside a Loop's "item" branch)
 *   $trigger          { type, at, body?, query? }
 *   q(x)              shell-quote a value          json(x)  JSON.stringify(x, null, 2)
 * A field that is exactly one {{ expression }} keeps the raw value (object, number…).
 */

import type { ScriptParam } from "@/lib/commands/template";

export type FlowNodeType =
  | "trigger"
  | "shell"
  | "code"
  | "http"
  | "if"
  | "switch"
  | "loop"
  | "set"
  | "merge"
  | "wait"
  | "log"
  | "assert"
  | "script"
  | "subflow"
  | "note";

export type OnError = "stop" | "continue" | "branch";

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  /** unique within the flow; used by $node["name"] */
  name: string;
  position: { x: number; y: number };
  config: Record<string, any>;
  disabled?: boolean;
  notes?: string;
  onError?: OnError;
  retry?: { times: number; delayMs: number };
  timeoutSec?: number;
  /** output used instead of executing the node when a run has "use pinned data" on */
  pinned?: unknown;
  /** note node size */
  size?: { w: number; h: number };
}

export interface FlowEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
}

export interface FlowVar {
  name: string;
  value: string;
  secret?: boolean;
}

export type ScheduleType = "off" | "interval" | "hourly" | "daily" | "weekly";
export interface FlowSchedule {
  type: ScheduleType;
  /** interval minutes */
  every?: number;
  minute?: number;
  hour?: number;
  weekday?: number;
}

export type AssertionKind = "flowStatus" | "nodeStatus" | "expr";
export interface FlowAssertion {
  id: string;
  kind: AssertionKind;
  label?: string;
  nodeId?: string;
  /** flowStatus / nodeStatus: success | failed | skipped */
  expected?: string;
  /** expr: js, truthy = pass. $node, $status, $vars, $steps available */
  expr?: string;
}

export interface FlowTest {
  id: string;
  name: string;
  params: Record<string, string>;
  /** nodeId -> output used instead of executing the node (e.g. mock a shell command) */
  mocks: Record<string, unknown>;
  assertions: FlowAssertion[];
}

export interface FlowSettings {
  /** default targets for shell nodes that do not pick their own */
  targets: string[];
  timeoutSec: number;
  /** keep at most this many runs in history (0 = unlimited) */
  keepRuns: number;
}

export interface FlowDef {
  id: string;
  name: string;
  description: string;
  tags: string[];
  params: ScriptParam[];
  vars: FlowVar[];
  nodes: FlowNode[];
  edges: FlowEdge[];
  tests: FlowTest[];
  settings: FlowSettings;
  enabled: boolean;
  favorite: boolean;
  version: number;
  webhookToken: string | null;
  createdAt: string;
  updatedAt: string;
}

export type FlowInput = Omit<FlowDef, "id" | "createdAt" | "updatedAt" | "version" | "webhookToken"> & {
  id?: string;
};

export interface FlowSummary {
  id: string;
  name: string;
  description: string;
  tags: string[];
  enabled: boolean;
  favorite: boolean;
  nodeCount: number;
  testCount: number;
  schedule: FlowSchedule | null;
  nextRunAt: string | null;
  webhook: boolean;
  version: number;
  updatedAt: string;
  lastRun: { id: string; status: RunStatus; at: string; durationMs: number | null } | null;
  runCount: number;
}

/* ---------------------------------- runs ---------------------------------- */

export type RunStatus = "running" | "success" | "failed" | "cancelled";
export type StepStatus = "running" | "success" | "failed" | "skipped" | "pinned" | "mocked";

export interface StepLog {
  at: number;
  level: "info" | "warn" | "error";
  text: string;
}

export interface FlowStep {
  nodeId: string;
  name: string;
  type: FlowNodeType;
  status: StepStatus;
  startedAt: number;
  durationMs: number | null;
  /** loop iteration index (inside a Loop's item branch) */
  iteration?: number;
  input?: unknown;
  output?: unknown;
  error?: string;
  branch?: string;
  logs: StepLog[];
  attempts?: number;
  /** ids of command runs started by this step (Commands history) */
  cmdRunIds?: string[];
}

export type TriggerType = "manual" | "schedule" | "webhook" | "test" | "subflow";

export interface FlowRunView {
  id: string;
  flowId: string | null;
  flowName: string;
  trigger: TriggerType;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  params: Record<string, string>;
  steps: FlowStep[];
  error: string | null;
  output: unknown;
  vars: Record<string, unknown>;
}

export interface FlowRunSummary {
  id: string;
  flowId: string | null;
  flowName: string;
  trigger: TriggerType;
  status: RunStatus;
  startedAt: string;
  durationMs: number | null;
  error: string | null;
  stepCount: number;
  failedSteps: number;
}

export interface AssertionResult {
  id: string;
  label: string;
  pass: boolean;
  detail: string;
}

export interface TestResult {
  testId: string;
  name: string;
  pass: boolean;
  runId: string;
  status: RunStatus;
  durationMs: number;
  assertions: AssertionResult[];
  error: string | null;
}

/* ------------------------------- node catalog ------------------------------ */

export type NodeCategory = "Trigger" | "Run" | "Logic" | "Data" | "Testing" | "Other";

export interface NodeSpec {
  type: FlowNodeType;
  label: string;
  category: NodeCategory;
  description: string;
  /** hue for the node accent (oklch hue) */
  hue: number;
  inputs: boolean;
  /** static output handles; switch builds its own from cases */
  outputs: { id: string; label?: string }[];
  defaults: () => Record<string, any>;
}

export const NODE_SPECS: Record<FlowNodeType, NodeSpec> = {
  trigger: {
    type: "trigger",
    label: "Trigger",
    category: "Trigger",
    description: "Start of the flow: manual run, schedule or webhook",
    hue: 150,
    inputs: false,
    outputs: [{ id: "out" }],
    defaults: () => ({ schedule: { type: "off", every: 15, minute: 0, hour: 3, weekday: 1 }, webhook: false }),
  },
  shell: {
    type: "shell",
    label: "Shell",
    category: "Run",
    description: "Run bash, sh, python or node on SSH servers or this server",
    hue: 250,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({
      interpreter: "bash",
      command: "echo \"hello from {{ $trigger.type }}\"",
      targets: [],
      sudo: false,
      parse: "none",
      failOnExit: true,
    }),
  },
  code: {
    type: "code",
    label: "Code",
    category: "Run",
    description: "JavaScript (async) on the server: transform data, call APIs, run commands",
    hue: 45,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({
      code: [
        "// $input = output of the previous node, $node['Name'] = any earlier node",
        "// helpers: $run(cmd, {targets}), $http(url, opts), $setVar(k, v), $log(...), sleep(ms)",
        "const items = Array.isArray($input) ? $input : [$input];",
        "return items.map((x, i) => ({ i, value: x }));",
      ].join("\n"),
    }),
  },
  http: {
    type: "http",
    label: "HTTP request",
    category: "Run",
    description: "Call a URL and use the response",
    hue: 200,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({
      method: "GET",
      url: "https://httpbin.org/json",
      headers: [] as { key: string; value: string }[],
      body: "",
      responseType: "auto",
      failOnStatus: true,
    }),
  },
  if: {
    type: "if",
    label: "If",
    category: "Logic",
    description: "Branch on a condition",
    hue: 300,
    inputs: true,
    outputs: [
      { id: "true", label: "true" },
      { id: "false", label: "false" },
    ],
    defaults: () => ({ condition: "$input.exitCode === 0" }),
  },
  switch: {
    type: "switch",
    label: "Switch",
    category: "Logic",
    description: "Route to one of many branches by value",
    hue: 320,
    inputs: true,
    outputs: [{ id: "default", label: "default" }],
    defaults: () => ({ value: "$input.status", cases: ["ok", "warn"] }),
  },
  loop: {
    type: "loop",
    label: "Loop",
    category: "Logic",
    description: "Run the “item” branch once per item, then continue with all results",
    hue: 280,
    inputs: true,
    outputs: [
      { id: "item", label: "each item" },
      { id: "done", label: "done" },
    ],
    defaults: () => ({ items: "$input.lines", concurrency: 1 }),
  },
  merge: {
    type: "merge",
    label: "Merge",
    category: "Logic",
    description: "Wait for every incoming branch and combine their outputs",
    hue: 180,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({ mode: "object" }),
  },
  set: {
    type: "set",
    label: "Set data",
    category: "Data",
    description: "Build an object or set flow variables",
    hue: 100,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({ mode: "merge", fields: [{ name: "message", value: "done", asVar: false }] }),
  },
  wait: {
    type: "wait",
    label: "Wait",
    category: "Data",
    description: "Pause the flow for a while",
    hue: 60,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({ seconds: 5 }),
  },
  log: {
    type: "log",
    label: "Log",
    category: "Data",
    description: "Write a message to the run log (passes input through)",
    hue: 220,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({ level: "info", message: "{{ json($input) }}" }),
  },
  assert: {
    type: "assert",
    label: "Assert",
    category: "Testing",
    description: "Fail the flow when a condition is false",
    hue: 15,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({ condition: "$input.ok", message: "expected previous step to succeed" }),
  },
  script: {
    type: "script",
    label: "Saved script",
    category: "Run",
    description: "Run a script from the Commands library",
    hue: 260,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({ scriptId: "", targets: [], params: {} as Record<string, string> }),
  },
  subflow: {
    type: "subflow",
    label: "Run flow",
    category: "Run",
    description: "Call another flow with parameters and use its output",
    hue: 170,
    inputs: true,
    outputs: [{ id: "out" }],
    defaults: () => ({ flowId: "", params: {} as Record<string, string> }),
  },
  note: {
    type: "note",
    label: "Sticky note",
    category: "Other",
    description: "Document the flow on the canvas",
    hue: 85,
    inputs: false,
    outputs: [],
    defaults: () => ({ text: "## Note\nDescribe what this part of the flow does." }),
  },
};

export const NODE_CATEGORIES: NodeCategory[] = ["Trigger", "Run", "Logic", "Data", "Testing", "Other"];

/** output handles for a node (switch: one per case + default) */
export function nodeOutputs(n: Pick<FlowNode, "type" | "config" | "onError">) {
  let outs = NODE_SPECS[n.type].outputs;
  if (n.type === "switch") {
    const cases: string[] = Array.isArray(n.config?.cases) ? n.config.cases : [];
    outs = [...cases.map((c, i) => ({ id: `case-${i}`, label: String(c) || `case ${i}` })), { id: "default", label: "default" }];
  }
  if (n.onError === "branch" && NODE_SPECS[n.type].inputs) outs = [...outs, { id: "error", label: "error" }];
  return outs;
}

export const INTERPRETERS = [
  { value: "bash", label: "Bash" },
  { value: "sh", label: "sh" },
  { value: "python3", label: "Python 3" },
  { value: "node", label: "Node.js" },
  { value: "perl", label: "Perl" },
  { value: "pwsh", label: "PowerShell" },
] as const;

export const DEFAULT_SETTINGS: FlowSettings = { targets: [], timeoutSec: 900, keepRuns: 200 };

/** structural problems that block saving/running: returns a list of messages */
export function validateFlow(f: Pick<FlowDef, "nodes" | "edges">): string[] {
  const errs: string[] = [];
  const names = new Set<string>();
  const ids = new Set(f.nodes.map((n) => n.id));
  for (const n of f.nodes) {
    if (!NODE_SPECS[n.type]) errs.push(`Unknown node type “${n.type}”`);
    const nm = n.name?.trim();
    if (!nm) errs.push("Every node needs a name");
    else if (names.has(nm)) errs.push(`Two nodes are named “${nm}”`);
    names.add(nm);
  }
  const triggers = f.nodes.filter((n) => n.type === "trigger");
  if (triggers.length !== 1) errs.push(triggers.length ? "Only one trigger node is allowed" : "Add a trigger node");
  for (const e of f.edges)
    if (!ids.has(e.source) || !ids.has(e.target)) errs.push("An edge points to a deleted node");
  if (hasCycle(f.nodes, f.edges)) errs.push("Flows cannot contain cycles — use a Loop node to repeat work");
  return errs;
}

function hasCycle(nodes: FlowNode[], edges: FlowEdge[]) {
  const out = new Map<string, string[]>();
  for (const e of edges) out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const t of out.get(id) ?? []) if (visit(t)) return true;
    state.set(id, 2);
    return false;
  };
  return nodes.some((n) => visit(n.id));
}

/** unique node name: "Shell", "Shell 2", … */
export function uniqueName(base: string, taken: Iterable<string>) {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base} ${i}`)) return `${base} ${i}`;
}
