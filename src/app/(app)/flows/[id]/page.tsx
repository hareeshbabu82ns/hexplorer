"use client";

import { use } from "react";
import dynamic from "next/dynamic";

// React Flow measures the DOM, so the editor renders only in the browser
const FlowEditor = dynamic(() => import("../_components/editor").then((m) => m.FlowEditor), { ssr: false });

export default function FlowEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <FlowEditor id={id} />;
}
