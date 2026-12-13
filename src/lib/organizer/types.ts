/**
 * Shared (client safe) types for AI providers and the folder organizer.
 */

/** what a model is used for */
export type ModelRole = "chat" | "vision" | "transcription";

export const MODEL_ROLES: { value: ModelRole; label: string; hint: string }[] = [
  { value: "chat", label: "Tagging / text", hint: "Chat completions: tags, categories, names from text" },
  { value: "vision", label: "Vision", hint: "Chat completions with image input (llava, qwen2.5vl, gpt-4o…)" },
  {
    value: "transcription",
    label: "Speech to text",
    hint: "/audio/transcriptions (whisper, faster-whisper, speaches, LocalAI…)",
  },
];

export type ProviderKind = "ollama" | "openai" | "other";

export interface AiModelView {
  id: string;
  roles: ModelRole[];
}

export interface AiProviderView {
  id: string;
  name: string;
  kind: ProviderKind;
  /** OpenAI compatible base url, e.g. http://localhost:11434/v1 */
  baseUrl: string;
  hasApiKey: boolean;
  enabled: boolean;
  models: AiModelView[];
  /** extra request headers (JSON), e.g. for OpenRouter */
  headers?: Record<string, string>;
  createdAt: string;
}

export interface AiProviderInput {
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  /** undefined = keep stored key, "" = clear */
  apiKey?: string;
  enabled: boolean;
  models: AiModelView[];
  headers?: Record<string, string>;
}

/** "<providerId>::<modelId>" */
export type ModelRef = string;

export const modelRef = (providerId: string, model: string): ModelRef => `${providerId}::${model}`;
export function parseModelRef(ref: string): { providerId: string; model: string } | null {
  const i = ref.indexOf("::");
  if (i <= 0) return null;
  return { providerId: ref.slice(0, i), model: ref.slice(i + 2) };
}

export interface AiDefaults {
  chat?: ModelRef | null;
  vision?: ModelRef | null;
  transcription?: ModelRef | null;
}

export interface DoclingSettings {
  enabled: boolean;
  /** docling-serve base url, e.g. http://localhost:5001 */
  url: string;
  hasApiKey: boolean;
  /** run OCR on scanned pages / images */
  ocr: boolean;
  /** force full page OCR even when a text layer exists */
  forceOcr: boolean;
  /** OCR engine passed to docling (easyocr, tesseract, rapidocr…), empty = server default */
  ocrEngine: string;
  /** comma separated language codes for OCR, e.g. "en,de" */
  ocrLang: string;
  timeoutSec: number;
}

export interface DoclingInput extends Omit<DoclingSettings, "hasApiKey"> {
  apiKey?: string;
}

/* -------------------------------- organizer -------------------------------- */

export type OrganizeMode = "ai" | "jellyfin" | "emby" | "immich";

export const ORGANIZE_MODES: { value: OrganizeMode; label: string; hint: string }[] = [
  {
    value: "ai",
    label: "AI categories",
    hint: "Tag every file with AI (vision, transcripts, OCR) and sort into category folders",
  },
  {
    value: "jellyfin",
    label: "Jellyfin",
    hint: "Movies/Title (Year)/…, Shows/Series (Year)/Season 01/Series S01E01, Music/Artist/Album",
  },
  {
    value: "emby",
    label: "Emby",
    hint: "Movies/Title (Year)/…, TV Shows/Series/Season 1/Series - S01E01, Music/Artist/Album",
  },
  {
    value: "immich",
    label: "Immich",
    hint: "Photos & videos by capture date (YYYY/YYYY-MM-DD) with XMP sidecars for AI tags",
  },
];

export type FileKind = "image" | "video" | "audio" | "document" | "text" | "subtitle" | "other";

export interface OrganizeOptions {
  folderId: string;
  /** sub dir of the folder ("" = whole folder) */
  dir: string;
  recursive: boolean;
  mode: OrganizeMode;
  /** destination inside the same folder ("" = organise in place below dir) */
  destDir: string;
  /** which kinds of files to include */
  kinds: FileKind[];

  /* --- AI --- */
  /** use the vision model on images / video frames */
  useVision: boolean;
  /** transcribe audio / video */
  transcribe: boolean;
  /** run docling OCR / conversion on documents & images */
  useDocling: boolean;
  /** ask the chat model for media titles when the filename is ambiguous (media modes) */
  aiMediaNames: boolean;
  /** media modes: what the files are, when known ("auto" = detect per file) */
  mediaType?: "auto" | "movie" | "episode";
  /** media modes: free text hint for identification, e.g. "Episodes of Dark (2017), German" */
  mediaHint?: string;
  /** media modes: ask the chat model for every file, not only ambiguous ones */
  aiMediaAlways?: boolean;
  /** override default models (ModelRef), empty = settings default */
  chatModel?: string | null;
  visionModel?: string | null;
  transcriptionModel?: string | null;
  /** transcription language hint (ISO code), empty = auto */
  language?: string;
  /** extra instructions for the tagging model, e.g. preferred categories */
  instructions?: string;

  /** AI mode: destination path template */
  template: string;
  /** AI mode: rename files to the AI suggested name */
  renameFiles: boolean;

  /* --- outputs written on apply --- */
  /** write <file>.srt from transcripts (media servers pick them up as subtitles) */
  writeSubtitles: boolean;
  /** write <file>.xmp with tags + description (Immich, digiKam, Lightroom) */
  writeXmp: boolean;
  /** write <file>.ai.json with all analysis results */
  writeJson: boolean;
  /** write extracted OCR text as <file>.md */
  writeOcrText: boolean;

  /** reuse earlier analysis results of unchanged files */
  useCache: boolean;
  concurrency: number;
  /** skip files larger than this (MB) for AI analysis, 0 = no limit */
  maxAnalyzeMb: number;
}

export const DEFAULT_TEMPLATE = "{category}/{year}/{name}";

export const TEMPLATE_TOKENS: { token: string; hint: string }[] = [
  { token: "{category}", hint: "AI category, e.g. Travel" },
  { token: "{subcategory}", hint: "AI sub category (may be empty)" },
  { token: "{type}", hint: "Images, Videos, Audio, Documents, Other" },
  { token: "{year}", hint: "capture / modified year" },
  { token: "{month}", hint: "MM" },
  { token: "{day}", hint: "DD" },
  { token: "{date}", hint: "YYYY-MM-DD" },
  { token: "{tag}", hint: "first AI tag" },
  { token: "{name}", hint: "file name (AI name when renaming), with extension" },
  { token: "{stem}", hint: "file name without extension" },
  { token: "{ext}", hint: "extension without dot" },
  { token: "{dir}", hint: "original sub dir" },
];

export const DEFAULT_OPTIONS: Omit<OrganizeOptions, "folderId"> = {
  dir: "",
  recursive: true,
  mode: "ai",
  destDir: "",
  kinds: ["image", "video", "audio", "document", "text"],
  useVision: true,
  transcribe: false,
  useDocling: false,
  aiMediaNames: true,
  mediaType: "auto",
  mediaHint: "",
  aiMediaAlways: false,
  language: "",
  instructions: "",
  template: DEFAULT_TEMPLATE,
  renameFiles: false,
  writeSubtitles: false,
  writeXmp: false,
  writeJson: false,
  writeOcrText: false,
  useCache: true,
  concurrency: 2,
  maxAnalyzeMb: 0,
};

/** parsed media identity (movies / episodes / music) */
export interface MediaInfo {
  type: "movie" | "episode" | "music" | "photo" | "video" | "unknown";
  title?: string;
  year?: number;
  season?: number;
  episode?: number;
  /** multi episode files: last episode number */
  episodeEnd?: number;
  episodeTitle?: string;
  artist?: string;
  album?: string;
  track?: number;
  /** "ai" when the chat model filled it in, "manual" when set in the review */
  source?: "filename" | "ai" | "tags" | "manual";
}

export interface FileAnalysis {
  kind: FileKind;
  description?: string;
  tags?: string[];
  category?: string;
  subcategory?: string;
  /** AI suggested file name without extension */
  suggestedName?: string;
  /** capture / creation date (ISO) */
  date?: string;
  transcript?: string;
  /** transcript as SRT */
  srt?: string;
  ocrText?: string;
  media?: MediaInfo;
  /** which analysers ran, e.g. ["vision:qwen2.5vl", "docling"] */
  steps?: string[];
  /** non fatal problems */
  warnings?: string[];
}

export type OrganizeItemStatus = "pending" | "analyzing" | "ready" | "skipped" | "error" | "applied" | "failed";

export interface OrganizeItemView {
  id: string;
  relPath: string;
  size: number;
  kind: FileKind;
  status: OrganizeItemStatus;
  /** proposed destination (folder relative); null = stays */
  dest: string | null;
  /** extra files moved along (subtitles, nfo…), folder relative */
  companions: string[];
  selected: boolean;
  /** destination was typed by hand (kept when the plan is recomputed) */
  destManual?: boolean;
  analysis?: FileAnalysis | null;
  error?: string | null;
  cached?: boolean;
}

/** fields of a media identity a user can set in the review (undefined = keep, null = clear) */
export type MediaPatch = {
  [K in "type" | "title" | "year" | "season" | "episode" | "episodeEnd" | "episodeTitle" | "artist" | "album" | "track"]?:
    | MediaInfo[K]
    | null;
};

/** which items a review action applies to */
export type ItemScope =
  | { itemIds: string[] }
  | { filter: "all" | "moving" | "staying" | "unidentified" | "error" | "applied" | "failed"; search?: string };

export type OrganizeJobStatus = "analyzing" | "ready" | "applying" | "done" | "error" | "cancelled";

export interface OrganizeJobView {
  id: string;
  folderId: string;
  folderName: string;
  options: OrganizeOptions;
  status: OrganizeJobStatus;
  message?: string | null;
  total: number;
  processed: number;
  counts: Partial<Record<OrganizeItemStatus, number>>;
  createdAt: string;
  finishedAt?: string | null;
}

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };
