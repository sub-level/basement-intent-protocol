import { NAV } from "@/lib/nav";

export const dynamic = "force-static";

/** llms.txt: what this site is and where each page is, for LLMs and agents. */
export function GET() {
  const lines = [
    "# Basement Intent Protocol",
    "",
    "> A Solana program that holds tokens in escrow and only pays them out when signed CoinGecko market data says the owner's condition happened. Devnet beta.",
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
