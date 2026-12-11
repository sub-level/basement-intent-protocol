import { NextRequest, NextResponse } from "next/server";
import {
  CoinGeckoAttesterClient,
  loadCoinGeckoConfigFromEnv,
} from "@basement-protocol/attester";
import { buildGroundedIntentProposal } from "@basement-protocol/mcp-agent";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { prompt?: string };
    const prompt = body.prompt?.trim();
    if (!prompt || prompt.length < 5 || prompt.length > 500) {
      return NextResponse.json(
        { error: "Prompt must be between 5 and 500 characters." },
        { status: 400 }
      );
    }

    const client = new CoinGeckoAttesterClient(loadCoinGeckoConfigFromEnv());
    const proposal = await buildGroundedIntentProposal(client, prompt);

    return NextResponse.json({
      ...proposal,
      liveSnapshot: {
        ...proposal.liveSnapshot,
        priceE8: proposal.liveSnapshot.priceE8.toString(),
        poolLiquidityUsdE2: proposal.liveSnapshot.poolLiquidityUsdE2.toString(),
      },
      attribution: "Data powered by CoinGecko API",
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
