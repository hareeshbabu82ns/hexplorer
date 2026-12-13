import type { FlowEdge, FlowInput, FlowNode } from "./types";
import { DEFAULT_SETTINGS, NODE_SPECS } from "./types";

/** starter flows offered when creating a new flow */

let seq = 0;
const nid = () => `n${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function node(type: FlowNode["type"], name: string, x: number, y: number, config: Record<string, any> = {}, extra: Partial<FlowNode> = {}): FlowNode {
  return { id: nid(), type, name, position: { x, y }, config: { ...NODE_SPECS[type].defaults(), ...config }, ...extra };
}
const edge = (a: FlowNode, b: FlowNode, handle = "out"): FlowEdge => ({
  id: `e-${a.id}-${handle}-${b.id}`,
  source: a.id,
  sourceHandle: handle,
  target: b.id,
});

export interface FlowTemplate {
  key: string;
  name: string;
  description: string;
  build: () => Omit<FlowInput, "name"> & { name?: string };
}

const base = { tags: [] as string[], params: [], vars: [], tests: [], settings: { ...DEFAULT_SETTINGS }, enabled: true, favorite: false };

export const FLOW_TEMPLATES: FlowTemplate[] = [
  {
    key: "blank",
    name: "Blank flow",
    description: "Just a trigger — build from scratch",
    build: () => {
      const t = node("trigger", "Start", 80, 160);
      return { ...base, description: "", nodes: [t], edges: [] };
    },
  },
  {
    key: "disk-alert",
    name: "Disk usage alert",
    description: "Check disk usage on servers and warn about full filesystems",
    build: () => {
      const t = node("trigger", "Start", 40, 160);
      const df = node("shell", "Disk usage", 300, 160, {
        command: "df -hP -x tmpfs -x devtmpfs | awk 'NR>1 {gsub(\"%\",\"\",$5); print $6\" \"$5}'",
        parse: "lines",
      });
      const code = node("code", "Find full disks", 560, 160, {
        code: [
          "const limit = Number($params.limit || 85);",
          "const rows = $input.targets.flatMap(t =>",
          "  t.lines.map(l => { const [mount, pct] = l.split(' '); return { server: t.target, mount, pct: Number(pct) }; })",
          ");",
          "const full = rows.filter(r => r.pct >= limit);",
          "$log(`${full.length} of ${rows.length} filesystems over ${limit}%`);",
          "return { full, count: full.length };",
        ].join("\n"),
      });
      const iff = node("if", "Any full?", 820, 160, { condition: "$input.count > 0" });
      const warn = node("log", "Warn", 1080, 80, {
        level: "warn",
        message: "Full: {{ $input.full.map(f => `${f.server}:${f.mount} ${f.pct}%`).join(', ') }}",
      });
      const ok = node("log", "All good", 1080, 260, { message: "All filesystems below the limit" });
      const note = node("note", "About", 40, -60, { text: "## Disk usage alert\nRuns `df` on the flow's targets and warns when a filesystem is above **limit**%.\nSchedule it from the Start node." }, { size: { w: 320, h: 140 } });
      return {
        ...base,
        description: "Warn when any filesystem is above a limit",
        params: [{ name: "limit", label: "Limit %", type: "number", default: "85" }],
        nodes: [note, t, df, code, iff, warn, ok],
        edges: [edge(t, df), edge(df, code), edge(code, iff), edge(iff, warn, "true"), edge(iff, ok, "false")],
        tests: [
          {
            id: "t1",
            name: "warns when a disk is full",
            params: { limit: "80" },
            mocks: {
              [df.id]: {
                ok: true,
                exitCode: 0,
                targets: [{ target: "nas", ok: true, lines: ["/ 42", "/data 93"] }],
              },
            },
            assertions: [
              { id: "a1", kind: "nodeStatus", nodeId: warn.id, expected: "success" },
              { id: "a2", kind: "expr", label: "one full disk", expr: "$node['Find full disks'].count === 1" },
            ],
          },
        ],
      };
    },
  },
  {
    key: "api-health",
    name: "API health check",
    description: "Call an endpoint, assert on the response, retry on failure",
    build: () => {
      const t = node("trigger", "Start", 40, 160);
      const http = node("http", "Call API", 300, 160, { url: "{{ $params.url }}" }, { retry: { times: 2, delayMs: 2000 }, onError: "branch" });
      const check = node("assert", "Healthy?", 560, 100, { condition: "$input.status === 200", message: "API returned {{ $input.status }}" });
      const ok = node("set", "Result", 820, 100, { mode: "replace", fields: [{ name: "healthy", value: "{{ true }}" }, { name: "status", value: "{{ $input.status }}" }] });
      const fail = node("log", "Unreachable", 560, 280, { level: "error", message: "API down: {{ $input.error }}" });
      return {
        ...base,
        description: "Ping an HTTP endpoint and report",
        params: [{ name: "url", label: "URL", type: "text", default: "https://httpbin.org/status/200", required: true }],
        nodes: [t, http, check, ok, fail],
        edges: [edge(t, http), edge(http, check), edge(check, ok), edge(http, fail, "error")],
        tests: [],
      };
    },
  },
  {
    key: "containers",
    name: "Restart stopped containers",
    description: "List exited Docker containers and restart each one in a loop",
    build: () => {
      const t = node("trigger", "Start", 40, 160);
      const list = node("shell", "Exited containers", 300, 160, {
        command: "docker ps -a --filter status=exited --format '{{json .}}'",
        parse: "json",
      });
      const loop = node("loop", "Each container", 560, 160, { items: "$input.data || []" });
      const restart = node("shell", "Restart", 820, 80, { command: "docker start {{ q($item.Names) }}" }, { onError: "continue" });
      const summary = node("code", "Summary", 820, 280, {
        code: "const ok = $input.filter(r => r.ok).length;\nreturn { restarted: ok, failed: $input.length - ok };",
      });
      return {
        ...base,
        description: "Bring exited containers back up",
        nodes: [t, list, loop, restart, summary],
        edges: [edge(t, list), edge(list, loop), edge(loop, restart, "item"), edge(loop, summary, "done")],
        tests: [],
      };
    },
  },
  {
    key: "script-pipeline",
    name: "Polyglot pipeline",
    description: "Python generates data, JavaScript transforms it, Bash consumes it",
    build: () => {
      const t = node("trigger", "Start", 40, 160);
      const py = node("shell", "Python", 300, 160, {
        interpreter: "python3",
        command: "import json, platform\nprint(json.dumps({'host': platform.node(), 'nums': [3, 1, 2]}))",
        parse: "json",
      });
      const js = node("code", "Transform", 560, 160, {
        code: "const { host, nums } = $input.data;\nreturn { host, sorted: [...nums].sort(), sum: nums.reduce((a, b) => a + b, 0) };",
      });
      const sh = node("shell", "Report", 820, 160, { command: "echo \"{{ $input.host }} sum={{ $input.sum }} sorted={{ $input.sorted.join(',') }}\"" });
      return {
        ...base,
        description: "Chain scripts in different languages",
        nodes: [t, py, js, sh],
        edges: [edge(t, py), edge(py, js), edge(js, sh)],
        tests: [],
      };
    },
  },
];
