"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bot, FlaskConical, Loader2, Pencil, Plus, Search, ScanText, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ModelSelect } from "@/components/ai/model-select";
import {
  discoverAiModels,
  getAiOverview,
  removeAiProvider,
  saveAiDefaults,
  saveAiProvider,
  saveDocling,
  testAiModel,
  testDocling,
} from "@/lib/actions/ai";
import {
  ActionResult,
  AiDefaults,
  AiModelView,
  AiProviderView,
  DoclingSettings,
  MODEL_ROLES,
  ModelRole,
  ProviderKind,
} from "@/lib/organizer/types";

const unwrap = async <T,>(p: Promise<ActionResult<T>>) => {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

const KINDS: { value: ProviderKind; label: string; url: string }[] = [
  { value: "ollama", label: "Ollama (local)", url: "http://localhost:11434/v1" },
  { value: "openai", label: "OpenAI", url: "https://api.openai.com/v1" },
  { value: "other", label: "Other OpenAI compatible", url: "http://localhost:8000/v1" },
];


export default function AiSettingsPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["ai-overview"], queryFn: () => unwrap(getAiOverview()) });
  const [editing, setEditing] = useState<AiProviderView | "new" | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["ai-overview"] });

  const del = useMutation({
    mutationFn: (id: string) => unwrap(removeAiProvider(id)),
    onSuccess: () => (toast.success("Provider removed"), refresh()),
    onError: (e: any) => toast.error(e.message),
  });

  if (isLoading) return <div className="text-muted-foreground text-sm">Loading…</div>;
  if (error || !data) return <div className="text-destructive text-sm">{(error as Error)?.message}</div>;

  return (
    <div className="space-y-8">
      <div>
        <h3 className="text-lg font-medium">AI</h3>
        <p className="text-muted-foreground text-sm">
          OpenAI compatible model providers (Ollama, OpenAI, OpenRouter, LM Studio, vLLM, LocalAI, speaches…) used by
          the <a href="/organize" className="text-foreground underline-offset-4 hover:underline">Organize</a> page
          for tagging, vision and transcription, plus an optional Docling server for OCR.
        </p>
        {!data.ffmpeg && (
          <p className="text-warning mt-2 text-xs">
            ffmpeg / ffprobe are not installed on the server — video frames, audio transcription, media tags and
            HEIC/RAW decoding are unavailable.
          </p>
        )}
      </div>
      <Separator />

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-medium">Providers</h4>
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus className="size-4" /> Add provider
          </Button>
        </div>
        {!data.providers.length && (
          <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-sm">
            No providers yet. Add Ollama at <code>http://localhost:11434/v1</code> for fully local models.
          </p>
        )}
        <div className="grid gap-3">
          {data.providers.map((p) => (
            <div key={p.id} className="bg-muted/30 flex flex-col gap-2 rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <Bot className="text-primary size-4" />
                <span className="font-medium">{p.name}</span>
                <Badge variant="outline">{KINDS.find((k) => k.value === p.kind)?.label ?? p.kind}</Badge>
                {!p.enabled && <Badge variant="warning">disabled</Badge>}
                <div className="ml-auto flex gap-1">
                  <Button size="icon" variant="ghost" onClick={() => setEditing(p)} title="Edit">
                    <Pencil className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    title="Delete"
                    onClick={() => confirm(`Delete provider "${p.name}"?`) && del.mutate(p.id)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              </div>
              <div className="text-muted-foreground truncate font-mono text-xs">
                {p.baseUrl}
                {p.hasApiKey ? " · API key set" : ""}
              </div>
              <div className="flex flex-wrap gap-1">
                {p.models.map((m) => (
                  <ModelChip key={m.id} providerId={p.id} model={m} />
                ))}
                {!p.models.length && <span className="text-muted-foreground text-xs">No models selected</span>}
              </div>
            </div>
          ))}
        </div>
      </section>

      <Defaults providers={data.providers} defaults={data.defaults} onSaved={refresh} />
      <Separator />
      <DoclingForm settings={data.docling} onSaved={refresh} />

      {editing && (
        <ProviderDialog
          provider={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => (setEditing(null), refresh())}
        />
      )}
    </div>
  );
}

function ModelChip({ providerId, model }: { providerId: string; model: AiModelView }) {
  const test = useMutation({
    mutationFn: (role: ModelRole) => unwrap(testAiModel(providerId, model.id, role)),
    onSuccess: (r) => toast.success(`${model.id}: ${r.reply.slice(0, 120)} (${(r.ms / 1000).toFixed(1)}s)`),
    onError: (e: any) => toast.error(`${model.id}: ${e.message}`, { duration: 10000 }),
  });
  return (
    <span className="bg-card inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs">
      <span className="font-mono">{model.id}</span>
      {model.roles.map((r) => (
        <button
          key={r}
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5 rounded px-1 hover:bg-muted"
          title={`Test as ${r}`}
          onClick={() => test.mutate(r)}
          disabled={test.isPending}
        >
          {test.isPending && test.variables === r ? <Loader2 className="size-3 animate-spin" /> : <FlaskConical className="size-3" />}
          {r}
        </button>
      ))}
    </span>
  );
}

function Defaults({
  providers,
  defaults,
  onSaved,
}: {
  providers: AiProviderView[];
  defaults: AiDefaults;
  onSaved: () => void;
}) {
  const [d, setD] = useState<AiDefaults>(defaults);
  const save = useMutation({
    mutationFn: () => unwrap(saveAiDefaults(d)),
    onSuccess: () => (toast.success("Defaults saved"), onSaved()),
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <section className="space-y-3">
      <h4 className="text-sm font-medium">Default models</h4>
      <p className="text-muted-foreground text-xs">
        Used when an organize run does not pick a model. When empty, the first enabled provider with a model for
        the role is used.
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        {MODEL_ROLES.map((r) => (
          <div key={r.value} className="space-y-1">
            <Label className="text-xs">{r.label}</Label>
            <ModelSelect providers={providers} role={r.value} value={d[r.value] ?? ""} onChange={(v) => setD({ ...d, [r.value]: v || null })} />
          </div>
        ))}
      </div>
      <div className="flex justify-end">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
          Save defaults
        </Button>
      </div>
    </section>
  );
}

function ProviderDialog({
  provider,
  onClose,
  onSaved,
}: {
  provider: AiProviderView | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(provider?.name ?? "Ollama");
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? "ollama");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? KINDS[0].url);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [enabled, setEnabled] = useState(provider?.enabled ?? true);
  const [headers, setHeaders] = useState(provider?.headers ? JSON.stringify(provider.headers) : "");
  const [models, setModels] = useState<AiModelView[]>(provider?.models ?? []);
  const [found, setFound] = useState<(AiModelView & { vision?: boolean })[] | null>(null);
  const [filter, setFilter] = useState("");
  const [manual, setManual] = useState("");

  const parsedHeaders = () => {
    if (!headers.trim()) return undefined;
    try {
      return JSON.parse(headers) as Record<string, string>;
    } catch {
      throw new Error("Extra headers must be a JSON object");
    }
  };

  const discover = useMutation({
    mutationFn: () =>
      unwrap(discoverAiModels({ id: provider?.id, baseUrl, apiKey: apiKey || undefined, kind, headers: parsedHeaders() })),
    onSuccess: (list) => {
      setFound(list);
      toast.success(`${list.length} model(s) found`);
    },
    onError: (e: any) => toast.error(e.message),
  });
  const save = useMutation({
    mutationFn: () =>
      unwrap(
        saveAiProvider(provider?.id ?? null, {
          name,
          kind,
          baseUrl,
          apiKey: clearKey ? "" : apiKey || undefined,
          enabled,
          models,
          headers: parsedHeaders(),
        }),
      ),
    onSuccess: () => (toast.success("Provider saved"), onSaved()),
    onError: (e: any) => toast.error(e.message),
  });

  const has = (id: string) => models.find((m) => m.id === id);
  const toggleRole = (id: string, role: ModelRole, on: boolean) => {
    setModels((ms) => {
      const cur = ms.find((m) => m.id === id);
      if (!cur) return on ? [...ms, { id, roles: [role] }] : ms;
      const roles = on ? [...new Set([...cur.roles, role])] : cur.roles.filter((r) => r !== role);
      return roles.length ? ms.map((m) => (m.id === id ? { ...m, roles } : m)) : ms.filter((m) => m.id !== id);
    });
  };

  const shown = (found ?? []).filter((m) => !filter || m.id.toLowerCase().includes(filter.toLowerCase()));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{provider ? "Edit provider" : "Add provider"}</DialogTitle>
          <DialogDescription>Any server that speaks the OpenAI API (/v1/chat/completions, /v1/audio/transcriptions).</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>Name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Type</Label>
              <Select
                value={kind}
                onValueChange={(v) => {
                  const k = v as ProviderKind;
                  if (KINDS.some((x) => x.url === baseUrl) || !baseUrl) setBaseUrl(KINDS.find((x) => x.value === k)!.url);
                  setKind(k);
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KINDS.map((k) => (
                    <SelectItem key={k.value} value={k.value}>
                      {k.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label>Base URL</Label>
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:11434/v1" className="font-mono" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>API key</Label>
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => (setApiKey(e.target.value), setClearKey(false))}
                placeholder={provider?.hasApiKey ? "•••••• (stored — leave empty to keep)" : kind === "ollama" ? "not needed" : "sk-…"}
              />
              {provider?.hasApiKey && (
                <label className="text-muted-foreground flex items-center gap-2 text-xs">
                  <Checkbox checked={clearKey} onCheckedChange={(v) => setClearKey(!!v)} /> Remove stored key
                </label>
              )}
            </div>
            <div className="space-y-1">
              <Label>Extra headers (JSON)</Label>
              <Input value={headers} onChange={(e) => setHeaders(e.target.value)} placeholder='{"HTTP-Referer": "…"}' className="font-mono" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={enabled} onCheckedChange={setEnabled} /> Enabled
          </label>

          <Separator />
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Label className="mr-auto">Models</Label>
              <Button size="sm" variant="outline" onClick={() => discover.mutate()} disabled={discover.isPending}>
                {discover.isPending ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
                Discover models
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              Pick models and what each is used for. Roles are guessed from the name — adjust as needed.
            </p>

            {models.length > 0 && (
              <div className="space-y-1">
                {models.map((m) => (
                  <ModelRow key={m.id} id={m.id} roles={m.roles} onToggle={(r, on) => toggleRole(m.id, r, on)} onRemove={() => setModels((ms) => ms.filter((x) => x.id !== m.id))} />
                ))}
              </div>
            )}

            <div className="flex gap-2">
              <Input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Add model id manually, e.g. qwen2.5vl:7b" className="font-mono" />
              <Button
                variant="outline"
                onClick={() => {
                  const id = manual.trim();
                  if (!id || has(id)) return;
                  setModels((ms) => [...ms, { id, roles: ["chat"] }]);
                  setManual("");
                }}
              >
                Add
              </Button>
            </div>

            {found && (
              <div className="space-y-2 rounded-lg border p-2">
                <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter discovered models" className="h-8" />
                <div className="max-h-64 space-y-1 overflow-y-auto">
                  {shown.map((m) => (
                    <div key={m.id} className="flex items-center gap-2 text-xs">
                      <Checkbox
                        checked={!!has(m.id)}
                        onCheckedChange={(v) =>
                          setModels((ms) =>
                            v ? [...ms.filter((x) => x.id !== m.id), { id: m.id, roles: m.roles.length ? m.roles : ["chat"] }] : ms.filter((x) => x.id !== m.id),
                          )
                        }
                      />
                      <span className="truncate font-mono">{m.id}</span>
                      <span className="text-muted-foreground ml-auto">{m.roles.join(", ") || "—"}</span>
                    </div>
                  ))}
                  {!shown.length && <div className="text-muted-foreground text-xs">No models</div>}
                </div>
              </div>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending && <Loader2 className="size-4 animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModelRow({
  id,
  roles,
  onToggle,
  onRemove,
}: {
  id: string;
  roles: ModelRole[];
  onToggle: (r: ModelRole, on: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <div className="bg-muted/30 flex flex-wrap items-center gap-3 rounded-md border px-2 py-1.5 text-xs">
      <span className="min-w-0 flex-1 truncate font-mono">{id}</span>
      {MODEL_ROLES.map((r) => (
        <label key={r.value} className="flex items-center gap-1" title={r.hint}>
          <Checkbox checked={roles.includes(r.value)} onCheckedChange={(v) => onToggle(r.value, !!v)} />
          {r.label}
        </label>
      ))}
      <Button size="icon" variant="ghost" className="size-6" onClick={onRemove}>
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

function DoclingForm({ settings, onSaved }: { settings: DoclingSettings; onSaved: () => void }) {
  const [s, setS] = useState(settings);
  const [apiKey, setApiKey] = useState("");
  const save = useMutation({
    mutationFn: () => unwrap(saveDocling({ ...s, apiKey: apiKey || undefined })),
    onSuccess: () => (toast.success("Docling settings saved"), onSaved()),
    onError: (e: any) => toast.error(e.message),
  });
  const test = useMutation({
    mutationFn: async () => {
      await unwrap(saveDocling({ ...s, apiKey: apiKey || undefined }));
      return unwrap(testDocling());
    },
    onSuccess: (r) => toast.success(`Docling reachable${r.version ? ` — ${r.version}` : ""}`),
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <ScanText className="text-primary size-4" />
        <h4 className="text-sm font-medium">Docling OCR server</h4>
        <label className="ml-auto flex items-center gap-2 text-sm">
          <Switch checked={s.enabled} onCheckedChange={(v) => setS({ ...s, enabled: v })} /> Enabled
        </label>
      </div>
      <p className="text-muted-foreground text-xs">
        <a className="underline-offset-4 hover:underline" href="https://github.com/docling-project/docling-serve" target="_blank" rel="noreferrer">
          docling-serve
        </a>{" "}
        converts PDFs, Office files and images to text (with OCR) so documents and scans can be tagged, and the
        text saved next to them.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-xs">URL</Label>
          <Input value={s.url} onChange={(e) => setS({ ...s, url: e.target.value })} placeholder="http://localhost:5001" className="font-mono" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">API key (X-Api-Key)</Label>
          <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={settings.hasApiKey ? "•••••• (stored)" : "optional"} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">OCR engine</Label>
          <Input value={s.ocrEngine} onChange={(e) => setS({ ...s, ocrEngine: e.target.value })} placeholder="server default (easyocr, tesseract, rapidocr…)" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">OCR languages</Label>
          <Input value={s.ocrLang} onChange={(e) => setS({ ...s, ocrLang: e.target.value })} placeholder="en,de" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Timeout (seconds)</Label>
          <Input type="number" value={s.timeoutSec} onChange={(e) => setS({ ...s, timeoutSec: Number(e.target.value) })} />
        </div>
        <div className="flex flex-col justify-end gap-2 text-sm">
          <label className="flex items-center gap-2">
            <Switch checked={s.ocr} onCheckedChange={(v) => setS({ ...s, ocr: v })} /> OCR scanned content
          </label>
          <label className="flex items-center gap-2">
            <Switch checked={s.forceOcr} onCheckedChange={(v) => setS({ ...s, forceOcr: v })} /> Force full-page OCR
          </label>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending || !s.url}>
          {test.isPending && <Loader2 className="size-4 animate-spin" />} Save & test
        </Button>
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
          Save
        </Button>
      </div>
    </section>
  );
}
