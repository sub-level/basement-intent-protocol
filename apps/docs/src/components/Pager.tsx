"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ALL_PAGES } from "@/lib/nav";

export function Pager() {
  const pathname = usePathname() ?? "/";
  const index = ALL_PAGES.findIndex((page) => page.href === pathname);
  if (index === -1) return null;
  const prev = index > 0 ? ALL_PAGES[index - 1] : undefined;
  const next = index < ALL_PAGES.length - 1 ? ALL_PAGES[index + 1] : undefined;

  return (
    <nav className="pager" aria-label="Pages" data-copy-skip>
      {prev ? (
        <Link href={prev.href} className="pager-link">
          <span className="pager-label">Previous</span>
          <span className="pager-title">{prev.title}</span>
        </Link>
      ) : null}
      {next ? (
        <Link href={next.href} className="pager-link pager-next">
          <span className="pager-label">Next</span>
          <span className="pager-title">{next.title}</span>
        </Link>
      ) : null}
    </nav>
  );
}
