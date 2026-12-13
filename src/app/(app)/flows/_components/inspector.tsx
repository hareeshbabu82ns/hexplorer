"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  BookOpen,
  Braces,
  Copy,
  FlaskConical,
  Link2,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Trash2,
  Variable,
  X,
} from "lucide-react";

import type { CmdGroup, CmdTarget } from "@/lib/actions/commands";
import type { ScriptParam } from "@/lib/commands/template";
import {
  INTERPRETERS,
  NODE_SPECS,
  type FlowNode,
  type FlowStep,
  type FlowVar,
  type OnError,
} from "@/lib/flows/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { TargetPicker } from "../../commands/_components/target-picker";
import { CodeEditor, type CodeEditorHandle } from "./code-editor";
import { JsonView } from "./json-view";
import { fmtDuration, hueStyle, NODE_ICONS, StepStatusBadge } from "./shared";

export interface InspectorCtx {
  params: ScriptParam[];
  vars: FlowVar[];
  /** names of nodes that run before this one */
  upstream: string[];
  targets: CmdTarget[];
  groups: CmdGroup[];
  pickers: { flows: { id: string; name: string; params: ScriptParam[] }[]; scripts: { id: string; name: string; params: ScriptParam[] }[] };
  flowId: string;
  webhookToken: string | null;
  onWebhook: (enable: boolean) => void;
  /** steps of the current/last run for this node */
  steps: FlowStep[];
  insideLoop: boolean;
  onTest: () => void;
  testing: boolean;
  openSettings: () => void;
}

export function Inspector({
  node,
  onChange,
  onClose,
  ctx,
}: {
  node: FlowNode;
  onChange: (patch: Partial<FlowNode>) => void;
  onClose: () => void;
  ctx: InspectorCtx;
}) {
  const spec = NODE_SPECS[node.type];
  const Icon = NODE_ICONS[node.type];
  const setConfig = (patch: Record<string, any>) => onChange({ config: { ...node.config, ...patch } });
  const lastStep = ctx.steps.at(-1);
  const [tab, setTab] = useState(node.type === "note" ? "params" : "params");

  return (
    <div className="flex h-full min-h-0 flex-col" style={hueStyle(spec.hue)}>
      <div className="flex items-start gap-2.5 border-b p-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-lg"
          style={{ background: "var(--node-accent-soft)", color: "var(--node-accent)" }}
        >
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <Input
            value={node.name}
            onChange={(e) => onChange({ name: e.target.value })}
            className="h-7 border-transparent px-1.5 text-sm font-semibold shadow-none hover:border-input focus:border-input"
          />
          <div className="text-muted-foreground px-1.5 text-[11px]">{spec.description}</div>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onClose} title="Close">
          <X className="size-4" />
        </Button>
      </div>

      {node.type === "note" ? (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <Label className="text-xs">Markdown</Label>
          <CodeEditor
            className="mt-1.5"
            value={node.config.text ?? ""}
            onChange={(v) => setConfig({ text: v })}
            language="markdown"
            minRows={14}
          />
        </div>
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
          <TabsList className="mx-3 mt-2 grid grid-cols-3">
            <TabsTrigger value="params">Parameters</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
            <TabsTrigger value="data" className="gap-1">
              Data
              {lastStep && <span className={cn("size-1.5 rounded-full", lastStep.status === "failed" ? "bg-destructive" : "bg-success")} />}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="params" className="min-h-0 flex-1 overflow-auto p-3">
            <div className="space-y-4">
              <ConfigForm node={node} setConfig={setConfig} ctx={ctx} />
            </div>
          </TabsContent>
          <TabsContent value="settings" className="min-h-0 flex-1 overflow-auto p-3">
            <NodeSettings node={node} onChange={onChange} />
          </TabsContent>
          <TabsContent value="data" className="min-h-0 flex-1 overflow-auto p-3">
            <NodeData node={node} onChange={onChange} ctx={ctx} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

/* --------------------------------- fields ---------------------------------- */

function Field({ label, hint, children, action }: { label: string; hint?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs">{label}</Label>
        {action}
      </div>
      {children}
      {hint && <p className="text-muted-foreground text-[11px] leading-snug">{hint}</p>}
    </div>
  );
}

/** list of expressions that can be inserted at the cursor */
function RefPicker({ ctx, onPick }: { ctx: InspectorCtx; onPick: (expr: string) => void }) {
  const groups: { title: string; items: { label: string; expr: string }[] }[] = [
    {
      title: "Input",
      items: [
        { label: "$input", expr: "$input" },
        { label: "$input.stdout", expr: "$input.stdout" },
        { label: "$input.lines", expr: "$input.lines" },
        { label: "$input.data", expr: "$input.data" },
        { label: "$trigger.body", expr: "$trigger.body" },
      ],
    },
  ];
  if (ctx.insideLoop) groups.push({ title: "Loop", items: [{ label: "$item", expr: "$item" }, { label: "$index", expr: "$index" }] });
  if (ctx.upstream.length)
    groups.push({ title: "Earlier nodes", items: ctx.upstream.map((n) => ({ label: n, expr: `$node[${JSON.stringify(n)}]` })) });
  if (ctx.params.length) groups.push({ title: "Parameters", items: ctx.params.map((p) => ({ label: p.name, expr: `$params.${p.name}` })) });
  if (ctx.vars.length) groups.push({ title: "Variables", items: ctx.vars.map((v) => ({ label: v.name, expr: `$vars.${v.name}` })) });
  groups.push({
    title: "Helpers",
    items: [
      { label: "q(x) — shell quote", expr: "q($input)" },
      { label: "json(x)", expr: "json($input)" },
      { label: "new Date().toISOString()", expr: "new Date().toISOString()" },
    ],
  });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground h-6 gap-1 px-1.5 text-[11px]">
          <Variable className="size-3.5" /> Insert
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-80 w-64 overflow-auto p-1">
        {groups.map((g) => (
          <div key={g.title} className="py-1">
            <div className="text-muted-foreground px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider">{g.title}</div>
            {g.items.map((it) => (
              <button
                key={it.label}
                type="button"
                className="hover:bg-accent block w-full truncate rounded px-2 py-1 text-left font-mono text-[12px]"
                onClick={() => onPick(it.expr)}
              >
                {it.label}
              </button>
            ))}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** text input that understands {{ expressions }} (insert helper keeps the cursor) */
function ExprInput({
  value,
  onChange,
  ctx,
  placeholder,
  raw,
  label,
  hint,
}: {
  value: string;
  onChange: (v: string) => void;
  ctx: InspectorCtx;
  placeholder?: string;
  /** plain JavaScript (no braces) — e.g. conditions */
  raw?: boolean;
  label: string;
  hint?: React.ReactNode;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const insert = (expr: string) => {
    const el = ref.current;
    const text = raw ? expr : `{{ ${expr} }}`;
    const v = value ?? "";
    const s = el?.selectionStart ?? v.length;
    const e = el?.selectionEnd ?? v.length;
    onChange(v.slice(0, s) + text + v.slice(e));
    requestAnimationFrame(() => {
      el?.focus();
      if (el) el.selectionStart = el.selectionEnd = s + text.length;
    });
  };
  const hasExpr = !raw && /\{\{/.test(value ?? "");
  return (
    <Field label={label} hint={hint} action={<RefPicker ctx={ctx} onPick={insert} />}>
      <div className="relative">
        <Input
          ref={ref}
          value={value ?? ""}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={cn("h-8 font-mono text-[12.5px]", (raw || hasExpr) && "pl-7")}
          spellCheck={false}
        />
        {(raw || hasExpr) && (
          <Braces className="text-primary pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2" />
        )}
      </div>
    </Field>
  );
}

function CodeField({
  label,
  value,
  onChange,
  language,
  ctx,
  hint,
  minRows = 10,
  raw,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  language: string;
  ctx: InspectorCtx;
  hint?: React.ReactNode;
  minRows?: number;
  raw?: boolean;
}) {
  const ed = useRef<CodeEditorHandle>(null);
  return (
    <Field
      label={label}
      hint={hint}
      action={<RefPicker ctx={ctx} onPick={(e) => ed.current?.insert(raw ? e : `{{ ${e} }}`)} />}
    >
      <CodeEditor ref={ed} value={value ?? ""} onChange={onChange} language={language} minRows={minRows} title={label} />
    </Field>
  );
}

function SimpleSelect({
  value,
  onChange,
  options,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={cn("h-8", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border px-3 py-2">
      <div>
        <div className="text-[13px] font-medium">{label}</div>
        {hint && <div className="text-muted-foreground text-[11px]">{hint}</div>}
      </div>
      <Switch checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </label>
  );
}

function KeyValueList({
  rows,
  onChange,
  keyPlaceholder = "name",
  valuePlaceholder = "value or {{ expression }}",
}: {
  rows: { key: string; value: string }[];
  onChange: (r: { key: string; value: string }[]) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
}) {
  return (
    <div className="space-y-1.5">
      {rows.map((r, i) => (
        <div key={i} className="flex gap-1.5">
          <Input
            className="h-8 w-[38%] font-mono text-[12px]"
            placeholder={keyPlaceholder}
            value={r.key}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))}
          />
          <Input
            className="h-8 flex-1 font-mono text-[12px]"
            placeholder={valuePlaceholder}
            value={r.value}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
          />
          <Button variant="ghost" size="icon-sm" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ))}
      <Button variant="outline" size="xs" onClick={() => onChange([...rows, { key: "", value: "" }])}>
        <Plus /> Add
      </Button>
    </div>
  );
}

/* ------------------------------ per node type ------------------------------ */

function ConfigForm({ node, setConfig, ctx }: { node: FlowNode; setConfig: (p: Record<string, any>) => void; ctx: InspectorCtx }) {
  const c = node.config ?? {};
  switch (node.type) {
    case "trigger":
      return <TriggerForm c={c} setConfig={setConfig} ctx={ctx} />;

    case "shell":
      return (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Language">
              <SimpleSelect value={c.interpreter ?? "bash"} onChange={(v) => setConfig({ interpreter: v })} options={INTERPRETERS.map((i) => ({ ...i }))} />
            </Field>
            <Field label="Parse output">
              <SimpleSelect
                value={c.parse ?? "none"}
                onChange={(v) => setConfig({ parse: v })}
                options={[
                  { value: "none", label: "Text only" },
                  { value: "lines", label: "Lines → array" },
                  { value: "json", label: "JSON" },
                  { value: "table", label: "Table → objects" },
                  { value: "kv", label: "key=value → object" },
                ]}
              />
            </Field>
          </div>
          <Field label="Run on" hint={c.targets?.length ? undefined : "Using the flow's default targets (Flow settings), or this server when none are set."}>
            <TargetPicker targets={ctx.targets} groups={ctx.groups} value={c.targets ?? []} onChange={(t) => setConfig({ targets: t })} />
          </Field>
          <CodeField
            label="Script"
            value={c.command}
            onChange={(v) => setConfig({ command: v })}
            language={c.interpreter ?? "bash"}
            ctx={ctx}
            minRows={10}
            hint={
              <>
                <code>{"{{ expr }}"}</code> is replaced before running — use <code>{"{{ q(x) }}"}</code> to shell-quote and{" "}
                <code>{"\\{{"}</code> for a literal. Output: <code>stdout, stderr, exitCode, lines, data, targets[]</code>.
              </>
            }
          />
          <ToggleRow label="Run with sudo" checked={!!c.sudo} onChange={(v) => setConfig({ sudo: v })} />
          <ToggleRow
            label="Fail on non-zero exit"
            hint="Off: the node succeeds and downstream nodes can check $input.exitCode"
            checked={c.failOnExit !== false}
            onChange={(v) => setConfig({ failOnExit: v })}
          />
        </>
      );

    case "code":
      return (
        <>
          <CodeField
            label="JavaScript"
            value={c.code}
            onChange={(v) => setConfig({ code: v })}
            language="javascript"
            ctx={ctx}
            minRows={16}
            raw
          />
          <CodeHelp />
        </>
      );

    case "http":
      return (
        <>
          <div className="flex gap-2">
            <div className="w-28">
              <Field label="Method">
                <SimpleSelect
                  value={c.method ?? "GET"}
                  onChange={(v) => setConfig({ method: v })}
                  options={["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((m) => ({ value: m, label: m }))}
                />
              </Field>
            </div>
            <div className="flex-1">
              <ExprInput label="URL" value={c.url} onChange={(v) => setConfig({ url: v })} ctx={ctx} placeholder="https://…" />
            </div>
          </div>
          <Field label="Headers">
            <KeyValueList rows={c.headers ?? []} onChange={(r) => setConfig({ headers: r })} keyPlaceholder="Header" />
          </Field>
          {!["GET", "HEAD"].includes(c.method ?? "GET") && (
            <CodeField
              label="Body"
              value={c.body}
              onChange={(v) => setConfig({ body: v })}
              language="json"
              ctx={ctx}
              minRows={6}
              hint="Text, JSON, or one {{ expression }} that returns an object (sent as JSON)."
            />
          )}
          <Field label="Response">
            <SimpleSelect
              value={c.responseType ?? "auto"}
              onChange={(v) => setConfig({ responseType: v })}
              options={[
                { value: "auto", label: "Auto (JSON when the server says so)" },
                { value: "json", label: "JSON" },
                { value: "text", label: "Text" },
              ]}
            />
          </Field>
          <ToggleRow label="Fail on 4xx / 5xx" checked={c.failOnStatus !== false} onChange={(v) => setConfig({ failOnStatus: v })} />
        </>
      );

    case "if":
      return (
        <ExprInput
          label="Condition (JavaScript)"
          raw
          value={c.condition}
          onChange={(v) => setConfig({ condition: v })}
          ctx={ctx}
          placeholder="$input.exitCode === 0"
          hint="Truthy → “true” branch, otherwise “false”. The input passes through unchanged."
        />
      );

    case "switch":
      return (
        <>
          <ExprInput label="Value (JavaScript)" raw value={c.value} onChange={(v) => setConfig({ value: v })} ctx={ctx} placeholder="$input.status" />
          <Field label="Cases" hint="Compared as text. Each case gets its own output; anything else goes to “default”.">
            <div className="space-y-1.5">
              {(c.cases ?? []).map((k: string, i: number) => (
                <div key={i} className="flex gap-1.5">
                  <Badge variant="outline" className="h-8 w-14 justify-center font-mono">
                    {i}
                  </Badge>
                  <Input
                    className="h-8 font-mono text-[12px]"
                    value={k}
                    onChange={(e) => setConfig({ cases: c.cases.map((x: string, j: number) => (j === i ? e.target.value : x)) })}
                  />
                  <Button variant="ghost" size="icon-sm" onClick={() => setConfig({ cases: c.cases.filter((_: string, j: number) => j !== i) })}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="xs" onClick={() => setConfig({ cases: [...(c.cases ?? []), ""] })}>
                <Plus /> Add case
              </Button>
            </div>
          </Field>
        </>
      );

    case "loop":
      return (
        <>
          <ExprInput
            label="Items (JavaScript)"
            raw
            value={c.items}
            onChange={(v) => setConfig({ items: v })}
            ctx={ctx}
            placeholder="$input.lines"
            hint="An array (text is split into lines, objects into {key, value}). Empty = $input."
          />
          <Field label="Parallel iterations">
            <Input type="number" min={1} max={32} className="h-8 w-24" value={c.concurrency ?? 1} onChange={(e) => setConfig({ concurrency: Number(e.target.value) })} />
          </Field>
          <div className="bg-muted/50 text-muted-foreground rounded-lg p-3 text-[12px] leading-relaxed">
            Wire the nodes to repeat to the <b>each item</b> output; inside them use <code>$item</code> and <code>$index</code>.
            The <b>done</b> output receives an array with the result of every iteration.
          </div>
        </>
      );

    case "merge":
      return (
        <Field label="Combine as" hint="Merge waits until every incoming branch has finished or was skipped.">
          <SimpleSelect
            value={c.mode ?? "object"}
            onChange={(v) => setConfig({ mode: v })}
            options={[
              { value: "object", label: "Object keyed by node name" },
              { value: "array", label: "Array of outputs" },
              { value: "deep", label: "One object (fields merged)" },
              { value: "first", label: "First available output" },
            ]}
          />
        </Field>
      );

    case "set":
      return (
        <>
          <Field label="Mode">
            <SimpleSelect
              value={c.mode ?? "merge"}
              onChange={(v) => setConfig({ mode: v })}
              options={[
                { value: "merge", label: "Add fields to the input" },
                { value: "replace", label: "Output only these fields" },
                { value: "vars", label: "Only set variables (pass input through)" },
              ]}
            />
          </Field>
          <Field label="Fields" hint="Dotted names create nested objects (a.b.c). Toggle {x} to store in $vars instead.">
            <div className="space-y-1.5">
              {(c.fields ?? []).map((f: any, i: number) => (
                <div key={i} className="flex items-center gap-1.5">
                  <Input
                    className="h-8 w-[34%] font-mono text-[12px]"
                    placeholder="name"
                    value={f.name}
                    onChange={(e) => setConfig({ fields: c.fields.map((x: any, j: number) => (j === i ? { ...x, name: e.target.value } : x)) })}
                  />
                  <Input
                    className="h-8 flex-1 font-mono text-[12px]"
                    placeholder="value or {{ expr }}"
                    value={f.value}
                    onChange={(e) => setConfig({ fields: c.fields.map((x: any, j: number) => (j === i ? { ...x, value: e.target.value } : x)) })}
                  />
                  <Button
                    variant={f.asVar ? "soft" : "ghost"}
                    size="icon-sm"
                    title="Store as flow variable ($vars)"
                    onClick={() => setConfig({ fields: c.fields.map((x: any, j: number) => (j === i ? { ...x, asVar: !x.asVar } : x)) })}
                  >
                    <Variable className="size-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon-sm" onClick={() => setConfig({ fields: c.fields.filter((_: any, j: number) => j !== i) })}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="xs" onClick={() => setConfig({ fields: [...(c.fields ?? []), { name: "", value: "" }] })}>
                <Plus /> Add field
              </Button>
            </div>
          </Field>
        </>
      );

    case "wait":
      return <ExprInput label="Seconds" value={String(c.seconds ?? "")} onChange={(v) => setConfig({ seconds: v })} ctx={ctx} placeholder="5" />;

    case "log":
      return (
        <>
          <Field label="Level">
            <SimpleSelect
              value={c.level ?? "info"}
              onChange={(v) => setConfig({ level: v })}
              options={[
                { value: "info", label: "Info" },
                { value: "warn", label: "Warning" },
                { value: "error", label: "Error" },
              ]}
            />
          </Field>
          <CodeField label="Message" value={c.message} onChange={(v) => setConfig({ message: v })} language="text" ctx={ctx} minRows={4} />
        </>
      );

    case "assert":
      return (
        <>
          <ExprInput label="Must be true (JavaScript)" raw value={c.condition} onChange={(v) => setConfig({ condition: v })} ctx={ctx} placeholder="$input.ok" />
          <ExprInput label="Failure message" value={c.message} onChange={(v) => setConfig({ message: v })} ctx={ctx} />
        </>
      );

    case "script": {
      const s = ctx.pickers.scripts.find((x) => x.id === c.scriptId);
      return (
        <>
          <Field label="Saved script" hint={ctx.pickers.scripts.length ? undefined : "No saved scripts yet — create one on the Commands page."}>
            <Select value={c.scriptId || ""} onValueChange={(v) => setConfig({ scriptId: v, scriptName: ctx.pickers.scripts.find((x) => x.id === v)?.name })}>
              <SelectTrigger className="h-8">
                <SelectValue placeholder="Choose a script…" />
              </SelectTrigger>
              <SelectContent>
                {ctx.pickers.scripts.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Run on" hint="Empty: the script's default targets, then the flow's.">
            <TargetPicker targets={ctx.targets} groups={ctx.groups} value={c.targets ?? []} onChange={(t) => setConfig({ targets: t })} />
          </Field>
          <ParamValues params={s?.params ?? []} values={c.params ?? {}} onChange={(p) => setConfig({ params: p })} ctx={ctx} />
        </>
      );
    }

    case "subflow": {
      const f = ctx.pickers.flows.find((x) => x.id === c.flowId);
      return (
        <>
          <Field label="Flow">
            <Select value={c.flowId || ""} onValueChange={(v) => setConfig({ flowId: v, flowName: ctx.pickers.flows.find((x) => x.id === v)?.name })}>
              <SelectTrigger className="h-8">
                <SelectValue placeholder="Choose a flow…" />
              </SelectTrigger>
              <SelectContent>
                {ctx.pickers.flows
                  .filter((x) => x.id !== ctx.flowId)
                  .map((x) => (
                    <SelectItem key={x.id} value={x.id}>
                      {x.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </Field>
          <ParamValues params={f?.params ?? []} values={c.params ?? {}} onChange={(p) => setConfig({ params: p })} ctx={ctx} />
          <p className="text-muted-foreground text-[11px]">The output is the called flow&apos;s final output. It fails when the called flow fails.</p>
        </>
      );
    }
    default:
      return null;
  }
}

function ParamValues({
  params,
  values,
  onChange,
  ctx,
}: {
  params: ScriptParam[];
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  ctx: InspectorCtx;
}) {
  if (!params.length) return null;
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="text-muted-foreground text-[11px] font-medium uppercase tracking-wider">Parameters</div>
      {params.map((p) => (
        <ExprInput
          key={p.name}
          label={`${p.label || p.name}${p.required ? " *" : ""}`}
          value={values[p.name] ?? ""}
          onChange={(v) => onChange({ ...values, [p.name]: v })}
          ctx={ctx}
          placeholder={p.default ?? p.description}
        />
      ))}
    </div>
  );
}

function TriggerForm({ c, setConfig, ctx }: { c: Record<string, any>; setConfig: (p: Record<string, any>) => void; ctx: InspectorCtx }) {
  const s = c.schedule ?? { type: "off" };
  const setS = (p: Record<string, any>) => setConfig({ schedule: { ...s, ...p } });
  const hookUrl =
    typeof window !== "undefined" && ctx.webhookToken ? `${window.location.origin}/api/flows/hook/${ctx.flowId}?token=${ctx.webhookToken}` : null;
  return (
    <>
      <div className="bg-muted/50 rounded-lg p-3 text-[12px] leading-relaxed">
        A flow can always be started by hand (Run). Its output is <code>{"{ type, at, params, body, query }"}</code>.
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">Parameters:</span>
          {ctx.params.length ? ctx.params.map((p) => <Badge key={p.name} variant="secondary" className="font-mono">{p.name}</Badge>) : <span className="text-muted-foreground italic">none</span>}
          <Button variant="link" size="xs" className="h-auto px-1" onClick={ctx.openSettings}>
            edit
          </Button>
        </div>
      </div>

      <Field label="Schedule" hint="Runs only while the flow is enabled. Times are server local time.">
        <SimpleSelect
          value={s.type ?? "off"}
          onChange={(v) => setS({ type: v })}
          options={[
            { value: "off", label: "Off" },
            { value: "interval", label: "Every N minutes" },
            { value: "hourly", label: "Hourly" },
            { value: "daily", label: "Daily" },
            { value: "weekly", label: "Weekly" },
          ]}
        />
      </Field>
      {s.type === "interval" && (
        <Field label="Every (minutes)">
          <Input type="number" min={1} className="h-8 w-28" value={s.every ?? 15} onChange={(e) => setS({ every: Number(e.target.value) })} />
        </Field>
      )}
      {["hourly", "daily", "weekly"].includes(s.type) && (
        <div className="flex flex-wrap gap-3">
          {s.type === "weekly" && (
            <Field label="Day">
              <SimpleSelect
                className="w-32"
                value={String(s.weekday ?? 1)}
                onChange={(v) => setS({ weekday: Number(v) })}
                options={["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((d, i) => ({ value: String(i), label: d }))}
              />
            </Field>
          )}
          {s.type !== "hourly" && (
            <Field label="Hour">
              <Input type="number" min={0} max={23} className="h-8 w-20" value={s.hour ?? 0} onChange={(e) => setS({ hour: Number(e.target.value) })} />
            </Field>
          )}
          <Field label="Minute">
            <Input type="number" min={0} max={59} className="h-8 w-20" value={s.minute ?? 0} onChange={(e) => setS({ minute: Number(e.target.value) })} />
          </Field>
        </div>
      )}

      <ToggleRow
        label="Webhook"
        hint="Start this flow with an HTTP request (body → $trigger.body)"
        checked={!!c.webhook}
        onChange={(v) => {
          setConfig({ webhook: v });
          if (v && !ctx.webhookToken) ctx.onWebhook(true);
        }}
      />
      {c.webhook && (
        <div className="space-y-2 rounded-lg border p-3">
          {hookUrl ? (
            <>
              <div className="flex items-center gap-1.5">
                <Input readOnly value={hookUrl} className="h-8 font-mono text-[11px]" onFocus={(e) => e.target.select()} />
                <Button
                  variant="outline"
                  size="icon-sm"
                  title="Copy URL"
                  onClick={() => navigator.clipboard?.writeText(hookUrl).then(() => toast.success("Webhook URL copied"))}
                >
                  <Copy className="size-3.5" />
                </Button>
                <Button variant="outline" size="icon-sm" title="New token (old URL stops working)" onClick={() => ctx.onWebhook(true)}>
                  <RefreshCw className="size-3.5" />
                </Button>
              </div>
              <pre className="bg-muted/60 overflow-auto rounded p-2 font-mono text-[10.5px] leading-4">
                {`curl -X POST '${hookUrl}&wait=1' \\\n  -H 'content-type: application/json' -d '{"hello":"world"}'`}
              </pre>
              <p className="text-muted-foreground text-[11px]">
                <code>&amp;wait=1</code> returns the flow output; <code>&amp;p.name=value</code> sets a parameter. Save the flow to apply the toggle.
              </p>
            </>
          ) : (
            <Button size="xs" variant="outline" onClick={() => ctx.onWebhook(true)}>
              <Link2 /> Create webhook URL
            </Button>
          )}
        </div>
      )}
    </>
  );
}

function CodeHelp() {
  const rows: [string, string][] = [
    ["$input / $inputs", "output of the wired node / all inputs by name"],
    ["$node['Name']", "output of any earlier node"],
    ["$params, $vars", "flow parameters / variables"],
    ["$item, $index", "current loop item (inside a loop)"],
    ["await $run(cmd, {targets, interpreter, sudo})", "run a shell command → {stdout, lines, exitCode, targets}"],
    ["await $http(url, {method, headers, body})", "HTTP request → {status, body}"],
    ["await $flow('Name', params)", "run another flow, get its output"],
    ["$setVar(k, v)", "set a flow variable for later nodes"],
    ["$log(...) / console.log", "write to the run log"],
    ["await sleep(ms), fetch, Buffer, URL", "standard helpers"],
  ];
  return (
    <details className="group rounded-lg border">
      <summary className="text-muted-foreground flex cursor-pointer items-center gap-1.5 px-3 py-2 text-[12px] font-medium">
        <BookOpen className="size-3.5" /> Available in code
      </summary>
      <div className="space-y-1 border-t px-3 py-2">
        {rows.map(([k, v]) => (
          <div key={k} className="text-[11.5px] leading-snug">
            <code className="text-primary">{k}</code>
            <span className="text-muted-foreground"> — {v}</span>
          </div>
        ))}
        <p className="text-muted-foreground pt-1 text-[11px]">
          <code>return</code> sets the node output (nothing returned = input passes through). Runs on the hexplorer server.
        </p>
      </div>
    </details>
  );
}

/* --------------------------------- settings -------------------------------- */

function NodeSettings({ node, onChange }: { node: FlowNode; onChange: (p: Partial<FlowNode>) => void }) {
  const isTrigger = node.type === "trigger";
  return (
    <div className="space-y-4">
      {!isTrigger && (
        <ToggleRow
          label="Disabled"
          hint="Skipped when the flow runs; its input passes straight through"
          checked={!!node.disabled}
          onChange={(v) => onChange({ disabled: v })}
        />
      )}
      {!isTrigger && (
        <Field label="On error">
          <SimpleSelect
            value={node.onError ?? "stop"}
            onChange={(v) => onChange({ onError: v as OnError })}
            options={[
              { value: "stop", label: "Stop the flow" },
              { value: "continue", label: "Continue (output contains error)" },
              { value: "branch", label: "Use the “error” output" },
            ]}
          />
        </Field>
      )}
      {!isTrigger && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Retries">
            <Input
              type="number"
              min={0}
              max={10}
              className="h-8"
              value={node.retry?.times ?? 0}
              onChange={(e) => onChange({ retry: { times: Number(e.target.value), delayMs: node.retry?.delayMs ?? 1000 } })}
            />
          </Field>
          <Field label="Retry delay (ms)">
            <Input
              type="number"
              min={0}
              className="h-8"
              value={node.retry?.delayMs ?? 1000}
              onChange={(e) => onChange({ retry: { times: node.retry?.times ?? 0, delayMs: Number(e.target.value) } })}
            />
          </Field>
        </div>
      )}
      {!isTrigger && (
        <Field label="Timeout (seconds)" hint="0 = none (shell nodes use the flow timeout)">
          <Input type="number" min={0} className="h-8 w-28" value={node.timeoutSec ?? 0} onChange={(e) => onChange({ timeoutSec: Number(e.target.value) || undefined })} />
        </Field>
      )}
      <Field label="Notes">
        <Textarea rows={4} value={node.notes ?? ""} onChange={(e) => onChange({ notes: e.target.value })} placeholder="Why this node exists, what to watch for…" />
      </Field>
      <div className="text-muted-foreground font-mono text-[10.5px]">id: {node.id}</div>
    </div>
  );
}

/* ----------------------------------- data ---------------------------------- */

function NodeData({ node, onChange, ctx }: { node: FlowNode; onChange: (p: Partial<FlowNode>) => void; ctx: InspectorCtx }) {
  const [idx, setIdx] = useState<number | null>(null);
  const steps = ctx.steps;
  const step = steps[idx ?? steps.length - 1];
  const [editPin, setEditPin] = useState<string | null>(null);
  const root = `$node[${JSON.stringify(node.name)}]`;
  const isTrigger = node.type === "trigger";

  return (
    <div className="space-y-4">
      {!isTrigger && (
        <Button size="sm" className="w-full" onClick={ctx.onTest} disabled={ctx.testing}>
          <FlaskConical /> {ctx.testing ? "Testing…" : "Test this node"}
        </Button>
      )}

      {steps.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {steps.map((s, i) => (
            <button
              key={i}
              type="button"
              onClick={() => setIdx(i)}
              className={cn(
                "rounded border px-1.5 py-0.5 font-mono text-[10.5px]",
                (idx ?? steps.length - 1) === i ? "border-primary bg-primary/10" : "hover:bg-accent",
                s.status === "failed" && "text-destructive",
              )}
            >
              {s.iteration !== undefined ? `#${s.iteration}` : i + 1}
            </button>
          ))}
        </div>
      )}

      {step ? (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <StepStatusBadge status={step.status} />
            {step.durationMs != null && <span className="text-muted-foreground">{fmtDuration(step.durationMs)}</span>}
            {step.branch && <Badge variant="outline">→ {step.branch}</Badge>}
            {(step.attempts ?? 1) > 1 && <Badge variant="warning">{step.attempts} attempts</Badge>}
          </div>
          {step.error && (
            <pre className="border-destructive/30 bg-destructive/5 text-destructive whitespace-pre-wrap rounded-lg border p-2 text-[11.5px]">{step.error}</pre>
          )}
          {step.logs.length > 0 && (
            <div className="rounded-lg border">
              <div className="text-muted-foreground border-b px-2.5 py-1.5 text-[11px] font-medium uppercase tracking-wider">Logs</div>
              <div className="max-h-40 overflow-auto p-2 font-mono text-[11px] leading-5">
                {step.logs.map((l, i) => (
                  <div key={i} className={cn(l.level === "error" ? "text-destructive" : l.level === "warn" ? "text-warning" : "")}>
                    {l.text}
                  </div>
                ))}
              </div>
            </div>
          )}
          <DataBlock title="Input" value={step.input} root="$input" />
          <DataBlock
            title="Output"
            value={step.output}
            root={root}
            action={
              step.output !== undefined && !isTrigger ? (
                <Button variant="ghost" size="xs" className="h-6 px-1.5 text-[11px]" onClick={() => onChange({ pinned: step.output })}>
                  <Pin className="size-3" /> Pin
                </Button>
              ) : null
            }
          />
        </>
      ) : (
        <div className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-xs">
          No data yet — run the flow or test this node.
        </div>
      )}

      {!isTrigger && (
        <div className="space-y-2 rounded-lg border p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[13px] font-medium">
              <Pin className="size-3.5" /> Pinned output
            </div>
            <div className="flex gap-1">
              {node.pinned !== undefined && (
                <Button variant="ghost" size="xs" onClick={() => onChange({ pinned: undefined })}>
                  <PinOff /> Unpin
                </Button>
              )}
              <Button variant="ghost" size="xs" onClick={() => setEditPin(JSON.stringify(node.pinned ?? step?.output ?? {}, null, 2))}>
                Edit
              </Button>
            </div>
          </div>
          <p className="text-muted-foreground text-[11px]">
            With “use pinned data” on, runs use this instead of executing the node — handy while building downstream nodes.
          </p>
          {editPin !== null ? (
            <div className="space-y-2">
              <CodeEditor value={editPin} onChange={setEditPin} language="json" minRows={8} />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="xs" onClick={() => setEditPin(null)}>
                  Cancel
                </Button>
                <Button
                  size="xs"
                  onClick={() => {
                    try {
                      onChange({ pinned: JSON.parse(editPin) });
                      setEditPin(null);
                    } catch {
                      toast.error("Not valid JSON");
                    }
                  }}
                >
                  Pin
                </Button>
              </div>
            </div>
          ) : node.pinned !== undefined ? (
            <JsonView value={node.pinned} className="max-h-48" root={root} />
          ) : null}
        </div>
      )}
    </div>
  );
}

function DataBlock({ title, value, root, action }: { title: string; value: unknown; root: string; action?: React.ReactNode }) {
  return (
    <div className="rounded-lg border">
      <div className="flex items-center justify-between border-b px-2.5 py-1">
        <span className="text-muted-foreground text-[11px] font-medium uppercase tracking-wider">{title}</span>
        <div className="flex items-center gap-1">
          {action}
          {value !== undefined && (
            <Button
              variant="ghost"
              size="xs"
              className="h-6 px-1.5 text-[11px]"
              onClick={() => navigator.clipboard?.writeText(JSON.stringify(value, null, 2)).then(() => toast.success("Copied"))}
            >
              <Copy className="size-3" />
            </Button>
          )}
        </div>
      </div>
      <JsonView value={value} root={root} className="max-h-72 p-1.5" />
      {value !== undefined && <p className="text-muted-foreground border-t px-2.5 py-1 text-[10.5px]">Click a key to copy its expression.</p>}
    </div>
  );
}
