import type { Metadata } from "next";
import { C, Callout, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Supported assets" };

export default function AssetsPage() {
  return (
    <Page
      eyebrow="Docs"
      title="Supported assets"
      lead="The trigger asset is a text id stored in the intent. There is no registry: any Solana mint or any CoinGecko coin id is accepted if it passes validation."
    >
      <H2 id="prefixes">Two prefixes</H2>
      <Table
        head={["Prefix", "Example", "Priced by", "Market guards"]}
        rows={[
          [
            <C key="p">sol:&lt;base58 mint&gt;</C>,
            <C key="e">sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263</C>,
            "CoinGecko onchain token data, top pools, and token info",
            "Pool liquidity floor, top 10 holder cap, mint and freeze authority",
          ],
          [
            <C key="p">cg:&lt;coin id&gt;</C>,
            <C key="e">cg:nvidia-xstock</C>,
            "CoinGecko /simple/price",
            "None. Guards must be set to neutral values.",
          ],
        ]}
      />
      <p>
        <C>cg:</C> covers coins, tokenized stocks, and commodities that CoinGecko lists, for example{" "}
        <C>cg:bitcoin</C>, <C>cg:pax-gold</C>, and <C>cg:nvidia-xstock</C>.
      </p>

      <H2 id="rules">Validation rules</H2>
      <ul>
        <li>The id is at most 64 bytes.</li>
        <li>
          <C>sol:</C> must be followed by a base58 string that decodes to exactly 32 bytes and is not the
          all-zero key.
        </li>
        <li>
          <C>cg:</C> must be followed by a non-empty id made only of lowercase letters, digits,{" "}
          <C>-</C>, <C>_</C>, and <C>.</C>.
        </li>
        <li>Prefixes are case sensitive. <C>SOL:</C> is rejected.</li>
      </ul>
      <p>
        The program computes <C>asset_id_hash = sha256(asset_id)</C> itself when the intent is created
        and stores both. Every signed reading is bound to that hash, so a reading for one asset cannot
        be used for another.
      </p>

      <H2 id="errors">Errors</H2>
      <Table
        head={["Error", "When"]}
        rows={[
          [<C key="e">EmptyAssetId</C>, "The id is empty"],
          [<C key="e">AssetIdTooLong</C>, "The id is longer than 64 bytes"],
          [<C key="e">UnsupportedAssetIdPrefix</C>, "The id does not start with sol: or cg:"],
          [<C key="e">InvalidSolanaMintAssetId</C>, "Not base58, not 32 bytes, or the all-zero key"],
          [<C key="e">InvalidCoinGeckoAssetId</C>, "Empty coin id or a character outside [a-z0-9-_.]"],
          [<C key="e">CoinAssetGuardsNotNeutral</C>, "A cg: intent sets any market guard"],
        ]}
      />

      <H2 id="neutral">Neutral guards for cg: assets</H2>
      <p>
        <C>/simple/price</C> has no pool, holder, or authority data. A <C>cg:</C> intent must use exactly
        these values or creation fails:
      </p>
      <Table
        head={["Field", "Required value"]}
        rows={[
          [<C key="f">min_pool_liquidity_usd_e2</C>, <C key="v">0</C>],
          [<C key="f">max_top10_holder_bps</C>, <C key="v">10000</C>],
          [<C key="f">reject_mint_authority</C>, <C key="v">false</C>],
          [<C key="f">reject_freeze_authority</C>, <C key="v">false</C>],
        ]}
      />
      <p>
        The attester signs pool liquidity 0, top 10 share 0, and security flags 0 for <C>cg:</C>{" "}
        readings, so the price trigger is the only market check.
      </p>

      <Callout title="Missing data on sol: assets">
        <p>
          If CoinGecko returns no price or no top pool reserve, the attester throws and signs nothing.
          If it returns no authority or holder data, the attester signs the worst case: both
          authorities active and top 10 share 100%. Any intent that checks those fields is then
          rejected.
        </p>
      </Callout>
    </Page>
  );
}
