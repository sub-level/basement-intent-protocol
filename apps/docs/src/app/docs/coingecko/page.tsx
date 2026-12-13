import type { Metadata } from "next";
import { C, H2, Page, Table } from "@/components/ui";
import { COINGECKO_API_URL } from "@/lib/constants";

export const metadata: Metadata = { title: "CoinGecko attribution" };

export default function CoinGeckoPage() {
  return (
    <Page
      eyebrow="Docs"
      title="CoinGecko attribution"
      lead="Market data in this protocol comes from CoinGecko API."
    >
      <p>
        Market prices, historical charts, DEX pool liquidity, and Solana token security data are powered
        by <a href={COINGECKO_API_URL}>CoinGecko API</a>. Any app that shows this data should show this
        attribution too.
      </p>

      <H2 id="endpoints">Endpoints used</H2>
      <Table
        head={["Endpoint", "Used by", "For"]}
        rows={[
          [
            <C key="e">/onchain/networks/solana/tokens/{"{mint}"}?include=top_pools</C>,
            "Attester",
            "sol: price and the reserve of the deepest top pool. It has no price update time, so the attester signs its fetch time as source_updated_at",
          ],
          [
            <C key="e">/onchain/networks/solana/tokens/{"{mint}"}/info</C>,
            "Attester",
            "Mint authority, freeze authority, top 10 holder share",
          ],
          [<C key="e">/simple/price</C>, "Attester", "cg: price in USD and last_updated_at (signed as source_updated_at)"],
          [<C key="e">/search</C>, "Attester client, MCP agent", "Resolve coin and stock names to cg: ids"],
          [
            <C key="e">/onchain/search/pools?network=solana</C>,
            "Attester client, MCP agent",
            "Resolve long tail Solana tokens to sol: mints",
          ],
          [<C key="e">/coins/{"{id}"}/market_chart</C>, "MCP agent", "30 day price history"],
        ]}
      />

      <H2 id="keys">API keys</H2>
      <p>
        The key is read from <C>COINGECKO_API_KEY</C> on the server. Clients fail at startup when it is
        unset. Never put it in client code.
      </p>
    </Page>
  );
}
