/**
 * The page on screen as Markdown, for pasting into an LLM. Walks the article's
 * DOM: headings, paragraphs, lists, tables, code blocks, links, emphasis.
 * Anything marked `data-copy-skip` (the copy button, the pager) is left out.
 */

function inline(node: Node, origin: string): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\s+/g, " ");
  if (!(node instanceof HTMLElement) || node.dataset.copySkip !== undefined) return "";
  const inner = () => Array.from(node.childNodes).map((c) => inline(c, origin)).join("");
  switch (node.tagName) {
    case "CODE":
      return "`" + (node.textContent ?? "") + "`";
    case "STRONG":
    case "B":
      return `**${inner().trim()}**`;
    case "EM":
    case "I":
      return `*${inner().trim()}*`;
    case "BR":
      return "\n";
    case "A": {
      const href = node.getAttribute("href") ?? "";
      const abs = href.startsWith("/") ? origin + href : href;
      return `[${inner().trim()}](${abs})`;
    }
    default:
      return inner();
  }
}

function cell(el: Element, origin: string): string {
  return inline(el, origin).trim().replace(/\|/g, "\\|");
}

function block(node: Node, origin: string, depth = 0): string[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const t = (node.textContent ?? "").trim();
    return t ? [t] : [];
  }
  if (!(node instanceof HTMLElement) || node.dataset.copySkip !== undefined) return [];
  const children = () => Array.from(node.childNodes).flatMap((c) => block(c, origin, depth));
  const tag = node.tagName;
  if (/^H[1-6]$/.test(tag)) return ["#".repeat(Number(tag[1])) + " " + inline(node, origin).trim()];
  if (tag === "P") {
    const t = inline(node, origin).trim();
    return t ? [t] : [];
  }
  if (tag === "UL" || tag === "OL") {
    const lines: string[] = [];
    Array.from(node.children).forEach((li, i) => {
      if (li.tagName !== "LI") return;
      const marker = tag === "OL" ? `${i + 1}.` : "-";
      const own = Array.from(li.childNodes)
        .filter((c) => !(c instanceof HTMLElement && (c.tagName === "UL" || c.tagName === "OL")))
        .map((c) => inline(c, origin))
        .join("")
        .trim();
      lines.push(`${"  ".repeat(depth)}${marker} ${own}`);
      Array.from(li.children)
        .filter((c) => c.tagName === "UL" || c.tagName === "OL")
        .forEach((sub) => lines.push(...block(sub, origin, depth + 1)));
    });
    return [lines.join("\n")];
  }
  if (tag === "PRE") {
    const lang = node.closest<HTMLElement>("[data-lang]")?.dataset.lang ?? "";
    return ["```" + lang + "\n" + (node.textContent ?? "").replace(/\s+$/, "") + "\n```"];
  }
  if (tag === "TABLE") {
    const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.children).map((c) => cell(c, origin)),
    );
    if (rows.length === 0) return [];
    const [head, ...body] = rows;
    const line = (r: string[]) => `| ${r.join(" | ")} |`;
    return [[line(head), line(head.map(() => "---")), ...body.map(line)].join("\n")];
  }
  if (node.classList.contains("callout")) {
    return [children().join("\n\n").split("\n").map((l) => "> " + l).join("\n")];
  }
  if (node.classList.contains("code-title")) return [`**${inline(node, origin).trim()}**`];
  return children();
}

/** [article] as Markdown, with a source line so the reader knows where it came from. */
export function articleToMarkdown(article: HTMLElement, url: string): string {
  const origin = new URL(url).origin;
  const body = block(article, origin).join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  return `${body}\n\nSource: ${url}\n`;
}
