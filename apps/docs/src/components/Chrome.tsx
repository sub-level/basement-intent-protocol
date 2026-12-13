"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { groupForPath, NAV } from "@/lib/nav";

function MenuIcon({ open }: { open: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      {open ? (
        <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      ) : (
        <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      )}
    </svg>
  );
}

/** Top bar, left nav, and the mobile drawer that shares the nav. */
export function Chrome({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  const activeGroup = groupForPath(pathname);

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <header className="header">
        <Link href="/" className="brand" aria-label="Basement Intent Protocol docs home">
          <span className="brand-name">Basement</span>
          <span className="brand-dot" aria-hidden="true" />
          <span className="brand-sub">Intent Protocol</span>
        </Link>
        <div className="header-right">
          <nav className="tabs" aria-label="Sections">
            {NAV.map((group) => (
              <Link
                key={group.href}
                href={group.href}
                className="tab"
                aria-current={group === activeGroup ? "true" : undefined}
              >
                {group.title}
              </Link>
            ))}
          </nav>
          <button
            type="button"
            className="menu-button"
            aria-expanded={open}
            aria-controls="sidebar"
            aria-label={open ? "Close navigation" : "Open navigation"}
            onClick={() => setOpen((value) => !value)}
          >
            <MenuIcon open={open} />
          </button>
        </div>
      </header>
      <div className="frame">
        <aside id="sidebar" className="sidebar" data-open={open} aria-label="Documentation">
          {NAV.map((group) => (
            <div key={group.title} className="nav-group">
              <p className="nav-group-title">{group.title}</p>
              <ul className="nav-list">
                {group.items.map((item) => (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className="nav-link"
                      aria-current={item.href === pathname ? "page" : undefined}
                    >
                      {item.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </aside>
        <div className="scrim" data-open={open} onClick={() => setOpen(false)} aria-hidden="true" />
        <main className="main">{children}</main>
      </div>
    </>
  );
}
