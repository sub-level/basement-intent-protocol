"use client";

import React, { useState } from "react";
import { ShieldCheckIcon, WarningOctagonIcon } from "@phosphor-icons/react";

interface AttackCase {
  id: string;
  label: string;
  scenario: string;
  errorCode: string;
  enforcedIn: string;
}

const ATTACK_CASES: AttackCase[] = [
  {
    id: "zero-price",
    label: "CoinGecko Returns $0",
    scenario: "Oracle feed glitches and submits price_e8 = 0 to trigger a dip buy.",
    errorCode: "IntentError::ZeroPrice",
    enforcedIn: "record_tick_v1.rs — require_gt!(attestation.price_e8, 0)",
  },
  {
    id: "thin-pool",
    label: "Thin-Liquidity Rug ($10k Pool)",
    scenario: "Prompt-injected agent tries to execute on a token with $10k pool depth (< $250k min).",
    errorCode: "IntentError::InsufficientConfirmations",
    enforcedIn:
      "record_tick_v1.rs — pool_liquidity_usd_e2 < min_pool_liquidity_usd_e2 is a miss (IntentTickMissedV0, confirmations reset to 0), so execute_intent_v0 fails",
  },
  {
    id: "mint-auth",
    label: "Live Mint Authority Token",
    scenario: "Agent attempts to buy a Solana memecoin whose deployer can still mint infinite supply.",
    errorCode: "IntentError::InsufficientConfirmations",
    enforcedIn:
      "record_tick_v1.rs — FLAG_MINT_AUTHORITY_ACTIVE is a miss (IntentTickMissedV0, confirmations reset to 0), so execute_intent_v0 fails",
  },
  {
    id: "stale",
    label: "Stale Proof (60s Old)",
    scenario: "Keeper tries to replay an old CoinGecko attestation past the 30s freshness window.",
    errorCode: "IntentError::StaleAttestation",
    enforcedIn: "record_tick_v1.rs — age_secs <= max_attestation_age_secs",
  },
  {
    id: "single-tick",
    label: "1-Second Flash Glitch",
    scenario: "Keeper calls execute_intent_v0 after only 1 tick when 2 spaced confirmations are required.",
    errorCode: "IntentError::InsufficientConfirmations",
    enforcedIn: "execute_intent_v0.rs — confirmations >= required_confirmations",
  },
  {
    id: "overspend",
    label: "Agent Overspend ($100.01 > $100)",
    scenario: "Compromised agent attempts to pull 100.000001 USDC from a 100 USDC intent escrow.",
    errorCode: "IntentError::ExceedsMaxSpend",
    enforcedIn: "execute_intent_v0.rs — max_spend_amount >= spend_amount",
  },
];

export function GuardrailTesterPanel() {
  const [selected, setSelected] = useState<AttackCase>(ATTACK_CASES[0]);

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
        <ShieldCheckIcon weight="bold" size={20} color="#ff9f0a" />
        <h2 style={{ fontSize: 18, fontWeight: 700 }}>
          Onchain Guardrails (Verified by Anchor Test Suite)
        </h2>
      </div>
      <p style={{ fontSize: 13, color: "var(--muted)", marginBottom: 14 }}>
        Click any failure mode to inspect the exact Solana Anchor error enforced onchain —
        even if the AI agent hallucinates or gets prompt-injected.
      </p>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {ATTACK_CASES.map((c) => {
          const active = c.id === selected.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelected(c)}
              style={{
                background: active ? "rgba(255,69,58,0.16)" : "var(--surface-elevated)",
                color: active ? "#ff453a" : "var(--text)",
                border: active
                  ? "1px solid rgba(255,69,58,0.5)"
                  : "1px solid var(--border)",
                borderRadius: 10,
                padding: "8px 12px",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              {c.label}
            </button>
          );
        })}
      </div>

      <div
        style={{
          background: "#121212",
          border: "1px solid rgba(255,69,58,0.3)",
          borderRadius: 12,
          padding: 16,
          display: "grid",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--red)", fontWeight: 700 }}>
          <WarningOctagonIcon weight="bold" size={18} />
          <span>BLOCKED ONCHAIN — {selected.errorCode}</span>
        </div>
        <div style={{ fontSize: 13 }}>{selected.scenario}</div>
        <code style={{ fontSize: 12, color: "var(--muted)" }}>
          {selected.enforcedIn}
        </code>
      </div>
    </section>
  );
}
