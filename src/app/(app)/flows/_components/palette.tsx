"use client";

import { useState } from "react";
import { Search } from "lucide-react";

import { NODE_CATEGORIES, NODE_SPECS, type FlowNodeType } from "@/lib/flows/types";
import { Input } from "@/components/ui/input";
import { hueStyle, NODE_ICONS } from "./shared";

export const DRAG_TYPE = "application/x-hexplorer-node";

export function Palette({ onAdd, hasTrigger }: { onAdd: (type: FlowNodeType) => void; hasTrigger: boolean }) {
  const [q, setQ] = useState("");
  const specs = Object.values(NODE_SPECS).filter(
    (s) => (s.type !== "trigger" || !hasTrigger) && (!q || `${s.label} ${s.description} ${s.type}`.toLowerCase().includes(q.toLowerCase())),
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b p-2.5">
        <div className="relative">
          <Search className="text-muted-foreground absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search nodes…" className="h-8 pl-8 text-[13px]" />
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-2">
        {NODE_CATEGORIES.map((cat) => {
          const items = specs.filter((s) => s.category === cat);
          if (!items.length) return null;
          return (
            <div key={cat}>
              <div className="text-muted-foreground px-1.5 pb-1 text-[10.5px] font-medium uppercase tracking-wider">{cat}</div>
              <div className="space-y-0.5">
                {items.map((s) => {
                  const Icon = NODE_ICONS[s.type];
                  return (
                    <button
                      key={s.type}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_TYPE, s.type);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={() => onAdd(s.type)}
                      style={hueStyle(s.hue)}
                      className="hover:bg-accent group flex w-full cursor-grab items-start gap-2.5 rounded-lg p-1.5 text-left active:cursor-grabbing"
                      title="Click to add (connects to the selected node) or drag onto the canvas"
                    >
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-md"
                        style={{ background: "var(--node-accent-soft)", color: "var(--node-accent)" }}
                      >
                        <Icon className="size-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[12.5px] font-medium leading-4">{s.label}</span>
                        <span className="text-muted-foreground line-clamp-2 block text-[10.5px] leading-[14px]">{s.description}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
