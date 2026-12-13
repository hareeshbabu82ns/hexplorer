"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { AudioLines, Clapperboard, Eye, Images, Loader2, ScanText, Sparkles, Tv, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ModelSelect } from "@/components/ai/model-select";
import { useFolders } from "@/components/explorer/use-folders";
import { getAiOverview } from "@/lib/actions/ai";
import { startOrganize } from "@/lib/actions/organize";
import {
  DEFAULT_OPTIONS,
  FileKind,
  ORGANIZE_MODES,
  OrganizeMode,
  OrganizeOptions,
  TEMPLATE_TOKENS,
} from "@/lib/organizer/types";
import { cn } from "@/lib/utils";
import { KIND_LABEL, unwrap } from "./shared";

const MODE_ICON: Record<OrganizeMode, typeof Sparkles> = {
  ai: Sparkles,
  jellyfin: Clapperboard,
  emby: Tv,
  immich: Images,
};

const MODE_KINDS: Record<OrganizeMode, FileKind[]> = {
  ai: ["image", "video", "audio", "document", "text", "other"],
  jellyfin: ["video", "audio"],
  emby: ["video", "audio"],
  immich: ["image", "video"],
};

const TEMPLATE_PRESETS = [
  "{category}/{year}/{name}",
  "{type}/{category}/{name}",
  "{category}/{subcategory}/{name}",
  "{year}/{month}/{category}/{name}",
  "{type}/{year}/{date} {stem}",
];

/** sensible per-mode defaults when switching modes */
function modePatch(mode: OrganizeMode): Partial<OrganizeOptions> {
  switch (mode) {
    case "ai":
      return { kinds: ["image", "video", "audio", "document", "text"], useVision: true, writeXmp: false, writeSubtitles: false };
    case "jellyfin":
    case "emby":
      return { kinds: ["video", "audio"], useVision: false, aiMediaNames: true, writeXmp: false };
    case "immich":
      return { kinds: ["image", "video"], useVision: true, writeXmp: true, transcribe: false, useDocling: false };
  }
}

export function NewRun({ onStarted }: { onStarted: (jobId: string) => void }) {
  const { data: folders } = useFolders();
  const { data: ai } = useQuery({ queryKey: ["ai-overview"], queryFn: () => unwrap(getAiOverview()) });
  const [o, setO] = useState<OrganizeOptions>({ ...DEFAULT_OPTIONS, folderId: "" });
  const set = (p: Partial<OrganizeOptions>) => setO((x) => ({ ...x, ...p }));
  const folderId = o.folderId || folders?.[0]?.id || "";
  const providers = ai?.providers ?? [];
  const hasRole = (r: "chat" | "vision" | "transcription") => providers.some((p) => p.enabled && p.models.some((m) => m.roles.includes(r)));
  const media = o.mode === "jellyfin" || o.mode === "emby";

  const start = useMutation({
    mutationFn: () =>
      unwrap(
        startOrganize({
          ...o,
          folderId,
          // switches that are shown disabled must not be sent as on
          useVision: o.useVision && hasRole("vision"),
          transcribe: o.transcribe && hasRole("transcription") && !!ai?.ffmpeg,
          useDocling: o.useDocling && !!ai?.docling.enabled,
          aiMediaNames: o.aiMediaNames && hasRole("chat"),
        }),
      ),
    onSuccess: (id) => {
      toast.success("Analysis started — review the plan before anything is moved");
      onStarted(id);
    },
    onError: (e: any) => toast.error(e.message, { duration: 10000 }),
  });

  return (
    <div className="surface space-y-6 p-5">
      {/* where */}
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <div className="space-y-1">
          <Label className="text-xs">Data folder</Label>
          <Select value={folderId} onValueChange={(v) => set({ folderId: v })}>
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Choose a folder" />
            </SelectTrigger>
            <SelectContent>
              {folders?.map((f) => (
                <SelectItem key={f.id} value={f.id} disabled={f.mount?.direct}>
                  {f.name}
                  {f.mount?.direct ? " (direct remote — not supported)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Sub folder (optional)</Label>
          <Input value={o.dir} onChange={(e) => set({ dir: e.target.value })} placeholder="e.g. Downloads/Unsorted" className="font-mono" />
        </div>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <Switch checked={o.recursive} onCheckedChange={(v) => set({ recursive: v })} /> Include sub folders
        </label>
      </div>

      {/* how */}
      <div className="space-y-2">
        <Label className="text-xs">Organize for</Label>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {ORGANIZE_MODES.map((m) => {
            const Icon = MODE_ICON[m.value];
            const on = o.mode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                onClick={() => set({ mode: m.value, ...modePatch(m.value) })}
                className={cn(
                  "flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
                  on ? "border-primary bg-primary/5 ring-primary/30 ring-1" : "hover:bg-muted/50",
                )}
              >
                <span className="flex items-center gap-2 text-sm font-medium">
                  <Icon className={cn("size-4", on ? "text-primary" : "text-muted-foreground")} /> {m.label}
                </span>
                <span className="text-muted-foreground text-xs leading-snug">{m.hint}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        <Label className="text-xs">File types</Label>
        <div className="flex flex-wrap gap-4">
          {MODE_KINDS[o.mode].map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={o.kinds.includes(k)}
                onCheckedChange={(v) => set({ kinds: v ? [...o.kinds, k] : o.kinds.filter((x) => x !== k) })}
              />
              {KIND_LABEL[k]}
            </label>
          ))}
        </div>
      </div>

      {/* AI */}
      <div className="space-y-3 rounded-lg border p-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Wand2 className="text-primary size-4" /> AI analysis
          {!providers.length && (
            <a href="/settings/ai" className="text-warning ml-auto text-xs underline-offset-4 hover:underline">
              No AI providers configured — set up in Settings → AI
            </a>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Toggle
            icon={Eye}
            label="Vision tagging"
            hint={o.mode === "immich" ? "describe & tag photos / videos for XMP sidecars" : "describe images and video frames"}
            checked={o.useVision}
            disabled={!hasRole("vision")}
            onChange={(v) => set({ useVision: v })}
          />
          <Toggle
            icon={AudioLines}
            label="Transcribe audio & video"
            hint={ai && !ai.ffmpeg ? "needs ffmpeg on the server" : "speech to text; saves .srt subtitles if enabled below"}
            checked={o.transcribe}
            disabled={!hasRole("transcription") || (ai ? !ai.ffmpeg : false)}
            onChange={(v) => set({ transcribe: v })}
          />
          <Toggle
            icon={ScanText}
            label="Docling OCR"
            hint="extract text from PDFs, Office files and scans"
            checked={o.useDocling}
            disabled={!ai?.docling.enabled}
            onChange={(v) => set({ useDocling: v })}
          />
          {media && (
            <Toggle
              icon={Sparkles}
              label="AI media identification"
              hint="ask the chat model for title / year / season when the file name is ambiguous"
              checked={o.aiMediaNames}
              disabled={!hasRole("chat")}
              onChange={(v) => set({ aiMediaNames: v })}
            />
          )}
        </div>
        <details className="group">
          <summary className="text-muted-foreground cursor-pointer text-xs">Models, language & instructions</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label className="text-xs">Tagging model</Label>
              <ModelSelect providers={providers} role="chat" value={o.chatModel ?? ""} onChange={(v) => set({ chatModel: v || null })} placeholder="Default" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Vision model</Label>
              <ModelSelect providers={providers} role="vision" value={o.visionModel ?? ""} onChange={(v) => set({ visionModel: v || null })} placeholder="Default" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Speech model</Label>
              <ModelSelect
                providers={providers}
                role="transcription"
                value={o.transcriptionModel ?? ""}
                onChange={(v) => set({ transcriptionModel: v || null })}
                placeholder="Default"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Spoken language</Label>
              <Input value={o.language} onChange={(e) => set({ language: e.target.value })} placeholder="auto (or en, de, te…)" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Parallel files</Label>
              <Input type="number" min={1} max={8} value={o.concurrency} onChange={(e) => set({ concurrency: Number(e.target.value) })} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Skip AI for files over (MB, 0 = no limit)</Label>
              <Input type="number" min={0} value={o.maxAnalyzeMb} onChange={(e) => set({ maxAnalyzeMb: Number(e.target.value) })} />
            </div>
            <div className="space-y-1 sm:col-span-3">
              <Label className="text-xs">Instructions for the tagging model</Label>
              <Textarea
                rows={2}
                value={o.instructions}
                onChange={(e) => set({ instructions: e.target.value })}
                placeholder="e.g. Use these categories: Family, Travel, Receipts, Work, Screenshots. Name people's events by place and month."
              />
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-3">
              <Switch checked={o.useCache} onCheckedChange={(v) => set({ useCache: v })} /> Reuse earlier results for unchanged files
            </label>
          </div>
        </details>
      </div>

      {/* destination */}
      <div className="space-y-3 rounded-lg border p-4">
        <div className="text-sm font-medium">Destination</div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">Target folder inside the data folder</Label>
            <Input
              value={o.destDir}
              onChange={(e) => set({ destDir: e.target.value })}
              placeholder={o.dir ? `in place (${o.dir})` : "in place (folder root)"}
              className="font-mono"
            />
          </div>
          {o.mode === "ai" && (
            <div className="space-y-1">
              <Label className="text-xs">Path template</Label>
              <Input value={o.template} onChange={(e) => set({ template: e.target.value })} className="font-mono" list="org-templates" />
              <datalist id="org-templates">
                {TEMPLATE_PRESETS.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
          )}
        </div>
        {o.mode === "ai" && (
          <>
            <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
              {TEMPLATE_TOKENS.map((t) => (
                <button key={t.token} type="button" title={t.hint} className="hover:text-foreground font-mono" onClick={() => set({ template: o.template + t.token })}>
                  {t.token}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={o.renameFiles} onCheckedChange={(v) => set({ renameFiles: v })} /> Rename files to the AI suggested name
            </label>
          </>
        )}
        {media && (
          <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
            <div className="space-y-1">
              <Label className="text-xs">These videos are</Label>
              <Select value={o.mediaType ?? "auto"} onValueChange={(v) => set({ mediaType: v as OrganizeOptions["mediaType"] })}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Detect per file</SelectItem>
                  <SelectItem value="movie">Movies</SelectItem>
                  <SelectItem value="episode">TV episodes</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Hint for identification (optional)</Label>
              <Input
                value={o.mediaHint}
                onChange={(e) => set({ mediaHint: e.target.value })}
                placeholder='e.g. "Episodes of Dark (2017), season 2" or "Telugu movies from the 90s"'
              />
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <Switch
                checked={!!o.aiMediaAlways && o.aiMediaNames && hasRole("chat")}
                disabled={!o.aiMediaNames || !hasRole("chat")}
                onCheckedChange={(v) => set({ aiMediaAlways: v })}
              />
              Ask the AI for every file (slower; otherwise only for names the parser can&apos;t read)
            </label>
          </div>
        )}
        {media && (
          <p className="text-muted-foreground text-xs">
            Wrong guesses can be fixed in the review before anything moves. Videos are sorted into <code>Movies/</code> and <code>{o.mode === "emby" ? "TV Shows" : "Shows"}/</code>, music into{" "}
            <code>Music/Artist/Album</code>. Subtitles, .nfo files and posters with the same name move along. Point
            your {o.mode === "emby" ? "Emby" : "Jellyfin"} libraries at those folders.
          </p>
        )}
        {o.mode === "immich" && (
          <p className="text-muted-foreground text-xs">
            Files go to <code>YYYY/YYYY-MM-DD/</code> by capture date (EXIF, video metadata, file name, then
            modified time). Add the target folder as an Immich external library.
          </p>
        )}
        <div className="grid gap-2 pt-1 sm:grid-cols-2">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={o.writeSubtitles} onCheckedChange={(v) => set({ writeSubtitles: !!v })} /> Save transcripts as .srt subtitles
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={o.writeXmp} onCheckedChange={(v) => set({ writeXmp: !!v })} /> Write .xmp sidecars (tags, description, date)
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={o.writeOcrText} onCheckedChange={(v) => set({ writeOcrText: !!v })} /> Save OCR text as .md
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={o.writeJson} onCheckedChange={(v) => set({ writeJson: !!v })} /> Write .ai.json with all results
          </label>
        </div>
      </div>

      <div className="flex items-center justify-end gap-3">
        <span className="text-muted-foreground text-xs">Nothing is moved until you review and apply the plan.</span>
        <Button onClick={() => start.mutate()} disabled={start.isPending || !folderId || !o.kinds.length}>
          {start.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} Analyze
        </Button>
      </div>
    </div>
  );
}

function Toggle({
  icon: Icon,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  icon: typeof Sparkles;
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={cn("flex items-start gap-3 rounded-md p-1", disabled && "opacity-50")}>
      <Switch checked={checked && !disabled} disabled={disabled} onCheckedChange={onChange} className="mt-0.5" />
      <span>
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Icon className="text-muted-foreground size-3.5" /> {label}
        </span>
        <span className="text-muted-foreground block text-xs">{disabled && !hint.startsWith("needs") ? "not configured — " : ""}{hint}</span>
      </span>
    </label>
  );
}
