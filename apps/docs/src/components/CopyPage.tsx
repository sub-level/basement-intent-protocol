"use client";

import { useState } from "react";
import { articleToMarkdown } from "@/lib/toMarkdown";

/** Copies the page as Markdown, ready to paste into an LLM. */
export function CopyPage() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy(e: React.MouseEvent<HTMLButtonElement>) {
    const article = e.currentTarget.closest("article");
    if (!article) return;
    try {
      await navigator.clipboard.writeText(articleToMarkdown(article, window.location.href));
      setState("copied");
    } catch {
      setState("failed");
    }
    window.setTimeout(() => setState("idle"), 2000);
  }
  return (
    <button type="button" className="copy-page" onClick={copy} data-copy-skip aria-live="polite">
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : "Copy page for an LLM"}
    </button>
  );
}
