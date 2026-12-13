/**
 * OpenAI compatible AI providers (Ollama, OpenAI, OpenRouter, LM Studio, vLLM,
 * LocalAI, speaches / faster-whisper-server, Groq…). Several providers can be
 * configured, each with several models tagged by role (chat / vision / transcription).
 */
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import {
  AiDefaults,
  AiModelView,
  AiProviderInput,
  AiProviderView,
  ModelRef,
  ModelRole,
  parseModelRef,
  ProviderKind,
} from "@/lib/organizer/types";

export interface AiProviderDoc {
  _id: ObjectId;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  apiKeyEnc?: string | null;
  enabled: boolean;
  models: AiModelView[];
  headers?: Record<string, string> | null;
  createdAt: Date;
  updatedAt?: Date;
}

const SETTINGS_DOMAIN = "ai";

export async function aiCollections() {
  const db = await getDb();
  return {
    providers: db.collection<AiProviderDoc>("ai_providers"),
    settings: db.collection<{ domain: string; key: string; value: string }>("settings"),
  };
}

export function normalizeBaseUrl(url: string) {
  let u = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(u)) u = `http://${u}`;
  return u;
}

export function providerView(p: AiProviderDoc): AiProviderView {
  return {
    id: p._id.toHexString(),
    name: p.name,
    kind: p.kind,
    baseUrl: p.baseUrl,
    hasApiKey: !!p.apiKeyEnc,
    enabled: p.enabled,
    models: p.models ?? [],
    headers: p.headers ?? undefined,
    createdAt: p.createdAt.toISOString(),
  };
}

export async function listProviderDocs() {
  const { providers } = await aiCollections();
  return providers.find({}).sort({ createdAt: 1 }).toArray();
}

export async function saveProvider(id: string | null, input: AiProviderInput) {
  const { providers } = await aiCollections();
  const name = input.name.trim();
  if (!name) throw new Error("Name is required");
  if (!input.baseUrl.trim()) throw new Error("Base URL is required");
  const models = dedupeModels(input.models);
  const set: Partial<AiProviderDoc> = {
    name,
    kind: input.kind,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    enabled: input.enabled,
    models,
    headers: input.headers && Object.keys(input.headers).length ? input.headers : null,
    updatedAt: new Date(),
  };
  if (input.apiKey !== undefined) set.apiKeyEnc = input.apiKey ? encryptSecret(input.apiKey) : null;
  if (id) {
    const r = await providers.updateOne({ _id: new ObjectId(id) }, { $set: set });
    if (!r.matchedCount) throw new Error("Provider not found");
    return id;
  }
  const doc = { ...set, createdAt: new Date() } as AiProviderDoc;
  const r = await providers.insertOne(doc);
  return r.insertedId.toHexString();
}

function dedupeModels(models: AiModelView[]) {
  const m = new Map<string, Set<ModelRole>>();
  for (const x of models) {
    const id = x.id.trim();
    if (!id) continue;
    const roles = m.get(id) ?? new Set<ModelRole>();
    x.roles.forEach((r) => roles.add(r));
    m.set(id, roles);
  }
  return [...m].map(([id, roles]) => ({ id, roles: [...roles] }));
}

export async function deleteProvider(id: string) {
  const { providers } = await aiCollections();
  await providers.deleteOne({ _id: new ObjectId(id) });
}

export async function getProviderDoc(id: string) {
  if (!ObjectId.isValid(id)) throw new Error(`invalid provider id: ${id}`);
  const { providers } = await aiCollections();
  const p = await providers.findOne({ _id: new ObjectId(id) });
  if (!p) throw new Error("AI provider not found (deleted?)");
  return p;
}

/* -------------------------------- settings -------------------------------- */

export async function getSetting(key: string) {
  const { settings } = await aiCollections();
  return (await settings.findOne({ domain: SETTINGS_DOMAIN, key }))?.value ?? null;
}

export async function setSettings(values: Record<string, string | null | undefined>) {
  const { settings } = await aiCollections();
  const ops = Object.entries(values)
    .filter(([, v]) => v !== undefined)
    .map(([key, value]) => ({
      updateOne: {
        filter: { domain: SETTINGS_DOMAIN, key },
        update: { $set: { domain: SETTINGS_DOMAIN, key, value: value ?? "" } },
        upsert: true,
      },
    }));
  if (ops.length) await settings.bulkWrite(ops);
}

export async function getDefaults(): Promise<AiDefaults> {
  const [chat, vision, transcription] = await Promise.all([
    getSetting("default.chat"),
    getSetting("default.vision"),
    getSetting("default.transcription"),
  ]);
  return { chat: chat || null, vision: vision || null, transcription: transcription || null };
}

/* --------------------------------- client --------------------------------- */

export class AiClient {
  constructor(
    readonly provider: AiProviderDoc,
    readonly model: string,
  ) {}

  get label() {
    return `${this.provider.name}/${this.model}`;
  }

  private headers(json = true): Record<string, string> {
    const h: Record<string, string> = { ...(this.provider.headers ?? {}) };
    if (json) h["content-type"] = "application/json";
    if (this.provider.apiKeyEnc) h.authorization = `Bearer ${decryptSecret(this.provider.apiKeyEnc)}`;
    return h;
  }

  private url(p: string) {
    return `${this.provider.baseUrl}${p}`;
  }

  /** chat completion, returns the assistant text */
  async chat(
    messages: ChatMessage[],
    opts: { json?: boolean; maxTokens?: number; temperature?: number; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<string> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: opts.temperature ?? 0.2,
      stream: false,
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.json) body.response_format = { type: "json_object" };
    const doRequest = async (b: Record<string, unknown>) =>
      fetchWithTimeout(
        this.url("/chat/completions"),
        { method: "POST", headers: this.headers(), body: JSON.stringify(b) },
        opts.timeoutMs ?? 300_000,
        opts.signal,
      );
    let res = await doRequest(body);
    // some servers reject response_format: retry without it
    if (!res.ok && opts.json && res.status === 400) {
      const text = await res.text();
      if (/response_format|json_object|json mode/i.test(text)) {
        delete body.response_format;
        res = await doRequest(body);
      } else throw new Error(`${this.label}: HTTP 400 ${text.slice(0, 500)}`);
    }
    if (!res.ok) throw new Error(`${this.label}: HTTP ${res.status} ${(await res.text()).slice(0, 500)}`);
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map((c: any) => c?.text ?? "").join("");
    throw new Error(`${this.label}: unexpected response ${JSON.stringify(data).slice(0, 300)}`);
  }

  /** whisper style transcription; format "srt" | "text" | "verbose_json" */
  async transcribe(
    file: Buffer,
    fileName: string,
    opts: { format?: "srt" | "text" | "json"; language?: string; prompt?: string; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<string> {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file)]), fileName);
    form.append("model", this.model);
    form.append("response_format", opts.format ?? "text");
    if (opts.language) form.append("language", opts.language);
    if (opts.prompt) form.append("prompt", opts.prompt);
    const res = await fetchWithTimeout(
      this.url("/audio/transcriptions"),
      { method: "POST", headers: this.headers(false), body: form },
      opts.timeoutMs ?? 30 * 60_000,
      opts.signal,
    );
    if (!res.ok) throw new Error(`${this.label}: HTTP ${res.status} ${(await res.text()).slice(0, 500)}`);
    const text = await res.text();
    if (opts.format === "json") {
      try {
        return JSON.parse(text).text ?? text;
      } catch {
        return text;
      }
    }
    // some servers wrap srt/text in JSON anyway
    if (text.startsWith("{")) {
      try {
        const j = JSON.parse(text);
        if (typeof j.text === "string") return j.text;
      } catch {
        /* plain text */
      }
    }
    return text;
  }
}

export type ChatContent = string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];
export type ChatMessage = { role: "system" | "user" | "assistant"; content: ChatContent };

export async function fetchWithTimeout(url: string, init: RequestInit, ms: number, signal?: AbortSignal) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(new Error(`request timed out after ${Math.round(ms / 1000)}s`)), ms);
  const onAbort = () => ctl.abort(signal?.reason ?? new Error("cancelled"));
  signal?.addEventListener("abort", onAbort);
  try {
    return await fetch(url, { ...init, signal: ctl.signal, cache: "no-store" });
  } catch (e: any) {
    const reason = ctl.signal.reason;
    if (ctl.signal.aborted && reason instanceof Error) throw reason;
    const cause = e?.cause?.code || e?.cause?.message;
    throw new Error(`${url}: ${e?.message || e}${cause ? ` (${cause})` : ""}`);
  } finally {
    clearTimeout(t);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** resolve a model ref (or the role default) to a client; null when nothing is configured */
export async function resolveClient(role: ModelRole, ref?: ModelRef | null): Promise<AiClient | null> {
  let r = ref || null;
  if (!r) r = (await getDefaults())[role] ?? null;
  if (!r) {
    // fall back to the first enabled provider with a model for the role
    const all = await listProviderDocs();
    for (const p of all) {
      if (!p.enabled) continue;
      const m = p.models.find((x) => x.roles.includes(role));
      if (m) return new AiClient(p, m.id);
    }
    return null;
  }
  const parsed = parseModelRef(r);
  if (!parsed) throw new Error(`invalid model reference: ${r}`);
  const p = await getProviderDoc(parsed.providerId);
  if (!p.enabled) throw new Error(`AI provider "${p.name}" is disabled`);
  return new AiClient(p, parsed.model);
}

/** list models the server offers (OpenAI /models; Ollama also via /api/tags) */
export async function discoverModels(p: Pick<AiProviderDoc, "baseUrl" | "apiKeyEnc" | "headers" | "kind">) {
  const headers: Record<string, string> = { ...(p.headers ?? {}) };
  if (p.apiKeyEnc) headers.authorization = `Bearer ${decryptSecret(p.apiKeyEnc)}`;
  const found: { id: string; vision?: boolean }[] = [];
  let error: string | null = null;
  try {
    const res = await fetchWithTimeout(`${p.baseUrl}/models`, { headers }, 20_000);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const list: any[] = Array.isArray(data) ? data : (data.data ?? data.models ?? []);
    for (const m of list) {
      const id = typeof m === "string" ? m : (m.id ?? m.name ?? m.model);
      if (!id) continue;
      const mods = m?.architecture?.input_modalities ?? m?.input_modalities;
      found.push({ id, vision: Array.isArray(mods) ? mods.includes("image") : undefined });
    }
  } catch (e: any) {
    error = e.message;
  }
  if (p.kind === "ollama") {
    // native API: tells which models have vision capability
    const native = p.baseUrl.replace(/\/v1$/, "");
    try {
      const res = await fetchWithTimeout(`${native}/api/tags`, { headers }, 20_000);
      if (res.ok) {
        const data = await res.json();
        for (const m of data.models ?? []) {
          const fam: string[] = m.details?.families ?? [];
          const vision = fam.some((f) => /clip|mllama|vision/i.test(f)) || /llava|vl|vision|gemma3|moondream|minicpm-v/i.test(m.name);
          const ex = found.find((f) => f.id === m.name);
          if (ex) ex.vision = ex.vision || vision;
          else found.push({ id: m.name, vision });
        }
        error = null;
      }
    } catch {
      /* keep /models result */
    }
  }
  if (!found.length && error) throw new Error(error);
  return found
    .map((m) => ({ ...m, roles: guessRoles(m.id, m.vision) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function guessRoles(id: string, vision?: boolean): ModelRole[] {
  const s = id.toLowerCase();
  if (/whisper|transcri|parakeet|canary|speech-to-text|stt/.test(s)) return ["transcription"];
  if (/embed|tts|rerank|dall-e|image-gen|moderation/.test(s)) return [];
  const roles: ModelRole[] = ["chat"];
  if (vision || /llava|vision|-vl\b|vl:|vl-|qwen2\.5vl|qwen3-vl|gpt-4o|gpt-4\.1|gpt-5|gemma3|moondream|minicpm-v|pixtral|llama3\.2-vision|claude|gemini/.test(s))
    roles.push("vision");
  return roles;
}

/** extract the first JSON object from model output (handles ```json fences and chatter) */
export function parseJsonLoose<T = any>(text: string): T | null {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fence?.[1], t];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.indexOf("{");
    const end = c.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      return JSON.parse(c.slice(start, end + 1));
    } catch {
      /* try next */
    }
  }
  return null;
}
