"use client";

import React from "react";

interface SparklineProps {
  points: Array<{ ts: number; price: number }>;
  targetPrice: number;
}

export function Sparkline({ points, targetPrice }: SparklineProps) {
  if (!points || points.length < 2) {
    return null;
  }

  const width = 520;
  const height = 110;
  const pad = 10;

  const prices = points.map((p) => p.price);
  const minVal = Math.min(...prices, targetPrice);
  const maxVal = Math.max(...prices, targetPrice);
  const range = maxVal - minVal || 1;

  const toX = (i: number) =>
    pad + (i / (points.length - 1)) * (width - pad * 2);
  const toY = (v: number) =>
    height - pad - ((v - minVal) / range) * (height - pad * 2);

  const path = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(p.price).toFixed(1)}`)
    .join(" ");

  const targetY = toY(targetPrice);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      style={{ width: "100%", height: "110px", display: "block" }}
      aria-label="30-day CoinGecko price history"
    >
      <line
        x1={pad}
        y1={targetY}
        x2={width - pad}
        y2={targetY}
        stroke="#ff9f0a"
        strokeWidth="1.25"
        strokeDasharray="4 4"
      />
      <path d={path} fill="none" stroke="#34c759" strokeWidth="2" />
    </svg>
  );
}
