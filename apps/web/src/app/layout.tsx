import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Basement Intent Protocol — Market-Gated Solana Intents",
  description:
    "Open Solana protocol for non-custodial, market-gated AI agent intents powered by CoinGecko API & MCP.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
