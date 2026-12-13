import type { Metadata } from "next";
import { C, Callout, Code, H2, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Developer quickstart" };

export default function QuickstartPage() {
  return (
    <Page
      eyebrow="Developers"
      title="Quickstart"
      lead="Install the workspace, build the program and its IDL, run the tests, and initialize the protocol on devnet."
    >
      <H2 id="requirements">Requirements</H2>
      <ul>
        <li>Node.js and pnpm (the repo is a pnpm workspace).</li>
        <li>Rust and the Solana toolchain.</li>
        <li>
          Anchor CLI <C>0.30.1</C> (from <C>Anchor.toml</C>).
        </li>
      </ul>

      <H2 id="install">Install</H2>
      <Code
        lang="shell"
        code={`
cp .env.example .env   # fill in your own values; never commit .env
pnpm install
`}
      />

      <H2 id="build">Build the program and IDL</H2>
      <Code
        lang="shell"
        code={`
anchor build --no-idl
RUSTUP_TOOLCHAIN=nightly-2025-02-03 anchor idl build -p intent_vault \\
  -o target/idl/intent_vault.json -t target/types/intent_vault.ts
`}
      />
      <p>
        The keeper, the devnet script, and the tests import <C>target/idl/intent_vault.json</C> and{" "}
        <C>target/types/intent_vault.ts</C>, so build the IDL before running them. The root{" "}
        <C>package.json</C> also has <C>pnpm build:program</C> (<C>anchor build</C>).
      </p>

      <H2 id="test">Test</H2>
      <Code
        lang="shell"
        code={`
cargo test -p intent_vault          # Rust unit tests (asset ids, confirmation counting, V1 message layout, attester rotation)
anchor test --skip-build            # localnet suite: every tests/*.ts file
`}
      />
      <p>
        <C>anchor test</C> runs <C>ts-mocha</C> on <C>tests/**/*.ts</C> as set in <C>Anchor.toml</C>.
        <C>[test] upgradeable = true</C> loads the program with the provider wallet as upgrade
        authority, which <C>initialize_protocol_v0</C> requires. Lint and format checks: <C>pnpm lint:rust</C> and <C>pnpm fmt:rust</C>.
      </p>

      <H2 id="devnet">Deploy and initialize on devnet</H2>
      <Code
        lang="shell"
        code={`
anchor deploy --provider.cluster devnet
set -a && source .env && set +a
npx tsx scripts/devnet-init.ts
`}
      />
      <p>
        <C>scripts/devnet-init.ts</C> calls <C>initialize_protocol_v0</C> once. It reads these env vars,
        all required, with no fallbacks:
      </p>
      <Table
        head={["Env var", "Use"]}
        rows={[
          [<C key="e">SOLANA_RPC_URL</C>, "Devnet RPC. The script refuses a URL without \"devnet\" in it."],
          [
            <C key="e">AUTHORITY_KEYPAIR_PATH</C>,
            "Keypair file of the protocol authority and rent payer. Must be the program's upgrade authority",
          ],
          [
            <C key="e">ATTESTER_KEYPAIR_PATH</C>,
            "A dedicated keypair file; only its public key is stored as attester. The script refuses a key equal to the authority or the upgrade authority",
          ],
          [<C key="e">PROTOCOL_TREASURY_OWNER</C>, "Base58 owner of the treasury token accounts"],
        ]}
      />
      <p>It passes these args:</p>
      <Table
        head={["Arg", "Value"]}
        rows={[
          [<C key="a">protocol_fee_bps</C>, "25"],
          [<C key="a">keeper_fee_bps</C>, "10"],
          [<C key="a">max_attestation_age_secs</C>, "30"],
        ]}
      />
      <p>
        The script checks that the program account is executable and that the authority key is the
        program&apos;s upgrade authority, and that the attester is neither of them, before it sends
        anything. If the config already exists, it
        prints <C>already_initialized</C> only when the stored authority and attester equal the ones from
        the env; any difference is an error, except an attester difference with{" "}
        <C>--rotate-attester</C>: the first run proposes the new attester (<C>propose_attester_v0</C>)
        and prints the eta, one hour later; a run before the eta prints the seconds left; a run after
        it applies the rotation (<C>apply_attester_v0</C>). It prints only public keys and the
        transaction signature.
      </p>

      <Callout title="Keys">
        <p>
          Keypair paths and the CoinGecko key come from your local <C>.env</C>. Only{" "}
          <C>.env.example</C> belongs in git.
        </p>
      </Callout>

      <H2 id="try">Try the off-chain tools</H2>
      <Code
        lang="shell"
        code={`
set -a && source .env && set +a
npx tsx packages/attester/src/cli.ts cg:nvidia-xstock
npx tsx packages/mcp-agent/src/cli.ts "If NVDAx drops below \\$160, spend up to 300 USDC on this PSA 10 Charizard slab"
npx tsx packages/keeper/src/cli.ts scan
`}
      />
      <p>
        <C>npx tsx</C> uses the copy installed with <C>packages/mcp-agent</C>. See{" "}
        <a href="/developers/attester-keeper">attester and keeper</a> for the env vars each one needs.
      </p>
    </Page>
  );
}
