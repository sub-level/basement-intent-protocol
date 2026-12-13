export interface NavItem {
  title: string;
  href: string;
}

export interface NavGroup {
  title: string;
  /** Section root, used by the top bar tabs. */
  href: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    title: "Docs",
    href: "/",
    items: [
      { title: "Overview", href: "/" },
      { title: "How an intent works", href: "/docs/how-it-works" },
      { title: "Funding modes", href: "/docs/funding-modes" },
      { title: "Guardrails", href: "/docs/guardrails" },
      { title: "Supported assets", href: "/docs/assets" },
      { title: "Fees", href: "/docs/fees" },
      { title: "Safety model", href: "/docs/safety" },
      { title: "Devnet status", href: "/docs/devnet" },
      { title: "CoinGecko attribution", href: "/docs/coingecko" },
    ],
  },
  {
    title: "Developers",
    href: "/developers",
    items: [
      { title: "Quickstart", href: "/developers" },
      { title: "Program and cluster", href: "/developers/program" },
      { title: "Instructions", href: "/developers/instructions" },
      { title: "Account layouts", href: "/developers/accounts" },
      { title: "Error codes", href: "/developers/errors" },
      { title: "Attestation format", href: "/developers/attestation" },
      { title: "SDK", href: "/developers/sdk" },
      { title: "Attester and keeper", href: "/developers/attester-keeper" },
      { title: "MCP agent", href: "/developers/mcp-agent" },
    ],
  },
];

export const ALL_PAGES: NavItem[] = NAV.flatMap((group) => group.items);

export function groupForPath(pathname: string): NavGroup {
  return pathname.startsWith("/developers") ? NAV[1] : NAV[0];
}
