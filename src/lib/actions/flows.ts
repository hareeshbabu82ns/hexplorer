"use server";

import crypto from "node:crypto";
import { ObjectId } from "mongodb";

import { getDb } from "@/lib/db";
import { encryptSecret } from "@/lib/secrets";
import {
  cancelFlowRun,
  checkAssertion,
  getLiveFlowRun,
  RunnableFlow,
  startFlowRun,
  waitFlowRun,
} from "@/lib/flows/engine";
import { nextFlowRun, triggerSchedule } from "@/lib/flows/scheduler";
import { FLOW_TEMPLATES } from "@/lib/flows/templates";
import {
  DEFAULT_SETTINGS,
  FlowDef,
  FlowInput,
  FlowRunSummary,
  FlowRunView,
  FlowSummary,
  NODE_SPECS,
  TestResult,
  validateFlow,
} from "@/lib/flows/types";

export type FlowResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** shown instead of a stored secret variable; saving it back keeps the stored value */
const SECRET_MASK = "••••••••";

async function requireUser() {
  const [{ headers }, { auth }] = await Promise.all([import("next/headers"), import("@/lib/auth")]);
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  if (!session?.user) throw new Error("Not signed in");
  return session.user;
}

async function guarded<T>(fn: () => Promise<T>): Promise<FlowResult<T>> {
  try {
    await requireUser();
    return { ok: true, data: await fn() };
  } catch (e: any) {
    return { ok: false, error: (e?.message || String(e)).trim() };
  }
}

const oid = (id: string) => {
  if (!ObjectId.isValid(id)) throw new Error(`invalid id: ${id}`);
  return new ObjectId(id);
};

async function cols() {
  const db = await getDb();
  return {
    flows: db.collection<any>("flows"),
    versions: db.collection<any>("flow_versions"),
    runs: db.collection<any>("flow_runs"),
  };
}

/* -------------------------------- serialize -------------------------------- */

function serialize(d: any): FlowDef {
  return {
    id: d._id.toHexString(),
    name: d.name,
    description: d.description ?? "",
    tags: d.tags ?? [],
    params: d.params ?? [],
    vars: (d.vars ?? []).map((v: any) => ({ ...v, value: v.secret && v.value ? SECRET_MASK : (v.value ?? "") })),
    nodes: d.nodes ?? [],
    edges: d.edges ?? [],
    tests: d.tests ?? [],
    settings: { ...DEFAULT_SETTINGS, ...(d.settings ?? {}) },
    enabled: d.enabled !== false,
    favorite: !!d.favorite,
    version: d.version ?? 1,
    webhookToken: d.webhookToken ?? null,
    createdAt: new Date(d.createdAt ?? Date.now()).toISOString(),
    updatedAt: new Date(d.updatedAt ?? d.createdAt ?? Date.now()).toISOString(),
  };
}

const VAR_NAME = /^[a-zA-Z_]\w*$/;
const PARAM_NAME = /^[a-zA-Z_]\w*$/;

/** validate + normalise an editor payload; `prevVars` supplies stored secrets */
function clean(input: FlowInput, prevVars: any[] = []) {
  const name = input.name?.trim();
  if (!name) throw new Error("Flow name is required");
  const nodes = (input.nodes ?? []).map((n) => {
    if (!NODE_SPECS[n.type]) throw new Error(`Unknown node type ${n.type}`);
    return {
      id: String(n.id),
      type: n.type,
      name: String(n.name ?? "").trim().slice(0, 80),
      position: { x: Math.round(Number(n.position?.x) || 0), y: Math.round(Number(n.position?.y) || 0) },
      config: n.config ?? {},
      ...(n.disabled ? { disabled: true } : {}),
      ...(n.notes?.trim() ? { notes: n.notes.trim() } : {}),
      ...(n.onError && n.onError !== "stop" ? { onError: n.onError } : {}),
      ...(n.retry?.times ? { retry: { times: Math.min(Number(n.retry.times) || 0, 10), delayMs: Number(n.retry.delayMs) || 1000 } } : {}),
      ...(n.timeoutSec ? { timeoutSec: Math.max(1, Number(n.timeoutSec)) } : {}),
      ...(n.pinned !== undefined ? { pinned: n.pinned } : {}),
      ...(n.size ? { size: { w: Number(n.size.w) || 260, h: Number(n.size.h) || 140 } } : {}),
    };
  });
  const ids = new Set(nodes.map((n) => n.id));
  const seenEdge = new Set<string>();
  const edges = (input.edges ?? [])
    .filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target)
    .filter((e) => {
      const k = `${e.source}|${e.sourceHandle}|${e.target}`;
      if (seenEdge.has(k)) return false;
      seenEdge.add(k);
      return true;
    })
    .map((e) => ({ id: String(e.id), source: e.source, sourceHandle: e.sourceHandle || "out", target: e.target }));
  const problems = validateFlow({ nodes: nodes as any, edges });
  if (problems.length) throw new Error(problems[0]);

  const seenP = new Set<string>();
  const params = (input.params ?? []).map((p) => {
    const n = p.name?.trim();
    if (!n || !PARAM_NAME.test(n)) throw new Error(`Invalid parameter name “${p.name}”`);
    if (seenP.has(n)) throw new Error(`Duplicate parameter “${n}”`);
    seenP.add(n);
    return {
      name: n,
      label: p.label?.trim() || undefined,
      type: (["text", "number", "select", "bool", "secret"] as const).includes(p.type) ? p.type : "text",
      default: p.type === "secret" ? undefined : (p.default ?? undefined),
      options: p.type === "select" ? (p.options ?? []).map((o) => o.trim()).filter(Boolean) : undefined,
      required: !!p.required,
      description: p.description?.trim() || undefined,
    };
  });
  const seenV = new Set<string>();
  const vars = (input.vars ?? []).map((v) => {
    const n = v.name?.trim();
    if (!n || !VAR_NAME.test(n)) throw new Error(`Invalid variable name “${v.name}” (letters, digits and _)`);
    if (seenV.has(n)) throw new Error(`Duplicate variable “${n}”`);
    seenV.add(n);
    if (!v.secret) return { name: n, value: v.value ?? "" };
    if (v.value === SECRET_MASK) {
      const prev = prevVars.find((p) => p.name === n && p.secret);
      return { name: n, value: prev?.value ?? "", secret: true };
    }
    return { name: n, value: v.value ? encryptSecret(v.value) : "", secret: true };
  });
  const tests = (input.tests ?? []).map((t) => ({
    id: String(t.id),
    name: t.name?.trim() || "Untitled test",
    params: t.params ?? {},
    mocks: Object.fromEntries(Object.entries(t.mocks ?? {}).filter(([k]) => ids.has(k))),
    assertions: (t.assertions ?? []).map((a) => ({ ...a, id: String(a.id) })),
  }));
  return {
    name: name.slice(0, 100),
    description: input.description?.trim() ?? "",
    tags: [...new Set((input.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))],
    params,
    vars,
    nodes,
    edges,
    tests,
    settings: {
      targets: input.settings?.targets ?? [],
      timeoutSec: Math.max(5, Number(input.settings?.timeoutSec) || DEFAULT_SETTINGS.timeoutSec),
      keepRuns: Math.max(0, Number(input.settings?.keepRuns ?? DEFAULT_SETTINGS.keepRuns)),
    },
    enabled: input.enabled !== false,
    favorite: !!input.favorite,
  };
}

function scheduleFields(doc: { nodes: any[]; enabled: boolean }) {
  const s = triggerSchedule(doc.nodes);
  return { nextRunAt: doc.enabled && s ? nextFlowRun(s) : null };
}

/* ----------------------------------- CRUD ---------------------------------- */

export async function listFlows() {
  return guarded(async (): Promise<FlowSummary[]> => {
    const { flows } = await cols();
    const docs = await flows.find({}, { projection: { vars: 0 } }).sort({ favorite: -1, name: 1 }).toArray();
    return docs.map((d) => {
      const trig = (d.nodes ?? []).find((n: any) => n.type === "trigger");
      return {
        id: d._id.toHexString(),
        name: d.name,
        description: d.description ?? "",
        tags: d.tags ?? [],
        enabled: d.enabled !== false,
        favorite: !!d.favorite,
        nodeCount: (d.nodes ?? []).filter((n: any) => n.type !== "note").length,
        testCount: (d.tests ?? []).length,
        schedule: triggerSchedule(d.nodes ?? []),
        nextRunAt: d.nextRunAt ? new Date(d.nextRunAt).toISOString() : null,
        webhook: !!(trig?.config?.webhook && d.webhookToken),
        version: d.version ?? 1,
        updatedAt: new Date(d.updatedAt ?? d.createdAt).toISOString(),
        lastRun: d.lastRun
          ? { id: d.lastRun.id, status: d.lastRun.status, at: new Date(d.lastRun.at).toISOString(), durationMs: d.lastRun.durationMs ?? null }
          : null,
        runCount: d.runCount ?? 0,
      };
    });
  });
}

export async function getFlow(id: string) {
  return guarded(async () => {
    const { flows } = await cols();
    const d = await flows.findOne({ _id: oid(id) });
    if (!d) throw new Error("Flow not found");
    return serialize(d);
  });
}

export async function listFlowTemplates() {
  return guarded(async () => FLOW_TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description })));
}

export async function createFlow(input: { name: string; template?: string; description?: string }) {
  return guarded(async () => {
    const tpl = FLOW_TEMPLATES.find((t) => t.key === (input.template || "blank")) ?? FLOW_TEMPLATES[0];
    const built = tpl.build();
    const doc = clean({ ...built, name: input.name || tpl.name, description: input.description || built.description });
    const { flows } = await cols();
    const now = new Date();
    const res = await flows.insertOne({
      ...doc,
      ...scheduleFields(doc),
      version: 1,
      runCount: 0,
      webhookToken: null,
      createdAt: now,
      updatedAt: now,
    });
    return res.insertedId.toHexString();
  });
}

export async function saveFlow(input: FlowInput & { id: string; message?: string; baseVersion?: number }) {
  return guarded(async () => {
    const { flows, versions } = await cols();
    const prev = await flows.findOne({ _id: oid(input.id) });
    if (!prev) throw new Error("Flow not found");
    if (input.baseVersion && prev.version && input.baseVersion < prev.version)
      throw new Error(`This flow was saved elsewhere (v${prev.version}). Reload or save a copy.`);
    const doc = clean(input, prev.vars ?? []);
    const version = (prev.version ?? 1) + 1;
    // keep the previous definition as a version
    const { _id: _i, lastRun: _l, runCount: _r, nextRunAt: _n, ...snap } = prev;
    await versions.insertOne({
      flowId: input.id,
      version: prev.version ?? 1,
      message: input.message?.trim() || null,
      snapshot: snap,
      savedAt: prev.updatedAt ?? new Date(),
    });
    const old = await versions.find({ flowId: input.id }, { projection: { _id: 1 } }).sort({ version: -1 }).skip(50).toArray();
    if (old.length) await versions.deleteMany({ _id: { $in: old.map((o) => o._id) } });
    await flows.updateOne(
      { _id: prev._id },
      { $set: { ...doc, ...scheduleFields(doc), version, updatedAt: new Date() } },
    );
    return serialize(await flows.findOne({ _id: prev._id }));
  });
}

export async function deleteFlow(id: string) {
  return guarded(async () => {
    const { flows, versions, runs } = await cols();
    await flows.deleteOne({ _id: oid(id) });
    await versions.deleteMany({ flowId: id });
    await runs.deleteMany({ flowId: id });
  });
}

export async function duplicateFlow(id: string) {
  return guarded(async () => {
    const { flows } = await cols();
    const src = await flows.findOne({ _id: oid(id) });
    if (!src) throw new Error("Flow not found");
    const base = String(src.name).replace(/ \(copy(?: \d+)?\)$/, "");
    const taken = new Set((await flows.find({}, { projection: { name: 1 } }).toArray()).map((d) => String(d.name)));
    let name = `${base} (copy)`;
    for (let n = 2; taken.has(name); n++) name = `${base} (copy ${n})`;
    const now = new Date();
    const { _id: _i, lastRun: _l, runCount: _r, webhookToken: _w, nextRunAt: _n, ...rest } = src;
    const res = await flows.insertOne({
      ...rest,
      name,
      favorite: false,
      enabled: false,
      nextRunAt: null,
      version: 1,
      runCount: 0,
      webhookToken: null,
      createdAt: now,
      updatedAt: now,
    });
    return res.insertedId.toHexString();
  });
}

export async function setFlowFlags(id: string, flags: { enabled?: boolean; favorite?: boolean }) {
  return guarded(async () => {
    const { flows } = await cols();
    const d = await flows.findOne({ _id: oid(id) }, { projection: { nodes: 1, enabled: 1 } });
    if (!d) throw new Error("Flow not found");
    const set: any = {};
    if (flags.favorite !== undefined) set.favorite = flags.favorite;
    if (flags.enabled !== undefined) {
      set.enabled = flags.enabled;
      Object.assign(set, scheduleFields({ nodes: d.nodes ?? [], enabled: flags.enabled }));
    }
    await flows.updateOne({ _id: d._id }, { $set: set });
  });
}

/** create (or rotate) the webhook token; null disables it */
export async function setFlowWebhook(id: string, enable: boolean) {
  return guarded(async () => {
    const { flows } = await cols();
    const token = enable ? crypto.randomBytes(24).toString("base64url") : null;
    await flows.updateOne({ _id: oid(id) }, { $set: { webhookToken: token } });
    return token;
  });
}

/** JSON export (secret variable values are never exported) */
export async function exportFlows(ids?: string[]) {
  return guarded(async () => {
    const { flows } = await cols();
    const docs = await flows.find(ids?.length ? { _id: { $in: ids.map(oid) } } : {}).toArray();
    return JSON.stringify(
      docs.map((d) => ({
        hexplorerFlow: 1,
        name: d.name,
        description: d.description ?? "",
        tags: d.tags ?? [],
        params: d.params ?? [],
        vars: (d.vars ?? []).map((v: any) => (v.secret ? { name: v.name, value: "", secret: true } : v)),
        nodes: d.nodes ?? [],
        edges: d.edges ?? [],
        tests: d.tests ?? [],
        settings: { ...(d.settings ?? {}), targets: [] },
      })),
      null,
      2,
    );
  });
}

export async function importFlows(json: string) {
  return guarded(async () => {
    let arr: any;
    try {
      arr = JSON.parse(json);
    } catch {
      throw new Error("Not valid JSON");
    }
    if (!Array.isArray(arr)) arr = [arr];
    const docs = arr.map((x: any) =>
      clean({ ...x, vars: (x.vars ?? []).map((v: any) => ({ ...v, value: v.secret ? "" : v.value })), enabled: false, favorite: false }),
    );
    if (!docs.length) return [];
    const { flows } = await cols();
    const now = new Date();
    const res = await flows.insertMany(
      docs.map((d: any) => ({ ...d, nextRunAt: null, version: 1, runCount: 0, webhookToken: null, createdAt: now, updatedAt: now })),
    );
    return Object.values(res.insertedIds).map((i) => (i as ObjectId).toHexString());
  });
}

/* --------------------------------- versions -------------------------------- */

export async function listFlowVersions(flowId: string) {
  return guarded(async () => {
    const { versions } = await cols();
    const docs = await versions
      .find({ flowId }, { projection: { "snapshot.nodes": 0, "snapshot.edges": 0, "snapshot.vars": 0, "snapshot.tests": 0 } })
      .sort({ version: -1 })
      .toArray();
    return docs.map((d) => ({
      id: d._id.toHexString(),
      version: d.version,
      message: d.message as string | null,
      name: d.snapshot?.name as string,
      savedAt: new Date(d.savedAt).toISOString(),
    }));
  });
}

/** a stored version, shaped like a flow so the editor can load it as a draft */
export async function getFlowVersion(versionId: string) {
  return guarded(async () => {
    const { versions, flows } = await cols();
    const v = await versions.findOne({ _id: oid(versionId) });
    if (!v) throw new Error("Version not found");
    const cur = await flows.findOne({ _id: oid(v.flowId) }, { projection: { version: 1, webhookToken: 1 } });
    return serialize({ ...v.snapshot, _id: oid(v.flowId), version: cur?.version ?? v.version, webhookToken: cur?.webhookToken });
  });
}

/* ----------------------------------- runs ---------------------------------- */

/** editor payload -> runnable flow (secret variables come from the stored flow) */
async function toRunnable(input: (FlowInput & { id?: string }) | null, id?: string): Promise<RunnableFlow> {
  const { flows } = await cols();
  const fid = input?.id ?? id;
  const stored = fid ? await flows.findOne({ _id: oid(fid) }) : null;
  if (!input) {
    if (!stored) throw new Error("Flow not found");
    return { id: fid!, name: stored.name, nodes: stored.nodes ?? [], edges: stored.edges ?? [], params: stored.params ?? [], vars: stored.vars ?? [], settings: stored.settings ?? DEFAULT_SETTINGS };
  }
  const doc = clean({ ...input, name: input.name || stored?.name || "Draft" }, stored?.vars ?? []);
  return { id: fid ?? null, name: doc.name, nodes: doc.nodes as any, edges: doc.edges, params: doc.params, vars: doc.vars, settings: doc.settings };
}

export async function runFlow(input: {
  id?: string;
  draft?: FlowInput & { id?: string };
  params?: Record<string, string>;
  usePinned?: boolean;
  dryRun?: boolean;
}) {
  return guarded(async () => {
    const flow = await toRunnable(input.draft ?? null, input.id);
    return startFlowRun(flow, {
      trigger: input.draft ? "test" : "manual",
      params: input.params,
      usePinned: input.usePinned,
      dryRun: input.dryRun,
    });
  });
}

/** run a single node with the given input (and outputs of earlier nodes for $node) */
export async function testFlowNode(input: {
  draft: FlowInput & { id?: string };
  nodeId: string;
  nodeInput: unknown;
  nodeOutputs: Record<string, unknown>;
  params?: Record<string, string>;
  dryRun?: boolean;
}) {
  return guarded(async () => {
    const flow = await toRunnable(input.draft);
    return startFlowRun(flow, {
      trigger: "test",
      params: input.params,
      dryRun: input.dryRun,
      only: { nodeId: input.nodeId, input: input.nodeInput, nodeOutputs: input.nodeOutputs ?? {} },
    });
  });
}

function runFromDoc(d: any): FlowRunView {
  return {
    id: d._id.toHexString(),
    flowId: d.flowId ?? null,
    flowName: d.flowName,
    trigger: d.trigger,
    status: d.status,
    startedAt: new Date(d.startedAt).toISOString(),
    finishedAt: d.finishedAt ? new Date(d.finishedAt).toISOString() : null,
    durationMs: d.durationMs ?? null,
    params: d.params ?? {},
    steps: d.steps ?? [],
    error: d.error ?? null,
    output: d.output,
    vars: d.vars ?? {},
  };
}

export async function pollFlowRun(id: string) {
  return guarded(async () => {
    const l = getLiveFlowRun(id);
    if (l) return l;
    const { runs } = await cols();
    const d = await runs.findOne({ _id: oid(id) });
    if (!d) throw new Error("Run not found");
    return runFromDoc(d);
  });
}

export async function cancelFlowRunAction(id: string) {
  return guarded(async () => cancelFlowRun(id));
}

export async function listFlowRuns(opts: { flowId?: string; status?: string; q?: string; limit?: number } = {}) {
  return guarded(async (): Promise<FlowRunSummary[]> => {
    const { runs } = await cols();
    const filter: any = {};
    if (opts.flowId) filter.flowId = opts.flowId;
    if (opts.status && opts.status !== "all") filter.status = opts.status;
    if (opts.q?.trim()) filter.flowName = { $regex: opts.q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    const docs = await runs
      .find(filter, { projection: { "steps.input": 0, "steps.output": 0, "steps.logs": 0, output: 0, vars: 0 } })
      .sort({ startedAt: -1 })
      .limit(Math.min(opts.limit ?? 100, 500))
      .toArray();
    return docs.map((d) => ({
      id: d._id.toHexString(),
      flowId: d.flowId ?? null,
      flowName: d.flowName,
      trigger: d.trigger,
      status: d.status,
      startedAt: new Date(d.startedAt).toISOString(),
      durationMs: d.durationMs ?? null,
      error: d.error ?? null,
      stepCount: (d.steps ?? []).filter((s: any) => s.status !== "skipped").length,
      failedSteps: (d.steps ?? []).filter((s: any) => s.status === "failed").length,
    }));
  });
}

export async function deleteFlowRuns(opts: { id?: string; flowId?: string; all?: boolean }) {
  return guarded(async () => {
    const { runs } = await cols();
    if (opts.id) await runs.deleteOne({ _id: oid(opts.id) });
    else if (opts.flowId) await runs.deleteMany({ flowId: opts.flowId });
    else if (opts.all) await runs.deleteMany({});
  });
}

/* ---------------------------------- tests ---------------------------------- */

export async function runFlowTests(input: { draft: FlowInput & { id?: string }; testIds?: string[] }) {
  return guarded(async (): Promise<TestResult[]> => {
    const flow = await toRunnable(input.draft);
    const tests = (input.draft.tests ?? []).filter((t) => !input.testIds?.length || input.testIds.includes(t.id));
    const results: TestResult[] = [];
    for (const t of tests) {
      const started = Date.now();
      try {
        const id = await startFlowRun(flow, { trigger: "test", params: t.params, mocks: t.mocks });
        const run = await waitFlowRun(id);
        const assertions = (t.assertions.length ? t.assertions : [{ id: "default", kind: "flowStatus", expected: "success" }]).map((a: any) => {
          const r = checkAssertion(a, run, flow);
          const node = a.nodeId ? flow.nodes.find((n) => n.id === a.nodeId)?.name : undefined;
          const label =
            a.label ||
            (a.kind === "flowStatus"
              ? `run is ${a.expected || "success"}`
              : a.kind === "nodeStatus"
                ? `${node ?? "node"} is ${a.expected || "success"}`
                : a.expr);
          return { id: a.id, label, ...r };
        });
        results.push({
          testId: t.id,
          name: t.name,
          pass: assertions.every((a) => a.pass),
          runId: id,
          status: run.status,
          durationMs: Date.now() - started,
          assertions,
          error: run.error,
        });
      } catch (e: any) {
        results.push({
          testId: t.id,
          name: t.name,
          pass: false,
          runId: "",
          status: "failed",
          durationMs: Date.now() - started,
          assertions: [],
          error: e?.message || String(e),
        });
      }
    }
    return results;
  });
}

/* --------------------------------- pickers --------------------------------- */

/** data for node config dropdowns: other flows and saved Commands scripts */
export async function listFlowPickers() {
  return guarded(async () => {
    const db = await getDb();
    const [f, s] = await Promise.all([
      db.collection("flows").find({}, { projection: { name: 1, params: 1 } }).sort({ name: 1 }).toArray(),
      db.collection("command_scripts").find({}, { projection: { name: 1, params: 1 } }).sort({ name: 1 }).toArray(),
    ]);
    return {
      flows: f.map((x) => ({ id: x._id.toHexString(), name: x.name as string, params: (x.params ?? []) as any[] })),
      scripts: s.map((x) => ({ id: x._id.toHexString(), name: x.name as string, params: (x.params ?? []) as any[] })),
    };
  });
}
