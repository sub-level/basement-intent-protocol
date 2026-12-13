import { NAV } from "@/lib/nav";

export const dynamic = "force-static";

/** llms.txt: what this site is and where each page is, for LLMs and agents. */
export function GET() {
  const lines = [
    "# Basement Intent Protocol",
    "",
    "> A Solana program for conditional buys: tokens are either held in escrow or stay in the owner's wallet under a capped approval, and are only paid out when signed CoinGecko market data says the owner's condition happened. Devnet beta.",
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
