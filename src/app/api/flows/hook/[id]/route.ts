import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";

import { getDb } from "@/lib/db";
import { startFlowRun, waitFlowRun } from "@/lib/flows/engine";

export const dynamic = "force-dynamic";

/**
 * Webhook trigger for flows (public: authenticated by the flow's token).
 *   POST /api/flows/hook/<flowId>?token=…      (or header  x-flow-token: …)
 *   ?wait=1  waits for the run and returns its output
 * Body: JSON or text → $trigger.body; query string → $trigger.query; ?p.<name>=… sets params.
 */
async function handle(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = req.nextUrl;
  const token = req.headers.get("x-flow-token") ?? url.searchParams.get("token") ?? "";
  if (!ObjectId.isValid(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const db = await getDb();
  const f = await db.collection("flows").findOne({ _id: new ObjectId(id) });
  const trig = f?.nodes?.find((n: any) => n.type === "trigger");
  const expected: string | null = f?.webhookToken ?? null;
  const ok =
    !!f &&
    f.enabled !== false &&
    !!trig?.config?.webhook &&
    !!expected &&
    token.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  if (!ok) return NextResponse.json({ error: "not found" }, { status: 404 });

  let body: unknown = undefined;
  if (req.method !== "GET") {
    const text = await req.text();
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = text;
    }
  }
  const query: Record<string, string> = {};
  const runParams: Record<string, string> = {};
  for (const [k, v] of url.searchParams) {
    if (k === "token" || k === "wait") continue;
    if (k.startsWith("p.")) runParams[k.slice(2)] = v;
    else query[k] = v;
  }
  try {
    const runId = await startFlowRun(
      { id, name: f!.name, nodes: f!.nodes ?? [], edges: f!.edges ?? [], params: f!.params ?? [], vars: f!.vars ?? [], settings: f!.settings ?? {} },
      { trigger: "webhook", body, query, params: runParams },
    );
    if (url.searchParams.get("wait") !== "1") return NextResponse.json({ runId }, { status: 202 });
    const run = await waitFlowRun(runId);
    return NextResponse.json(
      { runId, status: run.status, error: run.error, output: run.output },
      { status: run.status === "success" ? 200 : 500 },
    );
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 400 });
  }
}

export { handle as GET, handle as POST, handle as PUT };
