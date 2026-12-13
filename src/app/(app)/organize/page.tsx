"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Plus, Search, Sparkles } from "lucide-react";
import { EmptyState, ErrorBanner, Page, PageHeader, SectionTitle } from "@/components/app/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import useDebounceCallback from "@/hooks/use-debounce-callback";
import { listOrganizeJobs, searchAiTags } from "@/lib/actions/organize";
import { ORGANIZE_MODES } from "@/lib/organizer/types";
import { cn } from "@/lib/utils";
import { JobView } from "./_components/job-view";
import { NewRun } from "./_components/new-run";
import { JOB_STATUS, unwrap } from "./_components/shared";

export default function OrganizePage() {
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const jobs = useQuery({
    queryKey: ["organize-jobs"],
    queryFn: () => unwrap(listOrganizeJobs()),
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === "analyzing" || j.status === "applying") ? 2000 : false),
  });
  const current = selected ?? (jobs.data?.length ? jobs.data[0].id : "new");

  return (
    <Page>
      <PageHeader
        icon={Sparkles}
        title="Organize"
        description={
          <>
            Sort a folder and its sub folders with AI tagging, vision, transcription and Docling OCR — or lay out
            movies, shows and music for Jellyfin / Emby and photos for Immich. Models are configured in{" "}
            <Link href="/settings/ai" className="text-foreground underline-offset-4 hover:underline">
              Settings → AI
            </Link>
            .
          </>
        }
        actions={
          <Button onClick={() => setSelected("new")} variant={current === "new" ? "secondary" : "default"}>
            <Plus className="size-4" /> New run
          </Button>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <aside className="space-y-2">
          <SectionTitle title="Runs" />
          {jobs.error && <ErrorBanner>{(jobs.error as Error).message}</ErrorBanner>}
          {jobs.isLoading && <div className="surface h-24 animate-pulse" />}
          {jobs.data?.length === 0 && <p className="text-muted-foreground text-sm">No runs yet.</p>}
          <div className="flex gap-2 overflow-x-auto lg:flex-col">
            {jobs.data?.map((j) => (
              <button
                key={j.id}
                onClick={() => setSelected(j.id)}
                className={cn(
                  "min-w-48 rounded-lg border p-2.5 text-left text-xs transition-colors",
                  current === j.id ? "border-primary bg-primary/5" : "hover:bg-muted/50",
                )}
              >
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{j.folderName}</span>
                  <Badge variant={JOB_STATUS[j.status]} className="ml-auto capitalize">
                    {(j.status === "analyzing" || j.status === "applying") && <Loader2 className="animate-spin" />}
                    {j.status === "ready" ? "review" : j.status}
                  </Badge>
                </div>
                <div className="text-muted-foreground mt-0.5 truncate font-mono">/{j.options.dir}</div>
                <div className="text-muted-foreground mt-0.5">
                  {ORGANIZE_MODES.find((m) => m.value === j.options.mode)?.label} · {j.total} files ·{" "}
                  {new Date(j.createdAt).toLocaleDateString()}
                </div>
              </button>
            ))}
          </div>
        </aside>

        <div className="min-w-0 space-y-6">
          {current === "new" ? (
            <NewRun onStarted={(id) => (setSelected(id), jobs.refetch())} />
          ) : (
            <JobView key={current} jobId={current} onDeleted={() => setSelected(null)} />
          )}
          <TagSearch />
        </div>
      </div>
    </Page>
  );
}

function TagSearch() {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const debounced = useDebounceCallback(setQuery, { delay: 300 });
  const res = useQuery({
    queryKey: ["ai-tags", query],
    queryFn: () => unwrap(searchAiTags({ query, limit: 50 })),
    enabled: query.length > 1,
  });
  return (
    <section className="space-y-3">
      <SectionTitle title="Search AI index" description="Tags, categories, descriptions, transcripts and OCR text of analysed files" />
      <div className="relative max-w-md">
        <Search className="text-muted-foreground absolute top-2.5 left-2.5 size-4" />
        <Input
          value={q}
          onChange={(e) => (setQ(e.target.value), debounced(e.target.value.trim()))}
          placeholder="e.g. beach, invoice, birthday…"
          className="pl-8"
        />
      </div>
      {res.isFetching && <Loader2 className="text-muted-foreground size-4 animate-spin" />}
      {res.error && <ErrorBanner>{(res.error as Error).message}</ErrorBanner>}
      {res.data && !res.data.length && <EmptyState icon={Search} title="No matches" />}
      {res.data && res.data.length > 0 && (
        <div className="grid gap-2">
          {res.data.map((r) => (
            <Link
              key={r.id}
              href={`/files?folder=${r.folderId}&dir=${encodeURIComponent(r.relPath.split("/").slice(0, -1).join("/"))}`}
              className="hover:bg-muted/50 rounded-lg border p-2.5 text-xs"
            >
              <div className="break-all font-mono">{r.relPath}</div>
              <div className="mt-0.5">
                {r.category && <span className="font-medium">{r.category} · </span>}
                <span className="text-muted-foreground">{r.tags.join(", ")}</span>
              </div>
              {r.description && <div className="text-muted-foreground mt-0.5 line-clamp-2">{r.description}</div>}
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
