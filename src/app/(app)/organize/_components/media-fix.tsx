"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { ListOrdered, Loader2, Save, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { reidentifyOrganize, setOrganizeMedia } from "@/lib/actions/organize";
import type { ItemScope, MediaInfo, MediaPatch, OrganizeItemView } from "@/lib/organizer/types";
import { unwrap } from "./shared";

type MediaType = "movie" | "episode" | "music";
const KEEP = "__keep__";

const num = (v: string) => (v.trim() === "" ? undefined : Number(v));

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`grid gap-1 ${className ?? ""}`}>
      <span className="text-muted-foreground text-[11px]">{label}</span>
      {children}
    </label>
  );
}

/** edit one file's identity: what it is, title, year, season / episode … */
export function MediaEditor({ jobId, item, onDone }: { jobId: string; item: OrganizeItemView; onDone: () => void }) {
  const m: MediaInfo = item.analysis?.media ?? { type: "unknown" };
  const [type, setType] = useState<MediaType>(m.type === "movie" || m.type === "music" ? m.type : m.type === "episode" ? "episode" : item.kind === "audio" ? "music" : "movie");
  const [f, setF] = useState({
    title: m.title ?? "",
    year: m.year?.toString() ?? "",
    season: m.season?.toString() ?? "",
    episode: m.episode?.toString() ?? "",
    episodeEnd: m.episodeEnd?.toString() ?? "",
    episodeTitle: m.episodeTitle ?? "",
    artist: m.artist ?? "",
    album: m.album ?? "",
    track: m.track?.toString() ?? "",
  });
  const [hint, setHint] = useState("");
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const scope: ItemScope = { itemIds: [item.id] };

  const save = useMutation({
    mutationFn: () => {
      const patch: MediaPatch = {
        type,
        title: f.title || null,
        year: num(f.year) ?? null,
        season: type === "episode" ? (num(f.season) ?? null) : null,
        episode: type === "episode" ? (num(f.episode) ?? null) : null,
        episodeEnd: type === "episode" ? (num(f.episodeEnd) ?? null) : null,
        episodeTitle: type === "episode" ? f.episodeTitle || null : null,
        artist: type === "music" ? f.artist || null : null,
        album: type === "music" ? f.album || null : null,
        track: type === "music" ? (num(f.track) ?? null) : null,
      };
      return unwrap(setOrganizeMedia(jobId, scope, patch));
    },
    onSuccess: () => (toast.success("Identity saved — destination updated"), onDone()),
    onError: (e: any) => toast.error(e.message),
  });
  const ask = useMutation({
    mutationFn: () => unwrap(reidentifyOrganize(jobId, scope, hint)),
    onSuccess: (r) => (r.failures.length ? toast.error(r.failures[0]) : toast.success("Identified again"), onDone()),
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <div className="bg-card space-y-3 rounded-lg border p-3">
      <div className="text-xs font-medium">Fix identification</div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
        <Field label="Type">
          <Select value={type} onValueChange={(v) => setType(v as MediaType)}>
            <SelectTrigger className="h-8 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {item.kind !== "audio" && <SelectItem value="movie">Movie</SelectItem>}
              {item.kind !== "audio" && <SelectItem value="episode">Episode</SelectItem>}
              <SelectItem value="music">Music</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label={type === "episode" ? "Series" : "Title"} className="col-span-2 sm:col-span-3">
          <Input className="h-8" value={f.title} onChange={set("title")} />
        </Field>
        <Field label={type === "episode" ? "First aired" : "Year"}>
          <Input className="h-8" inputMode="numeric" value={f.year} onChange={set("year")} placeholder="optional" />
        </Field>
        <div className="hidden sm:block" />
        {type === "episode" && (
          <>
            <Field label="Season">
              <Input className="h-8" inputMode="numeric" value={f.season} onChange={set("season")} placeholder="0 = specials" />
            </Field>
            <Field label="Episode">
              <Input className="h-8" inputMode="numeric" value={f.episode} onChange={set("episode")} />
            </Field>
            <Field label="…to episode">
              <Input className="h-8" inputMode="numeric" value={f.episodeEnd} onChange={set("episodeEnd")} placeholder="multi-episode" />
            </Field>
            <Field label="Episode title" className="col-span-2 sm:col-span-3">
              <Input className="h-8" value={f.episodeTitle} onChange={set("episodeTitle")} placeholder="optional" />
            </Field>
          </>
        )}
        {type === "music" && (
          <>
            <Field label="Artist" className="col-span-2">
              <Input className="h-8" value={f.artist} onChange={set("artist")} />
            </Field>
            <Field label="Album" className="col-span-2">
              <Input className="h-8" value={f.album} onChange={set("album")} />
            </Field>
            <Field label="Track">
              <Input className="h-8" inputMode="numeric" value={f.track} onChange={set("track")} />
            </Field>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !f.title.trim()}>
          {save.isPending ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save
        </Button>
        <span className="text-muted-foreground px-1 text-xs">or</span>
        <Input className="h-8 max-w-sm flex-1" value={hint} onChange={(e) => setHint(e.target.value)} placeholder='Hint for the AI, e.g. "this is The Bear season 2"' />
        <Button size="sm" variant="outline" onClick={() => ask.mutate()} disabled={ask.isPending}>
          {ask.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} Ask AI again
        </Button>
      </div>
    </div>
  );
}

/** apply one identity / numbering / AI hint to every file matching the current filter + search */
export function BulkMediaFix({
  jobId,
  filter,
  search,
  count,
  onDone,
}: {
  jobId: string;
  filter: string;
  search: string;
  count: number;
  onDone: () => void;
}) {
  const [type, setType] = useState<string>(KEEP);
  const [title, setTitle] = useState("");
  const [year, setYear] = useState("");
  const [season, setSeason] = useState("");
  const [numberFrom, setNumberFrom] = useState("");
  const [hint, setHint] = useState("");
  const scope = { filter: filter as Extract<ItemScope, { filter: string }>["filter"], search };

  const apply = useMutation({
    mutationFn: () => {
      const patch: MediaPatch = {};
      if (type !== KEEP) patch.type = type as MediaType;
      if (title.trim()) patch.title = title.trim();
      if (year.trim()) patch.year = Number(year);
      if (season.trim()) patch.season = Number(season);
      if (!Object.keys(patch).length && !numberFrom.trim()) throw new Error("Nothing to change — fill in at least one field");
      return unwrap(setOrganizeMedia(jobId, scope, patch, numberFrom.trim() ? { start: Number(numberFrom) } : null));
    },
    onSuccess: (n) => (toast.success(`${n} file(s) updated`), onDone()),
    onError: (e: any) => toast.error(e.message),
  });
  const ask = useMutation({
    mutationFn: () => unwrap(reidentifyOrganize(jobId, scope, hint)),
    onSuccess: (r) => {
      toast.success(`${r.count} file(s) identified again`);
      if (r.failures.length) toast.error(r.failures.join("\n"), { duration: 10000 });
      onDone();
    },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <details className="bg-muted/30 rounded-lg border p-3 text-xs">
      <summary className="cursor-pointer font-medium">
        Fix identification for the {count} file(s) shown{search ? ` matching “${search}”` : ""}
      </summary>
      <p className="text-muted-foreground mt-2">
        Narrow the list with the filter and search (e.g. search a folder name), then set what they have in common.
        Empty fields keep each file&apos;s own value; season / episode numbers from the file names are kept unless you
        number them.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-6">
        <Field label="Type">
          <Select value={type} onValueChange={setType}>
            <SelectTrigger className="h-8 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={KEEP}>Keep</SelectItem>
              <SelectItem value="movie">Movies</SelectItem>
              <SelectItem value="episode">Episodes</SelectItem>
              <SelectItem value="music">Music</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="Series / title" className="col-span-2">
          <Input className="h-8" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="keep" />
        </Field>
        <Field label="Year">
          <Input className="h-8" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} placeholder="keep" />
        </Field>
        <Field label="Season">
          <Input className="h-8" inputMode="numeric" value={season} onChange={(e) => setSeason(e.target.value)} placeholder="keep" />
        </Field>
        <Field label="Number episodes from">
          <Input className="h-8" inputMode="numeric" value={numberFrom} onChange={(e) => setNumberFrom(e.target.value)} placeholder="keep" title="Episodes 1, 2, 3… in file name order" />
        </Field>
      </div>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <Button size="sm" onClick={() => apply.mutate()} disabled={apply.isPending || !count}>
          {apply.isPending ? <Loader2 className="size-4 animate-spin" /> : numberFrom ? <ListOrdered className="size-4" /> : <Save className="size-4" />}
          Set for {count} file(s)
        </Button>
        <span className="text-muted-foreground px-1">or</span>
        <Input className="h-8 max-w-sm flex-1" value={hint} onChange={(e) => setHint(e.target.value)} placeholder='Hint, e.g. "anime Frieren, absolute episode numbers"' />
        <Button size="sm" variant="outline" onClick={() => ask.mutate()} disabled={ask.isPending || !count}>
          {ask.isPending ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} Ask AI again
        </Button>
      </div>
    </details>
  );
}
