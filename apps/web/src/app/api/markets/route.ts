import { NextResponse } from "next/server";
import {
  CoinGeckoAttesterClient,
  loadCoinGeckoConfigFromEnv,
} from "@basement-protocol/attester";
import { KNOWN_ASSETS } from "@basement-protocol/mcp-agent";

export const runtime = "nodejs";

export async function GET() {
  try {
    const client = new CoinGeckoAttesterClient(loadCoinGeckoConfigFromEnv());
    const results = await Promise.all(
      KNOWN_ASSETS.map(async (asset) => {
        try {
          const snap = await client.fetchSnapshotByAssetId(asset.assetId);
          return {
            symbol: asset.symbol,
            label: asset.label,
            category: asset.category,
            assetId: snap.assetId,
            priceUsd: snap.priceUsd,
            poolLiquidityUsd: snap.poolLiquidityUsd,
            volume24hUsd: snap.volume24hUsd,
            top10HolderBps: snap.top10HolderBps,
            mintAuthorityActive: snap.mintAuthorityActive,
            freezeAuthorityActive: snap.freezeAuthorityActive,
            gtScore: snap.gtScore,
            observedAtSecs: snap.observedAtSecs,
            sourceUpdatedAtSecs: snap.sourceUpdatedAtSecs,
          };
        } catch (err: unknown) {
          return {
            symbol: asset.symbol,
            label: asset.label,
            category: asset.category,
            assetId: asset.assetId,
            error: err instanceof Error ? err.message : "Unavailable",
          };
        }
      })
    );

    return NextResponse.json({
      markets: results,
      attribution: "Market & onchain security data powered by CoinGecko API",
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
