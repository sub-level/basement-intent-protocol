import { NAV } from "@/lib/nav";

export const dynamic = "force-static";

/** llms.txt: what this site is and where each page is, for LLMs and agents. */
export function GET() {
  const lines = [
    "# Basement Intent Protocol",
    "",
    "> A Solana program for conditional buys: your tokens stay in your wallet behind a capped approval (with an optional escrow mode) and only move when signed CoinGecko market data confirms your condition. Devnet beta.",
    "",
    ...NAV.flatMap((group) => [
      `## ${group.title}`,
      "",
      ...group.items.map((item) => `- [${item.title}](${item.href})`),
      "",
    ]),
  ];
  return new Response(lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
}
