import React from "react";
import { IntentBuilderPanel } from "@/components/IntentBuilderPanel";
import { LiveMarketsPanel } from "@/components/LiveMarketsPanel";
import { GuardrailTesterPanel } from "@/components/GuardrailTesterPanel";

export default function HomePage() {
  return (
    <main
      style={{
        maxWidth: 1040,
        margin: "0 auto",
        padding: "36px 20px 64px",
        display: "grid",
        gap: 24,
      }}
    >
      <header style={{ display: "grid", gap: 8 }}>
        <div
          style={{
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "#34c759",
          }}
        >
          Solana Anchor Protocol &middot; Long Tail Hackathon 2026
        </div>
        <h1 style={{ fontSize: 32, fontWeight: 800, letterSpacing: "-0.02em" }}>
          Basement Intent Protocol
        </h1>
        <p style={{ color: "var(--muted)", maxWidth: 740, fontSize: 15 }}>
          Non-custodial, market-gated Solana intents connecting CoinGecko&apos;s 51M+
          long-tail tokens, DEX pools, and tokenized RWAs to physical vaulted collectibles
          and autonomous AI agents. Program ID:{" "}
          <code>7zhLiCJDxkFLab2X4sRovEBRhDMnSMU5EYG81aD6e1UQ</code>
        </p>
      </header>

      <IntentBuilderPanel />
      <LiveMarketsPanel />
      <GuardrailTesterPanel />

      <footer
        style={{
          borderTop: "1px solid var(--border)",
          paddingTop: 16,
          fontSize: 12,
          color: "var(--muted)",
          display: "flex",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 8,
        }}
      >
        <span>Basement Intent Protocol &mdash; Open-source Solana Anchor v0</span>
        <span>
          Market, DEX pool, historical &amp; token security data powered by{" "}
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noreferrer"
            style={{ textDecoration: "underline" }}
          >
            CoinGecko API
          </a>
        </span>
      </footer>
    </main>
  );
}
