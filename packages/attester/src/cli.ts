import { Keypair } from "@solana/web3.js";
import {
  CoinGeckoAttesterClient,
  loadCoinGeckoConfigFromEnv,
  signSnapshotForIntent,
} from "./index";

async function main() {
  // Accepts a canonical asset id (`sol:<mint>` / `cg:<id>`) or a bare Solana mint.
  const arg = process.argv[2] || "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"; // BONK
  const target = arg.includes(":") ? arg : `sol:${arg}`;
  const client = new CoinGeckoAttesterClient(loadCoinGeckoConfigFromEnv());

  const snapshot = await client.fetchSnapshotByAssetId(target);

  const demoAttester = Keypair.generate();
  const demoIntent = Keypair.generate().publicKey;
  const bundle = signSnapshotForIntent(demoAttester, demoIntent, snapshot);

  console.log(
    JSON.stringify(
      {
        assetId: snapshot.assetId,
        symbol: snapshot.symbol,
        name: snapshot.name,
        priceUsd: snapshot.priceUsd,
        priceE8: bundle.attestation.priceE8.toString(),
        poolLiquidityUsd: snapshot.poolLiquidityUsd,
        poolLiquidityUsdE2: bundle.attestation.poolLiquidityUsdE2.toString(),
        top10HolderBps: snapshot.top10HolderBps,
        mintAuthorityActive: snapshot.mintAuthorityActive,
        freezeAuthorityActive: snapshot.freezeAuthorityActive,
        gtScore: snapshot.gtScore,
        ed25519InstructionBytes: bundle.ed25519Instruction.data.length,
        attesterPubkey: demoAttester.publicKey.toBase58(),
        intentPubkey: demoIntent.toBase58(),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
