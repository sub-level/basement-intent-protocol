"use client";

import React, { useEffect, useState } from "react";
import { ArrowsClockwiseIcon, ChartLineUpIcon } from "@phosphor-icons/react";

interface MarketRow {
  symbol: string;
  label: string;
  category: string;
  priceUsd?: number;
  poolLiquidityUsd?: number;
  top10HolderBps?: number;
  mintAuthorityActive?: boolean;
  freezeAuthorityActive?: boolean;
  error?: string;
}

export function LiveMarketsPanel() {
  const [markets, setMarkets] = useState<MarketRow[]>([]);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    setLoading(true);
    try {
      const res = await fetch("/api/markets");
      const data = (await res.json()) as { markets?: MarketRow[] };
      setMarkets(data.markets ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <section
      style={{
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 16,
        padding: 20,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 14,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <ChartLineUpIcon weight="bold" size={20} color="#34c759" />
          <h2 style={{ fontSize: 18, fontWeight: 700 }}>
            Live CoinGecko Long-Tail &amp; RWA Oracle Feed
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          style={{
            background: "var(--surface-elevated)",
            color: "var(--text)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            padding: "6px 10px",
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <ArrowsClockwiseIcon weight="bold" size={14} />
          {loading ? "Loading..." : "Refresh"}
        </button>
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ color: "var(--muted)", textAlign: "left" }}>
              <th style={{ padding: "8px 6px" }}>Asset</th>
              <th style={{ padding: "8px 6px" }}>Live Price</th>
              <th style={{ padding: "8px 6px" }}>Pool Liquidity / 24h Vol</th>
              <th style={{ padding: "8px 6px" }}>Top-10 Holders</th>
              <th style={{ padding: "8px 6px" }}>Mint / Freeze Auth</th>
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => (
              <tr
                key={m.symbol}
                style={{ borderTop: "1px solid var(--border)" }}
              >
                <td style={{ padding: "10px 6px", fontWeight: 600 }}>
                  {m.symbol}{" "}
                  <span style={{ color: "var(--muted)", fontWeight: 400 }}>
                    {m.label}
                  </span>
                </td>
                <td style={{ padding: "10px 6px" }}>
                  {m.priceUsd !== undefined
                    ? `$${m.priceUsd.toLocaleString("en-US", { maximumSignificantDigits: 6 })}`
                    : m.error ?? "—"}
                </td>
                <td style={{ padding: "10px 6px" }}>
                  {m.poolLiquidityUsd !== undefined
                    ? `$${Math.round(m.poolLiquidityUsd).toLocaleString()}`
                    : "—"}
                </td>
                <td style={{ padding: "10px 6px" }}>
                  {m.top10HolderBps !== undefined
                    ? `${(m.top10HolderBps / 100).toFixed(2)}%`
                    : "—"}
                </td>
                <td style={{ padding: "10px 6px" }}>
                  {m.mintAuthorityActive === undefined ? (
                    "—"
                  ) : m.mintAuthorityActive || m.freezeAuthorityActive ? (
                    <span style={{ color: "var(--red)", fontWeight: 600 }}>
                      Active (Flagged)
                    </span>
                  ) : (
                    <span style={{ color: "var(--green)", fontWeight: 600 }}>
                      Revoked
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 10 }}>
        Live prices, DEX pool reserves, and Solana token security powered by CoinGecko API.
      </div>
    </section>
  );
}
