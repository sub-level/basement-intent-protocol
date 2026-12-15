import { Button, C, Card, Cards, H2, Page } from "@/components/ui";

export default function OverviewPage() {
  return (
    <Page
      eyebrow="Docs"
      title="Basement Intent Protocol"
      lead="A Solana program for conditional buys where your tokens stay in your wallet behind a capped approval and only move when signed CoinGecko market data confirms your condition."
    >
      <div className="buttons">
        <Button href="/docs/how-it-works" variant="orange">
          How an intent works
        </Button>
        <Button href="/developers">Developer quickstart</Button>
      </div>

      <video
        controls
        playsInline
        preload="metadata"
        poster="/video/basement-intent-protocol.jpg"
        src="/video/basement-intent-protocol.mp4"
        aria-label="Basement Intent Protocol explainer, 2 minutes 43 seconds"
        style={{ width: "100%", aspectRatio: "16 / 9", borderRadius: 16, background: "#000", marginTop: 24 }}
      />

      <H2 id="what">What it is</H2>
      <p>
        An intent is a rule like &quot;if NVDAx drops below $160, pay up to 300 USDC to this
        seller&quot;. You write the rule once. The program <C>intent_vault</C> stores it in an account on
        Solana and approves a per-owner spender PDA on your token account (any SPL or Token-2022 mint)
        for your open orders. Your tokens stay in your wallet until the order fires — nothing is locked
        in escrow.
      </p>
      <p>
        A keeper watches the market on CoinGecko. When the price meets your rule, it submits a market
        reading signed by the protocol&apos;s attester key. The program checks the signature, the age of
        the reading, and every limit you set. After enough readings pass, the keeper settles: the
        program moves up to your cap straight from your wallet to the destination, takes fees, and
        closes the intent account.
      </p>

      <H2 id="problem">The problem it solves</H2>
      <p>
        Wallet spending limits check who is spending and how much. They do not see the market. If an AI
        agent misreads a prompt or is tricked, a static limit still lets it spend inside the cap: on a
        thin pool, on a token whose mint authority is still live, or when the price condition never
        happened.
      </p>
      <p>
        This protocol moves the market check onchain. The program itself rejects a payout unless a
        signed, fresh reading shows the trigger price was met, and, for Solana tokens, that pool
        liquidity, holder concentration, and mint and freeze authority meet the limits stored in the
        intent.
      </p>

      <H2 id="start">Where to go next</H2>
      <Cards>
        <Card href="/docs/how-it-works" title="How an intent works">
          Create, approve, ticks, confirmations, execute, revoke, and expiry.
        </Card>
        <Card href="/docs/guardrails" title="Guardrails">
          Every check the program runs before it records a reading or pays out.
        </Card>
        <Card href="/docs/assets" title="Supported assets">
          Any Solana mint with <C>sol:</C> or any CoinGecko coin with <C>cg:</C>.
        </Card>
        <Card href="/docs/safety" title="Safety model">
          What the program enforces, and what it does not protect against.
        </Card>
        <Card href="/developers/instructions" title="Program instructions">
          All seventeen instructions with their accounts and args.
        </Card>
        <Card href="/developers/sdk" title="SDK">
          Build <C>create_delegated_intent_v0</C> without Anchor, derive PDAs, sign attestations.
        </Card>
      </Cards>
    </Page>
  );
}
