import vm from "node:vm";

import { shq } from "@/lib/commands/template";

/**
 * Expression + code evaluation for flows (server only).
 *
 * node:vm is NOT a security boundary: flows are authored by signed-in admins who can
 * already run shell commands on every server, so the sandbox only isolates globals and
 * enforces timeouts — it does not try to contain hostile code.
 */

export interface ExprScope {
  $input: unknown;
  $inputs: Record<string, unknown>;
  $node: Record<string, unknown>;
  $params: Record<string, string>;
  $vars: Record<string, unknown>;
  $item?: unknown;
  $index?: number;
  $trigger: Record<string, unknown>;
  [k: string]: unknown;
}

const helpers = {
  q: (x: unknown) => shq(typeof x === "string" ? x : x == null ? "" : typeof x === "object" ? JSON.stringify(x) : String(x)),
  json: (x: unknown) => JSON.stringify(x, null, 2),
  lines: (x: unknown) =>
    String(x ?? "")
      .split("\n")
      .map((l) => l.trimEnd())
      .filter(Boolean),
};

function contextFor(scope: ExprScope, extra: Record<string, unknown> = {}) {
  const $ = (name: string) => scope.$node[name];
  // params are also available as top level names ({{ path }}), but never shadow $-names/helpers
  const ctx: Record<string, unknown> = { ...scope.$params };
  Object.assign(ctx, helpers, scope, { $, $json: scope.$input, Math, JSON, Date, ...extra });
  return vm.createContext(ctx, { codeGeneration: { strings: false, wasm: false } });
}

const EXPR_TIMEOUT = 1000;

export function evalExpr(expr: string, scope: ExprScope): unknown {
  const src = expr.trim();
  if (!src) return undefined;
  try {
    return new vm.Script(`(${src})`, { filename: "expression" }).runInContext(contextFor(scope), {
      timeout: EXPR_TIMEOUT,
    });
  } catch (e: any) {
    throw new Error(`Expression “${src.length > 80 ? src.slice(0, 80) + "…" : src}”: ${e?.message || e}`);
  }
}

const TOKEN = /(\\?)\{\{([\s\S]+?)\}\}/g;
const GO_TPL = /^\s*(\.|json \.|range |end\b|if \.|else\b)/;
const ONLY = /^\s*\{\{([\s\S]+?)\}\}\s*$/;

const stringify = (v: unknown) =>
  v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);

/** resolve {{ }} in a string; a string that is one expression keeps the raw value */
export function resolveValue(value: unknown, scope: ExprScope): unknown {
  if (typeof value === "string") {
    if (!value.includes("{{")) return value;
    const only = value.match(ONLY);
    if (only && !only[1].includes("}}") && !value.trimStart().startsWith("\\") && !GO_TPL.test(only[1]))
      return evalExpr(only[1], scope);
    // \{{ … }} is literal, and so are Go templates such as docker's {{.Names}}
    return value.replace(TOKEN, (all, esc: string, e: string) =>
      esc ? all.slice(1) : GO_TPL.test(e) ? all : stringify(evalExpr(e, scope)),
    );
  }
  if (Array.isArray(value)) return value.map((v) => resolveValue(v, scope));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveValue(v, scope)]));
  return value;
}

/** resolve {{ }} and always return text */
export function resolveText(value: unknown, scope: ExprScope): string {
  return stringify(resolveValue(value ?? "", scope));
}

/** a condition field: plain js (no braces needed) or a {{ }} template */
export function evalCondition(src: string, scope: ExprScope): unknown {
  const s = String(src ?? "").trim();
  if (!s) return false;
  return s.includes("{{") ? resolveValue(s, scope) : evalExpr(s, scope);
}

export interface CodeApi {
  $log: (...args: unknown[]) => void;
  $warn: (...args: unknown[]) => void;
  $run: (command: string, opts?: Record<string, unknown>) => Promise<unknown>;
  $http: (url: string, opts?: Record<string, unknown>) => Promise<unknown>;
  $setVar: (name: string, value: unknown) => void;
  $flow: (flowIdOrName: string, params?: Record<string, string>) => Promise<unknown>;
  signal: AbortSignal;
}

/** run an async JavaScript body; `return` gives the node output */
export async function runCode(code: string, scope: ExprScope, api: CodeApi, timeoutMs: number) {
  const fmt = (a: unknown[]) => a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
  const consoleShim = {
    log: (...a: unknown[]) => api.$log(fmt(a)),
    info: (...a: unknown[]) => api.$log(fmt(a)),
    warn: (...a: unknown[]) => api.$warn(fmt(a)),
    error: (...a: unknown[]) => api.$warn(fmt(a)),
  };
  const ctx = contextFor(scope, {
    ...api,
    console: consoleShim,
    sleep: (ms: number) =>
      new Promise((r, j) => {
        const t = setTimeout(r, ms);
        api.signal.addEventListener("abort", () => (clearTimeout(t), j(new Error("cancelled"))), { once: true });
      }),
    fetch: (u: string, o?: RequestInit) => fetch(u, { ...o, signal: o?.signal ?? api.signal }),
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Buffer,
    structuredClone,
    setTimeout,
    clearTimeout,
  });
  let script: vm.Script;
  try {
    script = new vm.Script(`(async () => {\n${code}\n})()`, { filename: "code.js", lineOffset: -1 });
  } catch (e: any) {
    throw new Error(`Syntax error: ${e?.message || e}`);
  }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise((_, j) => {
    timer = setTimeout(() => j(new Error(`Code timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
  });
  try {
    const p = script.runInContext(ctx, { timeout: Math.min(timeoutMs, 30_000) }) as Promise<unknown>;
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** JSON safe, size bounded copy of a value for storing in run history */
export function snapshot(v: unknown, maxBytes = 64 * 1024): unknown {
  if (v === undefined) return undefined;
  let s: string;
  try {
    s = JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  } catch {
    return String(v);
  }
  if (s === undefined) return undefined;
  if (s.length <= maxBytes) return JSON.parse(s);
  return { __truncated: true, preview: s.slice(0, maxBytes), bytes: s.length };
}
