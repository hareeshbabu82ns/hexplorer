import { ObjectId } from "mongodb";

import { getDb } from "@/lib/db";
import { cancelRun, joinStream, startRun, waitForRun } from "@/lib/commands/runner";
import { loadScript, runScriptHeadless } from "@/lib/commands/headless";
import { maskSecrets, parseTable, splitLines } from "@/lib/commands/template";
import { decryptSecret } from "@/lib/secrets";
import { evalCondition, evalExpr, ExprScope, resolveText, resolveValue, runCode, snapshot } from "./expr";
import {
  FlowDef,
  FlowEdge,
  FlowNode,
  FlowRunView,
  FlowStep,
  nodeOutputs,
  RunStatus,
  StepLog,
  StepStatus,
  TriggerType,
} from "./types";

/**
 * Flow execution engine.
 *
 * Dataflow scheduling: a node runs once every edge wired into it has settled (fired or
 * known dead) and at least one fired. Branching nodes fire some handles and kill the
 * rest; a node whose inputs are all dead is skipped and kills its own outputs, so merges
 * downstream of an If still run. Independent branches run in parallel.
 *
 * Loops: the nodes reachable from a Loop's "item" handle form its body; the body runs as
 * a nested graph once per item and the "done" handle fires with every iteration's result.
 */

export type RunnableFlow = Pick<FlowDef, "name" | "nodes" | "edges" | "params" | "vars" | "settings"> & {
  id: string | null;
};

export interface RunOptions {
  trigger: TriggerType;
  params?: Record<string, string>;
  body?: unknown;
  query?: Record<string, string>;
  /** use node.pinned instead of executing nodes that have pinned data */
  usePinned?: boolean;
  /** nodeId -> output used instead of executing that node */
  mocks?: Record<string, unknown>;
  /** shell/http/script nodes report what they would do instead of doing it */
  dryRun?: boolean;
  /** nesting depth for subflows */
  depth?: number;
  /** test a single node: run only it, with this input and earlier outputs */
  only?: { nodeId: string; input: unknown; nodeOutputs: Record<string, unknown> };
}

interface LiveFlowRun {
  view: FlowRunView;
  startedAtMs: number;
  abort: AbortController;
  secrets: string[];
  cmdRuns: Set<string>;
  flow: RunnableFlow;
  opts: RunOptions;
  vars: Record<string, unknown>;
  params: Record<string, string>;
  done: Promise<void>;
  /** a node failed with onError=stop (the abort that follows is not a user cancel) */
  hardFail?: boolean;
}

const KEEP_FINISHED_MS = 10 * 60 * 1000;
const MAX_DEPTH = 5;
const MAX_STEPS = 5000;

const g = globalThis as unknown as { _hexFlowRuns?: Map<string, LiveFlowRun> };
const live = (g._hexFlowRuns ??= new Map<string, LiveFlowRun>());

class StepError extends Error {
  constructor(
    message: string,
    public output?: unknown,
  ) {
    super(message);
  }
}
class Aborted extends Error {}

export function getLiveFlowRun(id: string): FlowRunView | undefined {
  const r = live.get(id);
  if (!r) return undefined;
  return {
    ...r.view,
    durationMs: r.view.durationMs ?? Date.now() - r.startedAtMs,
    steps: r.view.steps.map((s) => ({ ...s, logs: [...s.logs] })),
  };
}

export function liveFlowRunIds(flowId?: string) {
  return [...live.values()]
    .filter((r) => r.view.status === "running" && (!flowId || r.view.flowId === flowId))
    .map((r) => r.view.id);
}

export function cancelFlowRun(id: string) {
  const r = live.get(id);
  if (!r || r.view.status !== "running") return false;
  r.abort.abort();
  for (const c of r.cmdRuns) cancelRun(c);
  return true;
}

export async function waitFlowRun(id: string): Promise<FlowRunView> {
  const r = live.get(id);
  if (!r) throw new Error("Run not found");
  await r.done;
  return getLiveFlowRun(id)!;
}

/* --------------------------------- helpers --------------------------------- */

/** variables with secrets decrypted, and the list of secret values to mask */
export function resolveVars(flow: Pick<RunnableFlow, "vars">) {
  const vars: Record<string, unknown> = {};
  const secrets: string[] = [];
  for (const v of flow.vars ?? []) {
    let val = v.value ?? "";
    if (v.secret && val) {
      try {
        val = decryptSecret(val);
      } catch {
        val = "";
      }
      if (val) secrets.push(val);
    }
    vars[v.name] = val;
  }
  return { vars, secrets };
}

function maskDeep(v: unknown, secrets: string[]): unknown {
  if (!secrets.length || v === undefined) return v;
  try {
    return JSON.parse(maskSecrets(JSON.stringify(v), secrets.map((s) => JSON.stringify(s).slice(1, -1))));
  } catch {
    return v;
  }
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

function asItems(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (v == null || v === "") return [];
  if (typeof v === "string") return splitLines(v);
  if (isObj(v)) return Object.entries(v).map(([key, value]) => ({ key, value }));
  return [v];
}

const lastLines = (s: string) => s.trim().split("\n").slice(-4).join("\n").slice(-600);

const HEREDOC = "__HXF_EOF__";
function wrapInterpreter(interp: string, code: string) {
  const body = code.endsWith("\n") ? code : code + "\n";
  switch (interp) {
    case "bash":
    case "":
    case undefined:
      return body;
    case "sh":
      return `sh -s <<'${HEREDOC}'\n${body}${HEREDOC}\n`;
    case "pwsh":
      return `pwsh -NoLogo -NoProfile -Command - <<'${HEREDOC}'\n${body}${HEREDOC}\n`;
    default:
      if (!/^[\w./-]+$/.test(interp)) throw new Error(`Invalid interpreter “${interp}”`);
      return `${interp} - <<'${HEREDOC}'\n${body}${HEREDOC}\n`;
  }
}

function parseOutput(stdout: string, mode: string): unknown {
  switch (mode) {
    case "json":
      try {
        return JSON.parse(stdout);
      } catch {
        // one JSON document per line (jq -c, docker --format json, …)
        const rows = splitLines(stdout);
        try {
          return rows.map((r) => JSON.parse(r));
        } catch {
          throw new StepError("Output is not valid JSON");
        }
      }
    case "lines":
      return splitLines(stdout);
    case "table": {
      const t = parseTable(stdout, "whitespace", true);
      const head = t.header ?? [];
      return t.rows.map((r) => Object.fromEntries(head.map((h, i) => [h || `col${i + 1}`, r[i] ?? ""])));
    }
    case "kv": {
      const out: Record<string, string> = {};
      for (const l of splitLines(stdout)) {
        const m = l.match(/^\s*([^=:]+?)\s*[=:]\s*(.*)$/);
        if (m) out[m[1]] = m[2];
      }
      return out;
    }
    default:
      return undefined;
  }
}

/* --------------------------------- the run --------------------------------- */

export async function startFlowRun(flow: RunnableFlow, opts: RunOptions): Promise<string> {
  const depth = opts.depth ?? 0;
  if (depth > MAX_DEPTH) throw new Error(`Flows nested more than ${MAX_DEPTH} deep`);
  const { vars, secrets } = resolveVars(flow);
  const params: Record<string, string> = {};
  for (const p of flow.params ?? []) {
    const v = opts.params?.[p.name] ?? p.default ?? (p.type === "bool" ? "false" : "");
    if (p.required && !v && !opts.only) throw new Error(`Parameter “${p.label || p.name}” is required`);
    params[p.name] = v;
    if (p.type === "secret" && v) secrets.push(v);
  }
  for (const [k, v] of Object.entries(opts.params ?? {})) if (!(k in params)) params[k] = v;

  const id = new ObjectId().toHexString();
  const now = Date.now();
  const run: LiveFlowRun = {
    view: {
      id,
      flowId: flow.id,
      flowName: flow.name,
      trigger: opts.trigger,
      status: "running",
      startedAt: new Date(now).toISOString(),
      finishedAt: null,
      durationMs: null,
      params: Object.fromEntries(
        Object.entries(params).map(([k, v]) => [
          k,
          flow.params?.find((p) => p.name === k)?.type === "secret" && v ? "••••" : v,
        ]),
      ),
      steps: [],
      error: null,
      output: undefined,
      vars: {},
    },
    startedAtMs: now,
    abort: new AbortController(),
    secrets,
    cmdRuns: new Set(),
    flow,
    opts,
    vars,
    params,
    done: Promise.resolve(),
  };
  live.set(id, run);
  run.done = execute(run).finally(() => {
    setTimeout(() => live.delete(id), KEEP_FINISHED_MS).unref?.();
  });
  return id;
}

async function execute(run: LiveFlowRun) {
  const { flow, opts } = run;
  let status: RunStatus = "success";
  try {
    const nodes = flow.nodes.filter((n) => n.type !== "note");
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edges = flow.edges.filter((e) => byId.has(e.source) && byId.has(e.target));
    const nodeOutputs: Record<string, unknown> = { ...(opts.only?.nodeOutputs ?? {}) };
    const trigger = {
      type: opts.trigger,
      at: new Date(run.startedAtMs).toISOString(),
      body: opts.body,
      query: opts.query,
      params: run.params,
    };
    const ctx: GraphCtx = { run, byId, edges, nodeOutputs, trigger, finished: [] };

    if (opts.only) {
      const node = byId.get(opts.only.nodeId);
      if (!node) throw new Error("Node not found");
      const res = await runNode(ctx, node, opts.only.input, { [node.name]: opts.only.input }, {});
      run.view.output = res.output;
    } else {
      const start = nodes.find((n) => n.type === "trigger");
      if (!start) throw new Error("The flow has no trigger node");
      await execGraph(ctx, new Set(nodes.map((n) => n.id)), [{ nodeId: start.id, input: trigger }], {});
      // flow output: last finished leaf
      const leaves = ctx.finished.filter((f) => !edges.some((e) => e.source === f.nodeId));
      const last = (leaves.length ? leaves : ctx.finished).at(-1);
      run.view.output = last ? nodeOutputs[byId.get(last.nodeId)!.name] : undefined;
    }
    // single node tests do not throw: a failed step fails the run (onError=continue/branch never does)
    const fatal = run.view.steps.find((s) => s.status === "failed" && (byId.get(s.nodeId)?.onError ?? "stop") === "stop");
    if (fatal) {
      status = "failed";
      run.view.error ??= `${fatal.name}: ${fatal.error}`;
    }
  } catch (e: any) {
    if (run.hardFail) {
      status = "failed";
    } else if (e instanceof Aborted || run.abort.signal.aborted) {
      status = "cancelled";
      run.view.error = "Cancelled";
    } else {
      status = "failed";
      run.view.error ??= e?.message || String(e);
    }
  }
  for (const s of run.view.steps) {
    if (s.status === "running") {
      s.status = "failed";
      s.error ??= status === "cancelled" ? "cancelled" : "interrupted";
      s.durationMs = Date.now() - s.startedAt;
    }
  }
  run.view.status = status;
  run.view.finishedAt = new Date().toISOString();
  run.view.durationMs = Date.now() - run.startedAtMs;
  run.view.output = maskDeep(snapshot(run.view.output, 256 * 1024), run.secrets);
  run.view.vars = maskDeep(snapshot(run.vars), run.secrets) as Record<string, unknown>;
  await persist(run).catch((e) => console.error("failed to save flow run", e));
}

async function persist(run: LiveFlowRun) {
  const db = await getDb();
  const v = run.view;
  await db.collection("flow_runs").insertOne({
    _id: new ObjectId(v.id),
    flowId: v.flowId,
    flowName: v.flowName,
    trigger: v.trigger,
    status: v.status,
    startedAt: new Date(v.startedAt),
    finishedAt: new Date(v.finishedAt!),
    durationMs: v.durationMs,
    params: v.params,
    steps: v.steps,
    error: v.error,
    output: v.output,
    vars: v.vars,
  });
  if (v.flowId && ObjectId.isValid(v.flowId)) {
    await db.collection("flows").updateOne(
      { _id: new ObjectId(v.flowId) },
      {
        $set: { lastRun: { id: v.id, status: v.status, at: new Date(v.startedAt), durationMs: v.durationMs } },
        $inc: { runCount: 1 },
      },
    );
    const keep = run.flow.settings?.keepRuns ?? 200;
    if (keep > 0) {
      const old = await db
        .collection("flow_runs")
        .find({ flowId: v.flowId }, { projection: { _id: 1 } })
        .sort({ startedAt: -1 })
        .skip(keep)
        .toArray();
      if (old.length) await db.collection("flow_runs").deleteMany({ _id: { $in: old.map((o) => o._id) } });
    }
  }
}

/* ---------------------------------- graph ---------------------------------- */

interface GraphCtx {
  run: LiveFlowRun;
  byId: Map<string, FlowNode>;
  edges: FlowEdge[];
  nodeOutputs: Record<string, unknown>;
  trigger: Record<string, unknown>;
  finished: { nodeId: string; at: number }[];
}

interface LoopScope {
  $item?: unknown;
  $index?: number;
}

type EdgeState = { live: true; value: unknown } | { live: false };

function reachable(ctx: GraphCtx, allowed: Set<string>, from: string[]) {
  const seen = new Set<string>();
  const stack = [...from];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id) || !allowed.has(id)) continue;
    seen.add(id);
    for (const e of ctx.edges) if (e.source === id) stack.push(e.target);
  }
  return seen;
}

/** the body of a loop: everything reachable from its "item" handle */
function loopBody(ctx: GraphCtx, allowed: Set<string>, loopId: string) {
  const starts = ctx.edges.filter((e) => e.source === loopId && e.sourceHandle === "item").map((e) => e.target);
  const body = reachable(ctx, allowed, starts);
  body.delete(loopId);
  return { starts, body };
}

/**
 * Execute the nodes in `allowed`, starting at `roots`. Returns the outputs of the
 * nodes that ran, in finish order.
 */
async function execGraph(
  ctx: GraphCtx,
  allowedIn: Set<string>,
  roots: { nodeId: string; input: unknown }[],
  loop: LoopScope,
): Promise<{ nodeId: string; output: unknown }[]> {
  // loop bodies belong to their loop, not to this level
  const allowed = new Set(allowedIn);
  for (const id of allowedIn) {
    if (ctx.byId.get(id)?.type === "loop" && allowed.has(id)) {
      for (const b of loopBody(ctx, allowedIn, id).body) if (!roots.some((r) => r.nodeId === b)) allowed.delete(b);
    }
  }
  const rootInput = new Map(roots.map((r) => [r.nodeId, r.input]));
  const incoming = new Map<string, FlowEdge[]>();
  for (const e of ctx.edges)
    if (allowed.has(e.source) && allowed.has(e.target) && !rootInput.has(e.target))
      incoming.set(e.target, [...(incoming.get(e.target) ?? []), e]);
  // only nodes reachable from the roots take part
  const active = reachable(ctx, allowed, [...rootInput.keys()]);
  const edgeState = new Map<string, EdgeState>();
  const done = new Set<string>();
  const results: { nodeId: string; output: unknown }[] = [];

  const settle = (node: FlowNode, fired: Set<string> | null, output: unknown) => {
    for (const e of ctx.edges) {
      if (e.source !== node.id || !active.has(e.target)) continue;
      edgeState.set(e.id, fired?.has(e.sourceHandle) ? { live: true, value: output } : { live: false });
    }
  };

  while (true) {
    if (ctx.run.abort.signal.aborted) throw new Aborted();
    const ready: { node: FlowNode; input: unknown; inputs: Record<string, unknown> }[] = [];
    let skippedAny = false;
    for (const id of active) {
      if (done.has(id)) continue;
      const node = ctx.byId.get(id)!;
      if (rootInput.has(id)) {
        ready.push({ node, input: rootInput.get(id), inputs: {} });
        continue;
      }
      const inc = (incoming.get(id) ?? []).filter((e) => active.has(e.source));
      if (inc.some((e) => !edgeState.has(e.id))) continue;
      const liveIn = inc.filter((e) => (edgeState.get(e.id) as EdgeState).live);
      if (!liveIn.length) {
        done.add(id);
        skippedAny = true;
        recordSkipped(ctx, node, loop);
        settle(node, null, undefined);
        continue;
      }
      const inputs: Record<string, unknown> = {};
      for (const e of liveIn) inputs[ctx.byId.get(e.source)!.name] = (edgeState.get(e.id) as any).value;
      ready.push({ node, input: (edgeState.get(liveIn[0].id) as any).value, inputs });
    }
    if (!ready.length) {
      if (skippedAny) continue;
      break;
    }
    await Promise.all(
      ready.map(async ({ node, input, inputs }) => {
        done.add(node.id);
        if (node.type === "loop" && !node.disabled) {
          const out = await runLoop(ctx, allowedIn, node, input, inputs, loop);
          results.push({ nodeId: node.id, output: out });
          settle(node, new Set(["done"]), out);
          return;
        }
        const res = await runNode(ctx, node, input, inputs, loop);
        results.push({ nodeId: node.id, output: res.output });
        settle(node, new Set(res.branches), res.output);
      }),
    );
  }
  return results;
}

function recordSkipped(ctx: GraphCtx, node: FlowNode, loop: LoopScope) {
  const steps = ctx.run.view.steps;
  // inside loops only record a skip once per node to keep the trace short
  if (loop.$index !== undefined && steps.some((s) => s.nodeId === node.id)) return;
  steps.push({
    nodeId: node.id,
    name: node.name,
    type: node.type,
    status: "skipped",
    startedAt: Date.now(),
    durationMs: null,
    iteration: loop.$index,
    logs: [],
  });
}

async function runLoop(
  ctx: GraphCtx,
  allowed: Set<string>,
  node: FlowNode,
  input: unknown,
  inputs: Record<string, unknown>,
  outer: LoopScope,
) {
  const step = beginStep(ctx, node, input, outer);
  try {
    const scope = makeScope(ctx, input, inputs, outer);
    const raw = node.config.items?.trim() ? evalCondition(node.config.items, scope) : input;
    const items = asItems(raw);
    const { starts, body } = loopBody(ctx, allowed, node.id);
    log(step, "info", `${items.length} item(s)`);
    const conc = Math.min(Math.max(Number(node.config.concurrency) || 1, 1), 32);
    const results: unknown[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const i = next++;
        if (ctx.run.abort.signal.aborted) throw new Aborted();
        if (!starts.length) {
          results[i] = items[i];
          continue;
        }
        const out = await execGraph(
          ctx,
          new Set([...body]),
          starts.map((s) => ({ nodeId: s, input: items[i] })),
          { $item: items[i], $index: i },
        );
        // iteration result: output of the body's leaves (by name when several)
        const leaves = out.filter((o) => !ctx.edges.some((e) => e.source === o.nodeId && body.has(e.target)));
        results[i] =
          leaves.length === 1
            ? leaves[0].output
            : leaves.length
              ? Object.fromEntries(leaves.map((l) => [ctx.byId.get(l.nodeId)!.name, l.output]))
              : items[i];
      }
    };
    await Promise.all(Array.from({ length: Math.min(conc, Math.max(items.length, 1)) }, worker));
    endStep(ctx, step, node, "success", results, "done");
    return results;
  } catch (e: any) {
    endStep(ctx, step, node, "failed", e?.output, undefined, e?.message || String(e));
    throw e instanceof Aborted ? e : new StepError(e?.message || String(e));
  }
}

function makeScope(ctx: GraphCtx, input: unknown, inputs: Record<string, unknown>, loop: LoopScope): ExprScope {
  return {
    $input: input,
    $inputs: inputs,
    $node: ctx.nodeOutputs,
    $params: ctx.run.params,
    $vars: ctx.run.vars,
    $item: loop.$item,
    $index: loop.$index,
    $trigger: ctx.trigger,
  };
}

function beginStep(ctx: GraphCtx, node: FlowNode, input: unknown, loop: LoopScope): FlowStep {
  if (ctx.run.view.steps.length >= MAX_STEPS) throw new Error(`Run exceeded ${MAX_STEPS} steps`);
  const step: FlowStep = {
    nodeId: node.id,
    name: node.name,
    type: node.type,
    status: "running",
    startedAt: Date.now(),
    durationMs: null,
    iteration: loop.$index,
    input: maskDeep(snapshot(input, 16 * 1024), ctx.run.secrets),
    logs: [],
  };
  ctx.run.view.steps.push(step);
  return step;
}

function endStep(
  ctx: GraphCtx,
  step: FlowStep,
  node: FlowNode,
  status: StepStatus,
  output: unknown,
  branch?: string,
  error?: string,
) {
  step.status = status;
  step.durationMs = Date.now() - step.startedAt;
  step.output = maskDeep(snapshot(output), ctx.run.secrets);
  step.branch = branch;
  if (error) step.error = maskSecrets(error, ctx.run.secrets);
  if (status !== "failed" || node.onError !== "stop") ctx.nodeOutputs[node.name] = output;
  ctx.finished.push({ nodeId: node.id, at: Date.now() });
}

function log(step: FlowStep, level: StepLog["level"], text: string) {
  if (step.logs.length < 500) step.logs.push({ at: Date.now(), level, text: text.slice(0, 4000) });
}

const SIDE_EFFECTS = new Set(["shell", "code", "http", "script", "subflow", "wait"]);

async function runNode(
  ctx: GraphCtx,
  node: FlowNode,
  input: unknown,
  inputs: Record<string, unknown>,
  loop: LoopScope,
): Promise<{ output: unknown; branches: string[] }> {
  const outs = nodeOutputs(node).filter((o) => o.id !== "error");
  const first = outs[0]?.id ?? "out";
  const step = beginStep(ctx, node, input, loop);
  const { opts } = ctx.run;

  if (node.disabled) {
    log(step, "info", "disabled — input passed through");
    endStep(ctx, step, node, "skipped", input, first);
    return { output: input, branches: [first] };
  }
  if (opts.mocks && node.id in opts.mocks && node.type !== "trigger") {
    const out = opts.mocks[node.id];
    endStep(ctx, step, node, "mocked", out, first);
    return { output: out, branches: [first] };
  }
  if (opts.usePinned && node.pinned !== undefined && SIDE_EFFECTS.has(node.type)) {
    endStep(ctx, step, node, "pinned", node.pinned, first);
    return { output: node.pinned, branches: [first] };
  }

  const tries = Math.min(Math.max(Number(node.retry?.times) || 0, 0), 10) + 1;
  let lastErr: any;
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (ctx.run.abort.signal.aborted) throw new Aborted();
    step.attempts = attempt;
    try {
      const scope = makeScope(ctx, input, inputs, loop);
      const res = await withTimeout(execNode(ctx, node, scope, step), node, ctx);
      endStep(ctx, step, node, "success", res.output, res.branches.join(","));
      return res;
    } catch (e: any) {
      if (e instanceof Aborted || ctx.run.abort.signal.aborted) {
        endStep(ctx, step, node, "failed", undefined, undefined, "cancelled");
        throw new Aborted();
      }
      lastErr = e;
      if (attempt < tries) {
        log(step, "warn", `attempt ${attempt} failed: ${e?.message || e} — retrying`);
        await sleep(Math.max(Number(node.retry?.delayMs) || 1000, 0), ctx.run.abort.signal);
      }
    }
  }
  const msg = lastErr?.message || String(lastErr);
  const mode = node.onError ?? "stop";
  if (mode === "stop") {
    endStep(ctx, step, node, "failed", lastErr?.output, undefined, msg);
    ctx.run.view.error ??= `${node.name}: ${maskSecrets(msg, ctx.run.secrets)}`;
    ctx.run.hardFail = true;
    ctx.run.abort.abort();
    for (const c of ctx.run.cmdRuns) cancelRun(c);
    throw new StepError(msg);
  }
  const out = { error: msg, ...(isObj(lastErr?.output) ? lastErr.output : { output: lastErr?.output }), input };
  endStep(ctx, step, node, "failed", out, mode === "branch" ? "error" : first, msg);
  return { output: out, branches: mode === "branch" ? ["error"] : outs.map((o) => o.id).slice(0, 1) };
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted());
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(new Aborted())), { once: true });
  });
}

async function withTimeout<T>(p: Promise<T>, node: FlowNode, ctx: GraphCtx): Promise<T> {
  const sec = Number(node.timeoutSec) || 0;
  if (!sec) return p;
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, j) => {
        t = setTimeout(() => {
          for (const c of ctx.run.cmdRuns) cancelRun(c);
          j(new StepError(`timed out after ${sec}s`));
        }, sec * 1000);
      }),
    ]);
  } finally {
    clearTimeout(t);
  }
}

/* ------------------------------- node types -------------------------------- */

async function shellExec(
  ctx: GraphCtx,
  step: FlowStep,
  label: string,
  command: string,
  o: { targets?: string[]; sudo?: boolean; timeoutSec?: number; parse?: string; interpreter?: string },
) {
  let targets = (o.targets?.length ? o.targets : ctx.run.flow.settings?.targets) ?? [];
  if (!targets.length) {
    targets = ["local"];
    log(step, "info", "no targets selected — running on this server");
  }
  const script = wrapInterpreter(o.interpreter ?? "bash", command);
  if (ctx.run.opts.dryRun) {
    log(step, "info", "dry run — command not executed");
    return { dryRun: true, ok: true, exitCode: 0, command: maskSecrets(script, ctx.run.secrets), targets, stdout: "", stderr: "", lines: [] };
  }
  const secretParams: Record<string, string> = {};
  ctx.run.secrets.forEach((s, i) => (secretParams[`__s${i}`] = s));
  const runId = await startRun(targets, {
    title: `${ctx.run.flow.name} · ${label}`,
    command: script,
    raw: true,
    params: secretParams,
    secretParams: Object.keys(secretParams),
    sudo: !!o.sudo,
    timeoutSec: o.timeoutSec || ctx.run.flow.settings?.timeoutSec || 900,
  });
  ctx.run.cmdRuns.add(runId);
  (step.cmdRunIds ??= []).push(runId);
  try {
    const r = await waitForRun(runId);
    const per = r.targets.map((t) => {
      const stdout = joinStream(t.chunks, "o");
      return {
        target: t.name,
        host: t.host,
        status: t.status,
        exitCode: t.exitCode,
        ok: t.status === "success",
        stdout,
        stderr: joinStream(t.chunks, "e"),
        lines: splitLines(stdout),
        data: o.parse && o.parse !== "none" ? parseOutput(stdout, o.parse) : undefined,
      };
    });
    const firstT = per[0];
    for (const t of per)
      log(step, t.ok ? "info" : "error", `${t.target}: ${t.status}${t.exitCode != null ? ` (exit ${t.exitCode})` : ""}`);
    return {
      ok: per.every((t) => t.ok),
      exitCode: firstT?.exitCode ?? null,
      stdout: firstT?.stdout ?? "",
      stderr: firstT?.stderr ?? "",
      lines: firstT?.lines ?? [],
      data: firstT?.data,
      targets: per,
      runId,
    };
  } finally {
    ctx.run.cmdRuns.delete(runId);
  }
}

async function httpExec(
  ctx: GraphCtx,
  step: FlowStep,
  c: { method?: string; url: string; headers?: Record<string, string>; body?: unknown; responseType?: string; failOnStatus?: boolean; timeoutSec?: number },
) {
  const method = (c.method || "GET").toUpperCase();
  if (!/^https?:\/\//i.test(c.url)) throw new StepError(`URL must start with http:// or https:// (got “${c.url}”)`);
  if (ctx.run.opts.dryRun) {
    log(step, "info", "dry run — request not sent");
    return { dryRun: true, method, url: c.url, headers: c.headers, body: c.body };
  }
  const headers: Record<string, string> = { ...(c.headers ?? {}) };
  let body: string | undefined;
  if (c.body !== undefined && c.body !== "" && method !== "GET" && method !== "HEAD") {
    if (typeof c.body === "string") body = c.body;
    else {
      body = JSON.stringify(c.body);
      if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
    }
  }
  const started = Date.now();
  const signal = AbortSignal.any([ctx.run.abort.signal, AbortSignal.timeout((c.timeoutSec || 60) * 1000)]);
  const res = await fetch(c.url, { method, headers, body, signal });
  const text = await res.text();
  let data: unknown = text;
  const ct = res.headers.get("content-type") ?? "";
  if (c.responseType === "json" || (c.responseType !== "text" && ct.includes("json"))) {
    try {
      data = JSON.parse(text);
    } catch {
      if (c.responseType === "json") throw new StepError("Response is not valid JSON", { status: res.status, body: text.slice(0, 2000) });
    }
  }
  log(step, res.ok ? "info" : "error", `${method} ${c.url} → ${res.status} (${Date.now() - started} ms)`);
  const out = { status: res.status, ok: res.ok, headers: Object.fromEntries(res.headers.entries()), body: data };
  if (!res.ok && c.failOnStatus !== false) throw new StepError(`HTTP ${res.status} ${res.statusText}`, out);
  return out;
}

function kvList(list: unknown, scope: ExprScope): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(list))
    for (const h of list) if (h?.key?.trim()) out[resolveText(h.key, scope).trim()] = resolveText(h.value, scope);
  return out;
}

async function loadFlowForRun(idOrName: string): Promise<RunnableFlow> {
  const db = await getDb();
  const doc = ObjectId.isValid(idOrName)
    ? await db.collection("flows").findOne({ _id: new ObjectId(idOrName) })
    : await db.collection("flows").findOne({ name: idOrName });
  if (!doc) throw new StepError(`Flow “${idOrName}” not found`);
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    nodes: doc.nodes ?? [],
    edges: doc.edges ?? [],
    params: doc.params ?? [],
    vars: doc.vars ?? [],
    settings: doc.settings ?? {},
  };
}

async function subflowExec(ctx: GraphCtx, step: FlowStep, idOrName: string, params: Record<string, string>) {
  const child = await loadFlowForRun(idOrName);
  if (ctx.run.opts.dryRun) return { dryRun: true, flow: child.name, params };
  const childId = await startFlowRun(child, {
    trigger: "subflow",
    params,
    depth: (ctx.run.opts.depth ?? 0) + 1,
    dryRun: ctx.run.opts.dryRun,
  });
  log(step, "info", `started flow “${child.name}” (run ${childId})`);
  const onAbort = () => cancelFlowRun(childId);
  ctx.run.abort.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const r = await waitFlowRun(childId);
    if (r.status !== "success") throw new StepError(`flow “${child.name}” ${r.status}: ${r.error ?? ""}`, { runId: childId });
    return r.output;
  } finally {
    ctx.run.abort.signal.removeEventListener("abort", onAbort);
  }
}

async function execNode(
  ctx: GraphCtx,
  node: FlowNode,
  scope: ExprScope,
  step: FlowStep,
): Promise<{ output: unknown; branches: string[] }> {
  const c = node.config ?? {};
  const out = (output: unknown, branch = "out") => ({ output, branches: [branch] });

  switch (node.type) {
    case "trigger":
      return out(scope.$input);

    case "shell": {
      const command = resolveText(c.command ?? "", scope);
      if (!command.trim()) throw new StepError("Command is empty");
      const r: any = await shellExec(ctx, step, node.name, command, {
        targets: c.targets,
        sudo: c.sudo,
        parse: c.parse,
        interpreter: c.interpreter,
        timeoutSec: node.timeoutSec,
      });
      if (!r.ok && c.failOnExit !== false) {
        const bad = r.targets.find((t: any) => !t.ok);
        throw new StepError(
          `${bad?.target ?? "command"} ${bad?.status}${bad?.exitCode != null ? ` (exit ${bad.exitCode})` : ""}${
            bad?.stderr || bad?.stdout ? `: ${lastLines(bad.stderr || bad.stdout)}` : ""
          }`,
          r,
        );
      }
      return out(r);
    }

    case "code": {
      const result = await runCode(
        String(c.code ?? ""),
        scope,
        {
          $log: (t) => log(step, "info", String(t)),
          $warn: (t) => log(step, "warn", String(t)),
          $run: async (command, o = {}) => {
            const r: any = await shellExec(ctx, step, `${node.name} · $run`, String(command), o as any);
            if (!r.ok && o.throw !== false)
              throw new Error(`$run failed: ${lastLines(r.targets?.[0]?.stderr || r.stdout || "") || r.exitCode}`);
            return r;
          },
          $http: (url, o = {}) =>
            httpExec(ctx, step, { failOnStatus: false, ...(o as any), url: String(url) }),
          $setVar: (k, v) => {
            ctx.run.vars[k] = v;
          },
          $flow: (idOrName, params = {}) => subflowExec(ctx, step, idOrName, params),
          signal: ctx.run.abort.signal,
        },
        (Number(node.timeoutSec) || 120) * 1000,
      );
      return out(result === undefined ? scope.$input : result);
    }

    case "http": {
      return out(
        await httpExec(ctx, step, {
          method: c.method,
          url: resolveText(c.url ?? "", scope).trim(),
          headers: kvList(c.headers, scope),
          body: typeof c.body === "string" && c.body.trim() ? resolveValue(c.body, scope) : undefined,
          responseType: c.responseType,
          failOnStatus: c.failOnStatus,
          timeoutSec: node.timeoutSec,
        }),
      );
    }

    case "if": {
      const v = evalCondition(c.condition ?? "", scope);
      log(step, "info", `condition is ${v ? "true" : "false"}`);
      return out(scope.$input, v ? "true" : "false");
    }

    case "switch": {
      const v = evalCondition(c.value ?? "", scope);
      const cases: string[] = Array.isArray(c.cases) ? c.cases : [];
      const i = cases.findIndex((k) => String(resolveValue(k, scope)) === String(v));
      log(step, "info", `value ${JSON.stringify(v)} → ${i >= 0 ? `case “${cases[i]}”` : "default"}`);
      return out(scope.$input, i >= 0 ? `case-${i}` : "default");
    }

    case "loop": {
      // only reached when testing the node on its own: show the items it would iterate
      const raw = c.items?.trim() ? evalCondition(c.items, scope) : scope.$input;
      return out(asItems(raw), "done");
    }

    case "merge": {
      const m = c.mode ?? "object";
      const vals = Object.values(scope.$inputs);
      if (m === "array") return out(vals);
      if (m === "first") return out(vals[0]);
      if (m === "deep") return out(Object.assign({}, ...vals.filter(isObj)));
      return out(scope.$inputs);
    }

    case "set": {
      const fields: { name: string; value: string; asVar?: boolean }[] = Array.isArray(c.fields) ? c.fields : [];
      const obj: Record<string, unknown> = c.mode === "replace" || !isObj(scope.$input) ? {} : { ...scope.$input };
      for (const f of fields) {
        if (!f.name?.trim()) continue;
        const v = resolveValue(f.value, scope);
        if (f.asVar) ctx.run.vars[f.name.trim()] = v;
        else setPath(obj, f.name.trim(), v);
      }
      return out(c.mode === "vars" ? scope.$input : obj);
    }

    case "wait": {
      const s = Number(resolveValue(String(c.seconds ?? 0), scope)) || 0;
      log(step, "info", `waiting ${s}s`);
      await sleep(Math.min(s, 24 * 3600) * 1000, ctx.run.abort.signal);
      return out(scope.$input);
    }

    case "log": {
      const text = resolveText(c.message ?? "", scope);
      log(step, c.level === "warn" ? "warn" : c.level === "error" ? "error" : "info", text);
      return out(scope.$input);
    }

    case "assert": {
      const v = evalCondition(c.condition ?? "", scope);
      if (!v) throw new StepError(resolveText(c.message || "assertion failed", scope), scope.$input);
      log(step, "info", "assertion passed");
      return out(scope.$input);
    }

    case "script": {
      if (!c.scriptId) throw new StepError("Pick a saved script");
      const s = await loadScript(c.scriptId);
      if (!s) throw new StepError("Saved script not found (deleted?)");
      const params = Object.fromEntries(
        Object.entries((c.params ?? {}) as Record<string, string>).map(([k, v]) => [k, resolveText(v, scope)]),
      );
      const targets = c.targets?.length ? c.targets : s.defaultTargets?.length ? s.defaultTargets : ctx.run.flow.settings?.targets ?? [];
      if (ctx.run.opts.dryRun) return out({ dryRun: true, script: s.name, targets, params });
      const r = await runScriptHeadless(s, { targets, params, title: `${ctx.run.flow.name} · ${node.name}` });
      step.cmdRunIds = r.runIds;
      // collect stdout of the last command run for downstream nodes
      let stdout = "";
      const lastId = r.runIds.at(-1);
      if (lastId) {
        const lr = await waitForRun(lastId).catch(() => null);
        stdout = lr ? joinStream(lr.targets[0]?.chunks ?? [], "o") : "";
      }
      const res = { ok: r.ok, message: r.message, runIds: r.runIds, stdout, lines: splitLines(stdout) };
      if (!r.ok) throw new StepError(r.message, res);
      return out(res);
    }

    case "subflow": {
      if (!c.flowId) throw new StepError("Pick a flow to run");
      const params = Object.fromEntries(
        Object.entries((c.params ?? {}) as Record<string, string>).map(([k, v]) => [k, resolveText(v, scope)]),
      );
      return out(await subflowExec(ctx, step, c.flowId, params));
    }

    default:
      return out(scope.$input);
  }
}

function setPath(obj: Record<string, any>, path: string, v: unknown) {
  const parts = path.split(".");
  let o = obj;
  for (const p of parts.slice(0, -1)) o = o[p] = isObj(o[p]) ? { ...o[p] } : {};
  o[parts.at(-1)!] = v;
}

/* --------------------------------- testing --------------------------------- */

/** evaluate a test assertion against a finished run */
export function checkAssertion(
  a: { kind: string; nodeId?: string; expected?: string; expr?: string },
  run: FlowRunView,
  flow: RunnableFlow,
): { pass: boolean; detail: string } {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const nodeOut: Record<string, unknown> = {};
  for (const s of run.steps) if (s.output !== undefined) nodeOut[s.name] = s.output;
  if (a.kind === "flowStatus") {
    const exp = a.expected || "success";
    return { pass: run.status === exp, detail: `run ${run.status}${run.error ? `: ${run.error}` : ""}` };
  }
  if (a.kind === "nodeStatus") {
    const n = a.nodeId ? byId.get(a.nodeId) : undefined;
    if (!n) return { pass: false, detail: "node not found" };
    const steps = run.steps.filter((s) => s.nodeId === n.id);
    const st = steps.at(-1)?.status ?? "not run";
    const norm = st === "mocked" || st === "pinned" ? "success" : st;
    const exp = a.expected || "success";
    return { pass: norm === exp, detail: `${n.name}: ${st}` };
  }
  try {
    const v = evalExpr(a.expr || "false", {
      $input: run.output,
      $inputs: {},
      $node: nodeOut,
      $params: run.params,
      $vars: run.vars,
      $trigger: {},
      $status: run.status,
      $output: run.output,
      $steps: run.steps,
      $error: run.error,
    });
    return { pass: !!v, detail: `→ ${JSON.stringify(v)?.slice(0, 200)}` };
  } catch (e: any) {
    return { pass: false, detail: e?.message || String(e) };
  }
}
