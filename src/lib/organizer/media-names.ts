/**
 * Media file name parsing and media server naming conventions
 * (Jellyfin, Emby, Immich). Pure functions — no I/O.
 */
import type { FileKind, MediaInfo, OrganizeMode } from "./types";

export const VIDEO_EXTS = new Set([
  "mkv", "mp4", "m4v", "avi", "mov", "wmv", "flv", "webm", "mpg", "mpeg", "ts", "m2ts", "mts", "3gp", "ogv", "vob", "divx",
]);
export const AUDIO_EXTS = new Set(["mp3", "flac", "m4a", "aac", "ogg", "oga", "opus", "wav", "wma", "alac", "aiff", "aif", "ape", "mka"]);
export const IMAGE_EXTS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "dng", "cr2", "cr3", "nef", "arw", "orf", "rw2", "raf",
]);
export const DOC_EXTS = new Set(["pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "odt", "ods", "odp", "rtf", "epub"]);
export const TEXT_EXTS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "xml", "yaml", "yml", "html", "htm", "log", "ini", "toml", "tex",
]);
export const SUBTITLE_EXTS = new Set(["srt", "ass", "ssa", "sub", "idx", "vtt", "sup"]);
/** files that travel with a media file of the same stem */
export const COMPANION_EXTS = new Set([...SUBTITLE_EXTS, "nfo", "xmp", "lrc", "txt", "md", "json"]);

export function fileKind(ext: string): FileKind {
  const e = ext.toLowerCase();
  if (IMAGE_EXTS.has(e)) return "image";
  if (VIDEO_EXTS.has(e)) return "video";
  if (AUDIO_EXTS.has(e)) return "audio";
  if (DOC_EXTS.has(e)) return "document";
  if (SUBTITLE_EXTS.has(e)) return "subtitle";
  if (TEXT_EXTS.has(e)) return "text";
  return "other";
}

export const KIND_FOLDER: Record<FileKind, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  document: "Documents",
  text: "Documents",
  subtitle: "Subtitles",
  other: "Other",
};

/** strip characters that are invalid on Windows / SMB shares and trailing dots */
export function sanitizeSegment(s: string, max = 120) {
  const out = s
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return out.slice(0, max).trim() || "Untitled";
}

export const splitExt = (name: string) => {
  const i = name.lastIndexOf(".");
  return i > 0 ? { stem: name.slice(0, i), ext: name.slice(i + 1) } : { stem: name, ext: "" };
};

const pad = (n: number, l = 2) => String(n).padStart(l, "0");

/* --------------------------------- parsing -------------------------------- */

const JUNK =
  /\b(2160p|1080p|1080i|720p|576p|480p|4k|uhd|hdr10\+?|hdr|dv|dolby ?vision|sdr|blu-?ray|bdrip|brrip|bdremux|remux|web-?dl|web-?rip|webrip|web|hdtv|pdtv|dvdrip|dvdscr|dvd|hdrip|hdcam|cam|ts|x264|x265|h\.?264|h\.?265|hevc|avc|xvid|divx|aac(2\.0|5\.1)?|ac3|eac3|e-ac-3|ddp?(5\.1|2\.0|7\.1)?|dts(-hd)?|truehd|atmos|flac|mp3|10bit|8bit|proper|repack|extended|unrated|uncut|directors?.cut|remastered|imax|internal|limited|multi|dual(-audio)?|subbed|dubbed|nf|amzn|dsnp|hmax|atvp|hulu|criterion)\b/i;

/** "The.Office.US.S02E03.720p.x264-GRP" → "The Office US S02E03 720p x264-GRP" */
function clean(name: string) {
  return name
    .replace(/\[[^\]]*\]/g, " ") // [release group], [1080p]
    .replace(/\{[^}]*\}/g, " ")
    .replace(/(?<=\D)[._](?=\D)|(?<=\d)[._](?=\D)|(?<=\D)[._](?=\d)/g, " ")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** cut a title at the first junk token / year */
function titleBefore(s: string) {
  let t = s;
  const j = t.search(JUNK);
  if (j >= 0) t = t.slice(0, j);
  return t
    .replace(/[(\[]\s*$/, "")
    .replace(/\s+-\s*$/, "")
    .replace(/[-–—:,.\s]+$/, "")
    .replace(/^[-–—:,.\s]+/, "")
    .trim();
}

const titleCase = (s: string) =>
  s === s.toLowerCase() || s === s.toUpperCase()
    ? s.replace(/\b([a-z])([a-z']*)/gi, (_, a: string, b: string) => a.toUpperCase() + b.toLowerCase())
    : s;

function seasonFromDir(dir: string): number | null {
  for (const seg of dir.split("/").reverse()) {
    const m = seg.match(/^(?:season|series|staffel|saison|temporada)[\s._-]*(\d{1,3})$/i) ?? seg.match(/^s(\d{1,3})$/i);
    if (m) return +m[1];
    if (/^specials?$/i.test(seg)) return 0;
  }
  return null;
}

/** nearest parent dir that is not a "Season X" dir: "Dark (2017)" → {title: Dark, year: 2017} */
function showFromDir(dir: string): { title: string; year?: number } | null {
  for (const seg of dir.split("/").reverse()) {
    if (!seg || seasonFromDir(seg) !== null) continue;
    const c = clean(seg);
    const y = c.match(/\(?\b((?:19|20)\d{2})\b\)?/);
    const t = titleBefore(c.replace(/\(?\b(19|20)\d{2}\b\)?/, ""));
    if (t) return { title: t, year: y ? +y[1] : undefined };
  }
  return null;
}

function yearIn(s: string) {
  const all = [...s.matchAll(/(?:^|[\s(\[.])((?:19|20)\d{2})(?=$|[\s)\].])/g)];
  // the last plausible year ("2001 A Space Odyssey 1968" → 1968)
  for (let i = all.length - 1; i >= 0; i--) {
    const y = +all[i][1];
    if (y >= 1900 && y <= new Date().getFullYear() + 2) return { year: y, index: all[i].index ?? 0 };
  }
  return null;
}

/** best effort identification from the path; type "unknown" when nothing matched */
/**
 * best effort identification from the path; type "unknown" when nothing matched.
 * `prefer` ("movie" / "episode") is the user's hint for what the files are.
 */
export function parseMediaName(relPath: string, kind: FileKind, prefer?: "movie" | "episode"): MediaInfo {
  const parts = relPath.split("/");
  const fileName = parts.pop()!;
  const dir = parts.join("/");
  const { stem } = splitExt(fileName);
  const s = clean(stem);

  if (kind === "audio") return { type: "music", title: titleBefore(s) || stem, source: "filename" };
  if (kind === "image") return { type: "photo", source: "filename" };

  // S01E02, S01E02E03, S01E02-E03, S1 E2
  let m = s.match(/\bS(\d{1,3})\s?E(\d{1,4})(?:\s?-?\s?E?(\d{1,4}))?\b/i);
  // 1x02
  m ??= s.match(/\b(\d{1,2})x(\d{2,3})(?:-(\d{2,3}))?\b/i);
  // Season 1 Episode 2
  m ??= s.match(/\bseason\s?(\d{1,3})\s?episode\s?(\d{1,4})\b/i);
  if (m) {
    const before = titleBefore(s.slice(0, m.index));
    const after = titleBefore(s.slice((m.index ?? 0) + m[0].length).replace(/^[\s.\-_]+/, ""));
    const fromDir = before ? null : showFromDir(dir);
    const show = before || fromDir?.title || "";
    const y = yearIn(before);
    return {
      type: "episode",
      title: titleCase((y ? before.slice(0, y.index) : show).replace(/[(\s-]+$/, "").trim() || show),
      year: y?.year ?? fromDir?.year,
      season: +m[1],
      episode: +m[2],
      episodeEnd: m[3] && +m[3] > +m[2] ? +m[3] : undefined,
      episodeTitle: after && /\p{L}{2}/u.test(after) ? after : undefined,
      source: "filename",
    };
  }
  // "E05" / "Episode 5" / "Ep 05" inside a Season folder
  const seasonDir = seasonFromDir(dir);
  const ep = s.match(/\b(?:e|ep|episode)\s?(\d{1,4})\b/i);
  if ((seasonDir !== null || prefer === "episode") && ep) {
    const fromDir = showFromDir(dir);
    const show = titleBefore(s.slice(0, ep.index)) || fromDir?.title || "";
    return {
      type: "episode",
      title: titleCase(show),
      year: fromDir?.year,
      season: seasonDir ?? 1,
      episode: +ep[1],
      source: "filename",
    };
  }
  // "01 - Pilot.mkv" / "03.mkv" inside a Season folder (or when the user says these are episodes)
  const bare = s.match(/^(\d{1,3})(?!\d)(?:\s*[-.]?\s*(.*))?$/);
  if ((seasonDir !== null || prefer === "episode") && bare && !/^(19|20)\d{2}$/.test(bare[1])) {
    const fromDir = showFromDir(dir);
    const rest = bare[2] ? titleBefore(bare[2]) : "";
    return {
      type: "episode",
      title: fromDir?.title ? titleCase(fromDir.title) : undefined,
      year: fromDir?.year,
      season: seasonDir ?? 1,
      episode: +bare[1],
      episodeTitle: rest && /\p{L}{2}/u.test(rest) ? rest : undefined,
      source: "filename",
    };
  }

  // movie: Title (Year) / Title.Year.1080p
  const y = yearIn(s);
  if (y) {
    const title = titleBefore(s.slice(0, y.index).replace(/[(\[]\s*$/, ""));
    if (title) return { type: "movie", title: titleCase(title), year: y.year, source: "filename" };
  }
  const title = titleBefore(s);
  // the user says these are movies: a clean title without a year is still a movie (year unknown)
  if (prefer === "movie" && title) return { type: "movie", title: titleCase(title), source: "filename" };
  return { type: "unknown", title: title ? titleCase(title) : undefined, source: "filename" };
}

/** a filename match we can trust without asking a model */
export function isConfident(info: MediaInfo) {
  if (info.type === "episode") return !!info.title && info.season !== undefined && info.episode !== undefined;
  if (info.type === "movie") return !!info.title && !!info.year;
  if (info.type === "music") return !!info.artist && !!info.title;
  return false;
}

/** music identity from ffprobe tags */
export function musicFromTags(tags: Record<string, string>, fallbackTitle: string): MediaInfo | null {
  const artist = tags.album_artist || tags.artist || tags.composer;
  const title = tags.title;
  if (!artist && !title) return null;
  const track = parseInt((tags.track ?? "").split("/")[0], 10);
  const year = parseInt((tags.date ?? tags.year ?? "").slice(0, 4), 10);
  return {
    type: "music",
    artist: artist || undefined,
    album: tags.album || undefined,
    title: title || fallbackTitle,
    track: Number.isFinite(track) ? track : undefined,
    year: Number.isFinite(year) ? year : undefined,
    source: "tags",
  };
}

/** episode identity from embedded tags (iTunes style: show / season_number / episode_sort) */
export function episodeFromTags(tags: Record<string, string>): MediaInfo | null {
  const show = tags.show || tags.series;
  const season = parseInt(tags.season_number ?? "", 10);
  const ep = parseInt(tags.episode_sort ?? tags.episode_id ?? "", 10);
  if (!show || !Number.isFinite(season) || !Number.isFinite(ep)) return null;
  return { type: "episode", title: show, season, episode: ep, episodeTitle: tags.title, source: "tags" };
}

/* ------------------------------ destinations ------------------------------ */

function withYear(title: string, year?: number) {
  return year ? `${title} (${year})` : title;
}

function epCode(info: MediaInfo) {
  const e = `S${pad(info.season ?? 1)}E${pad(info.episode ?? 1)}`;
  return info.episodeEnd ? `${e}-E${pad(info.episodeEnd)}` : e;
}

/**
 * Destination (relative to the organize root) for a media file, or null when the
 * file cannot be placed (unknown identity).
 */
export function mediaDestination(
  mode: Exclude<OrganizeMode, "ai">,
  info: MediaInfo,
  ext: string,
  originalName: string,
  date?: Date | null,
): string | null {
  const e = ext ? `.${ext.toLowerCase()}` : "";
  if (mode === "immich") {
    if (!date) return null;
    const y = date.getUTCFullYear();
    return `${y}/${y}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}/${sanitizeSegment(originalName, 200)}`;
  }
  const emby = mode === "emby";
  if (info.type === "movie" && info.title) {
    const name = sanitizeSegment(withYear(info.title, info.year));
    return `Movies/${name}/${name}${e}`;
  }
  if (info.type === "episode" && info.title && info.episode !== undefined) {
    const show = sanitizeSegment(withYear(info.title, info.year));
    const season = info.season ?? 1;
    const seasonDir = season === 0 ? "Specials" : emby ? `Season ${season}` : `Season ${pad(season)}`;
    const epTitle = info.episodeTitle ? ` - ${info.episodeTitle}` : "";
    const base = emby
      ? `${sanitizeSegment(info.title)} - ${epCode(info)}${epTitle}`
      : `${sanitizeSegment(info.title)} ${epCode(info)}${epTitle}`;
    return `${emby ? "TV Shows" : "Shows"}/${show}/${seasonDir}/${sanitizeSegment(base, 180)}${e}`;
  }
  // without an artist there is nothing sensible to sort music by: leave it
  if (info.type === "music" && info.title && info.artist) {
    const artist = sanitizeSegment(info.artist || "Unknown Artist");
    const album = sanitizeSegment(info.album ? withYear(info.album, emby ? undefined : info.year) : "Singles");
    const track = info.track ? `${pad(info.track)} - ` : "";
    return `Music/${artist}/${album}/${sanitizeSegment(track + info.title, 180)}${e}`;
  }
  return null;
}

/** new name for a companion file: keeps the part after the media stem (".en.srt", "-poster.jpg") */
export function companionName(companion: string, oldStem: string, newStem: string) {
  return companion.startsWith(oldStem) ? newStem + companion.slice(oldStem.length) : companion;
}

/** render the AI mode template */
export function renderTemplate(template: string, vars: Record<string, string>) {
  const rendered = template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
  const segs = rendered
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!segs.length) return vars.name;
  const last = segs.pop()!;
  // the template must end in the file name; append it when it does not
  const endsWithName = /\{(name|stem)\}[^/]*$/.test(template);
  const dirs = segs.map((s) => sanitizeSegment(s));
  if (!endsWithName) return [...dirs, sanitizeSegment(last), vars.name].join("/");
  return [...dirs, sanitizeSegment(last, 200)].join("/");
}
