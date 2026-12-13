/**
 * docling-serve client (https://github.com/docling-project/docling-serve):
 * converts PDFs, office documents and images to Markdown with OCR.
 */
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { DoclingInput, DoclingSettings } from "@/lib/organizer/types";
import { fetchWithTimeout, getSetting, setSettings } from "./providers";

/** extensions docling can convert */
export const DOCLING_EXTS = new Set([
  "pdf",
  "docx",
  "pptx",
  "xlsx",
  "html",
  "htm",
  "md",
  "csv",
  "asciidoc",
  "adoc",
  "png",
  "jpg",
  "jpeg",
  "tif",
  "tiff",
  "bmp",
  "webp",
]);

export async function getDoclingSettings(): Promise<DoclingSettings & { apiKeyEnc: string | null }> {
  const raw = await getSetting("docling");
  const d = raw ? JSON.parse(raw) : {};
  return {
    enabled: !!d.enabled,
    url: d.url ?? "",
    apiKeyEnc: d.apiKeyEnc ?? null,
    hasApiKey: !!d.apiKeyEnc,
    ocr: d.ocr ?? true,
    forceOcr: d.forceOcr ?? false,
    ocrEngine: d.ocrEngine ?? "",
    ocrLang: d.ocrLang ?? "",
    timeoutSec: d.timeoutSec ?? 600,
  };
}

export async function saveDoclingSettings(input: DoclingInput) {
  const cur = await getDoclingSettings();
  const apiKeyEnc = input.apiKey === undefined ? cur.apiKeyEnc : input.apiKey ? encryptSecret(input.apiKey) : null;
  const url = input.url.trim().replace(/\/+$/, "");
  await setSettings({
    docling: JSON.stringify({
      enabled: input.enabled,
      url: url && !/^https?:\/\//i.test(url) ? `http://${url}` : url,
      apiKeyEnc,
      ocr: input.ocr,
      forceOcr: input.forceOcr,
      ocrEngine: input.ocrEngine.trim(),
      ocrLang: input.ocrLang.trim(),
      timeoutSec: Math.max(10, Number(input.timeoutSec) || 600),
    }),
  });
}

function headers(s: { apiKeyEnc: string | null }) {
  const h: Record<string, string> = {};
  if (s.apiKeyEnc) h["X-Api-Key"] = decryptSecret(s.apiKeyEnc);
  return h;
}

export async function doclingHealth() {
  const s = await getDoclingSettings();
  if (!s.url) throw new Error("Docling URL is not set");
  const res = await fetchWithTimeout(`${s.url}/health`, { headers: headers(s) }, 15_000);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const v = await fetchWithTimeout(`${s.url}/version`, { headers: headers(s) }, 15_000)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return { ok: true, version: v ? JSON.stringify(v).slice(0, 200) : null };
}

/** convert one file to markdown; returns the markdown text */
export async function doclingConvert(content: Buffer, fileName: string, signal?: AbortSignal): Promise<string> {
  const s = await getDoclingSettings();
  if (!s.enabled || !s.url) throw new Error("Docling is not configured (Settings → AI)");
  const build = () => {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(content)]), fileName);
    form.append("to_formats", "md");
    form.append("image_export_mode", "placeholder");
    form.append("do_ocr", String(s.ocr));
    form.append("force_ocr", String(s.forceOcr));
    if (s.ocrEngine) form.append("ocr_engine", s.ocrEngine);
    for (const l of s.ocrLang.split(",").map((x) => x.trim()).filter(Boolean)) form.append("ocr_lang", l);
    return form;
  };
  let res: Response | null = null;
  // v1 API first, older servers only have v1alpha
  for (const p of ["/v1/convert/file", "/v1alpha/convert/file"]) {
    res = await fetchWithTimeout(
      `${s.url}${p}`,
      { method: "POST", headers: headers(s), body: build() },
      s.timeoutSec * 1000,
      signal,
    );
    if (res.status !== 404) break;
  }
  if (!res!.ok) throw new Error(`docling: HTTP ${res!.status} ${(await res!.text()).slice(0, 400)}`);
  const data = await res!.json();
  const doc = data.document ?? data.documents?.[0] ?? data;
  const md: string = doc?.md_content ?? doc?.text_content ?? "";
  if (!md && data.errors?.length) throw new Error(`docling: ${JSON.stringify(data.errors).slice(0, 400)}`);
  return md;
}
