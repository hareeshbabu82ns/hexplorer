"use server";

import {
  AiClient,
  AiProviderDoc,
  deleteProvider,
  discoverModels,
  getDefaults,
  getProviderDoc,
  listProviderDocs,
  normalizeBaseUrl,
  providerView,
  saveProvider,
  setSettings,
} from "@/lib/ai/providers";
import { doclingHealth, getDoclingSettings, saveDoclingSettings } from "@/lib/ai/docling";
import { hasFfmpeg } from "@/lib/ai/media-tools";
import { encryptSecret } from "@/lib/secrets";
import type {
  ActionResult,
  AiDefaults,
  AiProviderInput,
  AiProviderView,
  DoclingInput,
  DoclingSettings,
  ModelRole,
  ProviderKind,
} from "@/lib/organizer/types";

async function requireUser() {
  const [{ headers }, { auth }] = await Promise.all([import("next/headers"), import("@/lib/auth")]);
  const session = await auth.api.getSession({ headers: await headers() }).catch(() => null);
  if (!session?.user) throw new Error("Not signed in");
  return session.user;
}

async function guarded<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    await requireUser();
    return { ok: true, data: await fn() };
  } catch (e: any) {
    return { ok: false, error: (e?.message || String(e)).trim() };
  }
}

export async function getAiOverview(): Promise<
  ActionResult<{ providers: AiProviderView[]; defaults: AiDefaults; docling: DoclingSettings; ffmpeg: boolean }>
> {
  return guarded(async () => {
    const [providers, defaults, d, ffmpeg] = await Promise.all([
      listProviderDocs(),
      getDefaults(),
      getDoclingSettings(),
      hasFfmpeg(),
    ]);
    const { apiKeyEnc: _drop, ...docling } = d;
    return { providers: providers.map(providerView), defaults, docling, ffmpeg };
  });
}

export async function saveAiProvider(id: string | null, input: AiProviderInput) {
  return guarded(() => saveProvider(id, input));
}

export async function removeAiProvider(id: string) {
  return guarded(async () => {
    await deleteProvider(id);
    // clear defaults that pointed at it
    const d = await getDefaults();
    const patch: Record<string, string> = {};
    for (const [k, v] of Object.entries(d)) if (v?.startsWith(`${id}::`)) patch[`default.${k}`] = "";
    await setSettings(patch);
  });
}

export async function saveAiDefaults(defaults: AiDefaults) {
  return guarded(() =>
    setSettings({
      "default.chat": defaults.chat ?? "",
      "default.vision": defaults.vision ?? "",
      "default.transcription": defaults.transcription ?? "",
    }),
  );
}

/**
 * list models offered by a provider; either a saved provider (id) or an unsaved form
 * (baseUrl + apiKey). A missing apiKey on a saved provider uses the stored one.
 */
export async function discoverAiModels(input: {
  id?: string | null;
  baseUrl: string;
  apiKey?: string;
  kind: ProviderKind;
  headers?: Record<string, string>;
}) {
  return guarded(async () => {
    let apiKeyEnc: string | null = null;
    if (input.apiKey) apiKeyEnc = encryptSecret(input.apiKey);
    else if (input.id) apiKeyEnc = (await getProviderDoc(input.id)).apiKeyEnc ?? null;
    return discoverModels({ baseUrl: normalizeBaseUrl(input.baseUrl), apiKeyEnc, kind: input.kind, headers: input.headers });
  });
}

/** quick round trip against one model of a saved provider */
export async function testAiModel(providerId: string, model: string, role: ModelRole) {
  return guarded(async () => {
    const p: AiProviderDoc = await getProviderDoc(providerId);
    const c = new AiClient(p, model);
    const t0 = Date.now();
    if (role === "transcription") {
      // 1 s of silence as a WAV file
      const sr = 16000;
      const data = Buffer.alloc(sr * 2);
      const h = Buffer.alloc(44);
      h.write("RIFF", 0);
      h.writeUInt32LE(36 + data.length, 4);
      h.write("WAVEfmt ", 8);
      h.writeUInt32LE(16, 16);
      h.writeUInt16LE(1, 20);
      h.writeUInt16LE(1, 22);
      h.writeUInt32LE(sr, 24);
      h.writeUInt32LE(sr * 2, 28);
      h.writeUInt16LE(2, 32);
      h.writeUInt16LE(16, 34);
      h.write("data", 36);
      h.writeUInt32LE(data.length, 40);
      const out = await c.transcribe(Buffer.concat([h, data]), "test.wav", { format: "json", timeoutMs: 120_000 });
      return { ms: Date.now() - t0, reply: out.trim() || "(empty transcript — OK for silence)" };
    }
    if (role === "vision") {
      // 1x1 red PNG
      const png =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
      const out = await c.chat(
        [
          {
            role: "user",
            content: [
              { type: "text", text: "What colour is this image? Answer in one word." },
              { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } },
            ],
          },
        ],
        { maxTokens: 20, timeoutMs: 120_000 },
      );
      return { ms: Date.now() - t0, reply: out.trim() };
    }
    const out = await c.chat([{ role: "user", content: 'Reply with the JSON {"ok": true} only.' }], {
      json: true,
      maxTokens: 30,
      timeoutMs: 120_000,
    });
    return { ms: Date.now() - t0, reply: out.trim() };
  });
}

export async function saveDocling(input: DoclingInput) {
  return guarded(() => saveDoclingSettings(input));
}

export async function testDocling() {
  return guarded(() => doclingHealth());
}
