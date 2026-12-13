"use client";

import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { Maximize2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export interface CodeEditorHandle {
  insert: (text: string) => void;
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  language?: string;
  placeholder?: string;
  minRows?: number;
  maxHeight?: number;
  className?: string;
  title?: string;
  readOnly?: boolean;
}

const INDENT = "  ";

/**
 * Lightweight code editor: line numbers, Tab / Shift+Tab indent, auto-indent on Enter,
 * bracket pairs, Ctrl+/ line comments and a full screen mode.
 */
export const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor(
  { value, onChange, language = "javascript", placeholder, minRows = 8, maxHeight = 420, className, title, readOnly },
  ref,
) {
  const [full, setFull] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({ insert: (t) => insertAt(ta.current, value, onChange, t) }), [value, onChange]);

  const body = (big: boolean) => (
    <Editor
      taRef={big ? undefined : ta}
      value={value}
      onChange={onChange}
      language={language}
      placeholder={placeholder}
      minRows={big ? 30 : minRows}
      maxHeight={big ? undefined : maxHeight}
      readOnly={readOnly}
      className={big ? "h-[75vh]" : undefined}
    />
  );

  return (
    <div className={cn("group relative", className)}>
      {body(false)}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="bg-card/80 absolute right-1.5 top-1.5 size-6 opacity-0 backdrop-blur transition-opacity group-hover:opacity-100"
        onClick={() => setFull(true)}
        title="Full screen"
      >
        <Maximize2 className="size-3.5" />
      </Button>
      <Dialog open={full} onOpenChange={setFull}>
        <DialogContent className="max-w-[min(1200px,95vw)]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              {title ?? "Edit code"}
              <span className="text-muted-foreground font-mono text-xs font-normal">{language}</span>
            </DialogTitle>
          </DialogHeader>
          {body(true)}
        </DialogContent>
      </Dialog>
    </div>
  );
});

function insertAt(el: HTMLTextAreaElement | null, value: string, onChange: (v: string) => void, text: string) {
  if (!el) return onChange(value + text);
  const s = el.selectionStart ?? value.length;
  const e = el.selectionEnd ?? value.length;
  onChange(value.slice(0, s) + text + value.slice(e));
  requestAnimationFrame(() => {
    el.focus();
    el.selectionStart = el.selectionEnd = s + text.length;
  });
}

const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'", "`": "`" };
const COMMENT: Record<string, string> = {
  javascript: "//",
  json: "//",
  bash: "#",
  sh: "#",
  python3: "#",
  perl: "#",
  pwsh: "#",
  node: "//",
};

function Editor({
  taRef,
  value,
  onChange,
  language,
  placeholder,
  minRows,
  maxHeight,
  readOnly,
  className,
}: {
  taRef?: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (v: string) => void;
  language: string;
  placeholder?: string;
  minRows: number;
  maxHeight?: number;
  readOnly?: boolean;
  className?: string;
}) {
  const local = useRef<HTMLTextAreaElement>(null);
  const el = taRef ?? local;
  const gutter = useRef<HTMLDivElement>(null);
  const lines = Math.max(value.split("\n").length, minRows);

  const apply = (next: string, selStart: number, selEnd = selStart) => {
    onChange(next);
    requestAnimationFrame(() => {
      if (!el.current) return;
      el.current.selectionStart = selStart;
      el.current.selectionEnd = selEnd;
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
    const t = e.currentTarget;
    const s = t.selectionStart;
    const en = t.selectionEnd;
    const v = t.value;
    const lineStart = v.lastIndexOf("\n", s - 1) + 1;

    if (e.key === "Tab") {
      e.preventDefault();
      if (s === en && !e.shiftKey) return apply(v.slice(0, s) + INDENT + v.slice(en), s + INDENT.length);
      // indent / outdent every selected line
      const blockEnd = v.indexOf("\n", en - (en > s && v[en - 1] === "\n" ? 1 : 0));
      const end = blockEnd === -1 ? v.length : blockEnd;
      const block = v.slice(lineStart, end).split("\n");
      const changed = block.map((l) => (e.shiftKey ? l.replace(/^ {1,2}|^\t/, "") : INDENT + l));
      const next = v.slice(0, lineStart) + changed.join("\n") + v.slice(end);
      const delta = changed.join("\n").length - block.join("\n").length;
      const firstDelta = changed[0].length - block[0].length;
      return apply(next, Math.max(lineStart, s + firstDelta), en + delta);
    }
    if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const cur = v.slice(lineStart, s);
      let indent = cur.match(/^\s*/)![0];
      const prev = v[s - 1];
      const nextCh = v[s];
      const opens = prev && "{[(:".includes(prev) && !(prev === ":" && !/python/.test(language));
      if (opens) indent += INDENT;
      if (opens && nextCh && PAIRS[prev] === nextCh) {
        const close = "\n" + indent.slice(INDENT.length);
        return apply(v.slice(0, s) + "\n" + indent + close + v.slice(en), s + 1 + indent.length);
      }
      return apply(v.slice(0, s) + "\n" + indent + v.slice(en), s + 1 + indent.length);
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "/") {
      e.preventDefault();
      const c = COMMENT[language] ?? "#";
      const blockEnd = v.indexOf("\n", en);
      const end = blockEnd === -1 ? v.length : blockEnd;
      const block = v.slice(lineStart, end).split("\n");
      const all = block.every((l) => !l.trim() || l.trimStart().startsWith(c));
      const changed = block.map((l) =>
        all ? l.replace(new RegExp(`^(\\s*)${c.replace(/[/]/g, "\\/")} ?`), "$1") : l.trim() ? l.replace(/^(\s*)/, `$1${c} `) : l,
      );
      const next = v.slice(0, lineStart) + changed.join("\n") + v.slice(end);
      return apply(next, lineStart, lineStart + changed.join("\n").length);
    }
    if (PAIRS[e.key] && s !== en) {
      // wrap selection
      e.preventDefault();
      return apply(v.slice(0, s) + e.key + v.slice(s, en) + PAIRS[e.key] + v.slice(en), s + 1, en + 1);
    }
    if (e.key === "Backspace" && s === en && s > 0 && PAIRS[v[s - 1]] === v[s] && v[s] !== undefined) {
      e.preventDefault();
      return apply(v.slice(0, s - 1) + v.slice(s + 1), s - 1);
    }
  };

  return (
    <div
      className={cn(
        "bg-muted/40 focus-within:ring-ring/30 flex overflow-hidden rounded-lg border font-mono text-[12.5px] leading-[1.55] focus-within:ring-[3px]",
        className,
      )}
      style={{ maxHeight }}
    >
      <div
        ref={gutter}
        aria-hidden
        className="text-muted-foreground/60 bg-muted/60 select-none overflow-hidden border-r px-2 py-2 text-right tabular-nums"
      >
        {Array.from({ length: lines }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        ref={el}
        value={value}
        readOnly={readOnly}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
        }}
        rows={lines}
        className="placeholder:text-muted-foreground/50 min-w-0 flex-1 resize-none overflow-auto whitespace-pre bg-transparent px-3 py-2 outline-none"
        style={{ tabSize: 2 }}
      />
    </div>
  );
}
