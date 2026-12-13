import Link from "next/link";
import type { ReactNode } from "react";
import { highlight, type LanguageName } from "sugar-high";
import { CopyPage } from "./CopyPage";
import { Pager } from "./Pager";

/** Inline code. */
export function C({ children }: { children: ReactNode }) {
  return <code className="ic">{children}</code>;
}

export function Page({
  eyebrow,
  title,
  lead,
  children,
}: {
  eyebrow: string;
  title: string;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className="article">
      <div className="article-top">
        <p className="eyebrow">{eyebrow}</p>
        <CopyPage />
      </div>
      <h1>{title}</h1>
      {lead ? <p className="lead">{lead}</p> : null}
      {children}
      <Pager />
    </article>
  );
}

export function H2({ id, children }: { id: string; children: ReactNode }) {
  return <h2 id={id}>{children}</h2>;
}

export function H3({ id, children }: { id?: string; children: ReactNode }) {
  return <h3 id={id}>{children}</h3>;
}

/** Highlighted code block, rendered on the server. */
export function Code({
  code,
  lang = "typescript",
  title,
}: {
  code: string;
  lang?: LanguageName;
  title?: string;
}) {
  const html = highlight(code.replace(/^\n+|\s+$/g, ""), { lang });
  return (
    <div className="code" data-lang={lang}>
      {title ? <div className="code-title">{title}</div> : null}
      <pre>
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}

/** A data table that scrolls sideways on a phone instead of the page. */
export function Table({
  head,
  rows,
  wrap = false,
}: {
  head: readonly string[];
  rows: readonly (readonly ReactNode[])[];
  wrap?: boolean;
}) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            {head.map((label) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className={wrap ? "wrap" : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Callout({
  title,
  tone = "brand",
  children,
}: {
  title?: string;
  tone?: "brand" | "neutral";
  children: ReactNode;
}) {
  return (
    <div className={tone === "neutral" ? "callout neutral" : "callout"}>
      {title ? <p className="callout-title">{title}</p> : null}
      {children}
    </div>
  );
}

export function Cards({ children }: { children: ReactNode }) {
  return <div className="cards">{children}</div>;
}

export function Card({ href, title, children }: { href?: string; title: string; children: ReactNode }) {
  const body = (
    <>
      <p className="card-title">{title}</p>
      <p className="card-body">{children}</p>
    </>
  );
  return href ? (
    <Link href={href} className="card">
      {body}
    </Link>
  ) : (
    <div className="card">{body}</div>
  );
}

export function Steps({ children }: { children: ReactNode }) {
  return <ol className="steps">{children}</ol>;
}

export function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li>
      <span className="step-title">{title}</span>
      {children}
    </li>
  );
}

/** Pill buttons copied from the website's GlossyButton. */
export function Button({
  href,
  variant = "black",
  children,
}: {
  href: string;
  variant?: "black" | "orange";
  children: ReactNode;
}) {
  return (
    <Link href={href} className={`button button-${variant}`}>
      <span style={{ position: "relative" }}>{children}</span>
    </Link>
  );
}
