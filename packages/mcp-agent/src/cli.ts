import {
  CoinGeckoAttesterClient,
  loadCoinGeckoConfigFromEnv,
} from "@basement-protocol/attester";
import { buildGroundedIntentProposal, EXAMPLE_PROMPTS } from "./index";

async function main() {
  const prompt = process.argv.slice(2).join(" ") || EXAMPLE_PROMPTS[0];

  const client = new CoinGeckoAttesterClient(loadCoinGeckoConfigFromEnv());
  const proposal = await buildGroundedIntentProposal(client, prompt);
  console.log(JSON.stringify(proposal, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
