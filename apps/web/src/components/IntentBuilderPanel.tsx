"use client";

import React, { useState } from "react";
import {
  CheckCircleIcon,
  LightningIcon,
  ShieldWarningIcon,
  SparkleIcon,
} from "@phosphor-icons/react";
import { Sparkline } from "./Sparkline";

const PRESET_PROMPTS = [
  "If BONK drops below $0.000003 with $500k liquidity, spend up to $80 USDC to buy this vaulted PSA 10 Pikachu slab",
  "If SOL drops below $175 with $1M liquidity, spend up to $250 USDC to buy this vaulted PSA 10 Charizard slab",
  "If PAXG hits $3500, spend up to $150 USDC to buy this vaulted PSA 10 slab",
  "If CARDS drops below $0.05 with $250k liquidity, spend up to $50 USDC to buy a mystery pack",
];

interface ProposalResponse {
  rule: {
    asset: { symbol: string; label: string; assetId: string };
    condition: "priceAtOrBelow" | "priceAtOrAbove";
    targetPriceUsd: number;
    maxSpendUsdc: number;
    minPoolLiquidityUsd: number;
    targetDescription: string;
    requiredConfirmations: number;
    confirmationCooldownSecs: number;
  };
  liveSnapshot: {
    priceUsd: number;
    poolLiquidityUsd: number;
    top10HolderBps: number;
    mintAuthorityActive: boolean;
    freezeAuthorityActive: boolean;
  };
  history30d: {
    minPriceUsd: number;
    maxPriceUsd: number;
    drawdownFromHighPct: number;
    points: Array<{ ts: number; price: number }>;
  } | null;
  safetyFindings: Array<{
    code: string;
    status: "pass" | "warn" | "block";
    message: string;
  }>;
  wouldTriggerNow: boolean;
  historicalHits30d: number;
  onchainArgs: {
    assetId: string;
    assetIdHashHex: string;
    targetPriceE8: string;
    minPoolLiquidityUsdE2: string;
    maxTop10HolderBps: number;
    maxSpendBaseUnits: string;
    requiredConfirmations: number;
    confirmationCooldownSecs: number;
  };
  attribution: string;
  error?: string;
}

export function IntentBuilderPanel() {
  const [prompt, setPrompt] = useState(PRESET_PROMPTS[0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [proposal, setProposal] = useState<ProposalResponse | null>(null);

  async function handleAnalyze(overridePrompt?: string) {
    const activePrompt = overridePrompt ?? prompt;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/propose", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: activePrompt }),
      });
      const data = (await res.json()) as ProposalResponse;
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to build proposal");
      }
      setProposal(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section
      style={{
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 16,
        padding: 20,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <SparkleIcon weight="bold" size={20} color="#34c759" />
        <h2 style={{ fontSize: 18, fontWeight: 700 }}>
          Plain-English Intent Builder (CoinGecko Grounded)
        </h2>
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        {PRESET_PROMPTS.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => {
              setPrompt(preset);
              void handleAnalyze(preset);
            }}
            style={{
              background: "var(--surface-elevated)",
              color: "var(--muted)",
              border: "1px solid var(--border)",
              borderRadius: 999,
              padding: "6px 12px",
              fontSize: 12,
            }}
          >
            {preset.slice(0, 44)}...
          </button>
        ))}
      </div>

      <div style={{ display: "flex", gap: 10, marginBottom: 16 }}>
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe your market-gated Solana intent..."
          style={{
            flex: 1,
            background: "#121212",
            border: "1px solid var(--border)",
            borderRadius: 10,
            padding: "12px 14px",
            fontSize: 14,
          }}
        />
        <button
          type="button"
          disabled={loading}
          onClick={() => void handleAnalyze()}
          style={{
            background: "#ffffff",
            color: "#121212",
            border: "none",
            borderRadius: 10,
            padding: "0 18px",
            fontWeight: 700,
            fontSize: 14,
            display: "flex",
            alignItems: "center",
            gap: 6,
            opacity: loading ? 0.6 : 1,
          }}
        >
          <LightningIcon weight="bold" size={16} />
          {loading ? "Checking CoinGecko..." : "Ground & Compile"}
        </button>
      </div>

      {error && (
        <div
          style={{
            color: "var(--red)",
            background: "rgba(255,69,58,0.12)",
            borderRadius: 10,
            padding: 12,
            fontSize: 13,
            marginBottom: 12,
          }}
        >
          {error}
        </div>
      )}

      {proposal && (
        <div style={{ display: "grid", gap: 16 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
              gap: 10,
            }}
          >
            <StatCard
              label="Trigger Asset"
              value={`${proposal.rule.asset.symbol} (${proposal.rule.condition === "priceAtOrBelow" ? "<=" : ">="} $${proposal.rule.targetPriceUsd})`}
            />
            <StatCard
              label="Live CoinGecko Price"
              value={`$${proposal.liveSnapshot.priceUsd.toLocaleString("en-US", { maximumSignificantDigits: 6 })}`}
            />
            <StatCard
              label="Hard Spend Ceiling"
              value={`$${proposal.rule.maxSpendUsdc} USDC`}
            />
            <StatCard
              label="Status Right Now"
              value={proposal.wouldTriggerNow ? "Condition Met" : "Watching"}
              accent={proposal.wouldTriggerNow ? "#34c759" : "#ff9f0a"}
            />
          </div>

          {proposal.history30d && (
            <div
              style={{
                background: "#121212",
                border: "1px solid var(--border)",
                borderRadius: 12,
                padding: 14,
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 12,
                  color: "var(--muted)",
                  marginBottom: 8,
                }}
              >
                <span>
                  30d Range: $
                  {proposal.history30d.minPriceUsd.toLocaleString("en-US", {
                    maximumSignificantDigits: 5,
                  })}{" "}
                  – $
                  {proposal.history30d.maxPriceUsd.toLocaleString("en-US", {
                    maximumSignificantDigits: 5,
                  })}
                </span>
                <span>
                  Drawdown from 30d high: -{proposal.history30d.drawdownFromHighPct}%
                </span>
                <span>Target crossed in 30d: {proposal.historicalHits30d} ticks</span>
              </div>
              <Sparkline
                points={proposal.history30d.points}
                targetPrice={proposal.rule.targetPriceUsd}
              />
            </div>
          )}

          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              Onchain Pre-Flight Safety Findings
            </div>
            {proposal.safetyFindings.map((f) => (
              <div
                key={f.code}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  background: "#121212",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                  padding: "8px 12px",
                  fontSize: 13,
                }}
              >
                {f.status === "pass" ? (
                  <CheckCircleIcon weight="bold" size={16} color="#34c759" />
                ) : (
                  <ShieldWarningIcon weight="bold" size={16} color="#ff453a" />
                )}
                <span>{f.message}</span>
              </div>
            ))}
          </div>

          <div
            style={{
              background: "#121212",
              border: "1px solid var(--border)",
              borderRadius: 12,
              padding: 14,
            }}
          >
            <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>
              Compiled Solana `create_intent_v0` PDA Payload ({proposal.rule.targetDescription})
            </div>
            <pre
              style={{
                fontSize: 12,
                color: "#d6d6d6",
                overflowX: "auto",
              }}
            >
              {JSON.stringify(proposal.onchainArgs, null, 2)}
            </pre>
            <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 8 }}>
              {proposal.attribution}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function StatCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: string;
  accent?: string;
}) {
  return (
    <div
      style={{
        background: "#121212",
        border: "1px solid var(--border)",
        borderRadius: 12,
        padding: 12,
      }}
    >
      <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 4 }}>
        {label}
      </div>
      <div style={{ fontSize: 15, fontWeight: 700, color: accent ?? "var(--text)" }}>
        {value}
      </div>
    </div>
  );
}
