import { getDb } from "@/lib/db";
import { liveFlowRunIds, RunnableFlow, startFlowRun } from "./engine";
import type { FlowNode, FlowSchedule } from "./types";

const clamp = (n: unknown, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.floor(Number(n) || 0)));

export function normFlowSchedule(s: Partial<FlowSchedule> | null | undefined): FlowSchedule | null {
  if (!s || !s.type || s.type === "off") return null;
  if (!["interval", "hourly", "daily", "weekly"].includes(s.type)) return null;
  return {
    type: s.type,
    every: clamp(s.every || 15, 1, 7 * 24 * 60),
    minute: clamp(s.minute, 0, 59),
    hour: clamp(s.hour, 0, 23),
    weekday: clamp(s.weekday, 0, 6),
  };
}

/** next time (server local time) strictly after `from` that matches the schedule */
export function nextFlowRun(s: FlowSchedule | null, from = new Date()): Date | null {
  if (!s || s.type === "off") return null;
  const d = new Date(from);
  d.setSeconds(0, 0);
  if (s.type === "interval") return new Date(d.getTime() + (s.every ?? 15) * 60_000);
  if (s.type === "hourly") {
    d.setMinutes(s.minute ?? 0);
    if (d <= from) d.setHours(d.getHours() + 1);
    return d;
  }
  d.setHours(s.hour ?? 0, s.minute ?? 0, 0, 0);
  if (s.type === "daily") {
    if (d <= from) d.setDate(d.getDate() + 1);
    return d;
  }
  d.setDate(d.getDate() + (((s.weekday ?? 0) - d.getDay() + 7) % 7));
  if (d <= from) d.setDate(d.getDate() + 7);
  return d;
}

export function triggerSchedule(nodes: FlowNode[]): FlowSchedule | null {
  return normFlowSchedule(nodes.find((n) => n.type === "trigger")?.config?.schedule);
}

const g = globalThis as unknown as { _hexFlowTimer?: NodeJS.Timeout };

/** run scheduled flows when due (idempotent) */
export function startFlowScheduler() {
  if (g._hexFlowTimer) return;
  const tick = async () => {
    try {
      const db = await getDb();
      const flows = db.collection("flows");
      const now = new Date();
      const due = await flows.find({ enabled: true, nextRunAt: { $lte: now } }).toArray();
      for (const f of due) {
        const sched = triggerSchedule(f.nodes ?? []);
        const next = nextFlowRun(sched, now);
        // claim the slot first so a second instance does not fire twice
        const claimed = await flows.updateOne({ _id: f._id, nextRunAt: f.nextRunAt }, { $set: { nextRunAt: next } });
        if (!claimed.modifiedCount || !sched) continue;
        const id = f._id.toHexString();
        if (liveFlowRunIds(id).length) {
          console.log(`flow ${f.name}: skipped scheduled run, previous run still active`);
          continue;
        }
        const flow: RunnableFlow = {
          id,
          name: f.name,
          nodes: f.nodes ?? [],
          edges: f.edges ?? [],
          params: f.params ?? [],
          vars: f.vars ?? [],
          settings: f.settings ?? {},
        };
        startFlowRun(flow, { trigger: "schedule" }).catch((e) => console.error(`scheduled flow ${f.name} failed`, e));
      }
    } catch (e) {
      console.warn("flow scheduler error", e);
    }
  };
  g._hexFlowTimer = setInterval(tick, 30_000);
  g._hexFlowTimer.unref?.();
  void tick();
}
