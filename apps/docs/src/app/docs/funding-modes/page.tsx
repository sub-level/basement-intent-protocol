import type { Metadata } from "next";
import { C, Callout, H2, H3, Page, Table } from "@/components/ui";

export const metadata: Metadata = { title: "Funding modes" };

export default function FundingModesPage() {
  return (
    <Page
      eyebrow="Docs"
      title="Funding modes"
      lead="Basement launches with keep-in-wallet (delegated) mode: your tokens stay in your wallet behind a capped approval until the order fires. The program also supports an optional escrow mode where tokens are locked at create. The rule, the readings, and the confirmations work the same in both."
    >
      <H2 id="compare">Keep-in-wallet (default) and escrow (optional)</H2>
      <Table
        head={["", "Keep-in-wallet (funding_mode 1, default)", "Escrow (funding_mode 0, optional)"]}
        wrap
        rows={[
          ["Create", <C key="d">create_delegated_intent_v0</C>, <C key="c">create_intent_v0</C>],
          [
            "At create",
            "No tokens move. The owner's associated token account (ATA) for the mint must hold max_spend_amount now. It approves the owner's spender PDA for the sum of max_spend_amount over the owner's open delegated orders on that mint",
            "max_spend_amount moves from the owner's token account into an escrow token account owned by the intent",
          ],
          [
            "Fire",
            <C key="d">execute_delegated_intent_v0</C>,
            <C key="c">execute_intent_v0</C>,
          ],
          [
            "Where the payment comes from",
            "The owner's associated token account, signed by the spender PDA; nothing to refund",
            "The escrow; the unspent rest is refunded to the owner",
          ],
          ["Cancel", <C key="d">revoke_delegated_intent_v0</C>, <C key="c">revoke_intent_v0</C>],
          ["After expiry (anyone)", <C key="d">expire_delegated_intent_v0</C>, <C key="c">refund_expired_intent_v0</C>],
          [
            "Can the order fail to fire for lack of funds?",
            "Yes, if the wallet no longer holds the amount (also because another of the owner's orders spent it first), the approval was replaced, or the account is frozen. The intent stays Armed and can fire later",
            "No: the funds are locked in the escrow",
          ],
          [
            "Rent the owner pays",
            "Intent account (returned on close), plus the spender account once per owner and mint (117 bytes, never closed)",
            "Intent account and escrow token account, both returned on close",
          ],
        ]}
      />
      <p>
        <C>record_tick_v1</C>, the freshness and confirmation rules, the destination, and the fees
        fixed on the intent are the same in both modes. Each mode&apos;s instructions refuse the other
        mode&apos;s intents (<C>WrongFundingMode</C>).
      </p>

      <H2 id="signs">What the user signs</H2>
      <H3>Keep-in-wallet (default)</H3>
      <p>
        One transaction with <C>create_delegated_intent_v0</C>. It creates the intent and, inside the
        same instruction, approves the owner&apos;s spender PDA (<C>[&quot;spender&quot;, owner,
        mint]</C>) on the owner&apos;s token account for the total of the owner&apos;s open delegated
        orders on that mint, this one included. Wallets show this as a token approval (delegate) for
        that amount. The first delegated order on a mint also creates the spender account; the owner
        pays its rent once and the program never closes it. Cancelling (
        <C>revoke_delegated_intent_v0</C>) sets the approval to what the remaining orders reserve, or
        clears it when none remain (with the exceptions under{" "}
        <a href="#revoke-approval">Revoke and the approval</a>).
      </p>
      <H3>Escrow (optional)</H3>
      <p>
        One transaction with <C>create_intent_v0</C>. It moves <C>max_spend_amount</C> out of the wallet
        at once. Cancelling (<C>revoke_intent_v0</C>) returns all of it.
      </p>

      <H3 id="ata">The owner&apos;s associated token account</H3>
      <p>
        Keep-in-wallet orders always use the owner&apos;s associated token account (ATA) for the mint
        and its token program. <C>create_delegated_intent_v0</C>, <C>execute_delegated_intent_v0</C> and{" "}
        <C>revoke_delegated_intent_v0</C> reject any other token account of the owner with{" "}
        <C>OwnerTokenAccountNotAta</C>. The approval and the reservations therefore describe one account,
        and a keeper that derives the ATA (as the reference keeper does) always finds the funds. Escrow
        mode still accepts any token account of the owner for the mint.
      </p>

      <H2 id="spender">One spender per owner and mint</H2>
      <p>
        A token account has a single delegate slot. A delegate per order would make a second order
        overwrite the first one&apos;s approval, so all of an owner&apos;s delegated orders on a mint
        share one <C>OwnerSpenderV0</C>. It records <C>reserved_total</C> (the sum of{" "}
        <C>max_spend_amount</C> over the open orders) and <C>open_intents</C>. Create adds to them;
        execute, revoke, and expiry subtract from them.
      </p>
      <p>
        The program signs as the spender only in <C>execute_delegated_intent_v0</C>, for an Armed
        delegated intent whose owner and mint are the spender&apos;s seeds, moving at most that
        intent&apos;s <C>max_spend_amount</C> from that owner&apos;s associated token account to the intent&apos;s
        fixed destination owner and the fee accounts at the intent&apos;s fixed rates.
      </p>

      <H3 id="over-commitment">Orders can add up to more than the balance</H3>
      <p>
        Create checks the balance against that one order&apos;s <C>max_spend_amount</C>, not against the
        orders already open, and nothing is set aside. The owner&apos;s open delegated orders on a mint
        can together reserve more than the wallet holds (for example, three orders of 100 on a wallet of
        100). The approval covers the sum, but the balance covers only some of them. The first order to
        fire wins and spends from the wallet. The others stay Armed, and each one&apos;s execute fails
        with <C>DelegatedFundsUnavailable</C> until the wallet holds its amount again or it expires.
      </p>

      <H2 id="what-can-go-wrong">What can go wrong in keep-in-wallet mode</H2>
      <Table
        head={["Situation", "What happens", "How it recovers"]}
        wrap
        rows={[
          [
            "The wallet holds less than max_spend_amount at create",
            <span key="a">
              Create fails with <C>InsufficientOwnerBalance</C>. Nothing is created.
            </span>,
            "Top up, then create again",
          ],
          [
            "The owner spent or moved the tokens after create",
            <span key="a">
              Execute fails with <C>DelegatedFundsUnavailable</C>. The intent stays Armed.
            </span>,
            "Top up the token account. The next execute succeeds if the order has not expired and the run is still complete",
          ],
          [
            "Another app replaced the approval (set its own delegate) or revoked it",
            <span key="a">
              Execute fails with <C>DelegationMissing</C>. The intent stays Armed.
            </span>,
            <span key="r">
              Re-approve the spender for <C>reserved_total</C> (the SDK&apos;s{" "}
              <C>buildReapproveOwnerSpenderInstruction</C>), or create another delegated order on the
              mint, which sets the approval again
            </span>,
          ],
          [
            "The approval is still ours but below spend_amount",
            <span key="a">
              Execute fails with <C>DelegationMissing</C>. The intent stays Armed.
            </span>,
            "Same as above",
          ],
          [
            "Another of the owner's delegated orders fired first and left too little",
            <span key="a">
              Execute fails with <C>DelegatedFundsUnavailable</C>. The intent stays Armed.
            </span>,
            "Top up, or revoke the orders the wallet can no longer cover",
          ],
          [
            "The owner's token account is frozen (by the mint's freeze authority)",
            <span key="a">
              The token program refuses the transfer, so execute fails. The intent stays Armed. Revoke
              still closes the intent and releases its reservation, but leaves the approval as it is (the
              token program refuses approval changes on a frozen account).
            </span>,
            "Only the freeze authority can thaw the account; until then the order cannot fill",
          ],
          [
            "The order names a token account other than the owner's ATA",
            <span key="a">
              Create, execute and revoke fail with <C>OwnerTokenAccountNotAta</C>.
            </span>,
            "Use the owner's associated token account for the mint",
          ],
          [
            "The order expires unfilled",
            <span key="a">
              Anyone (the reference keeper does it) calls <C>expire_delegated_intent_v0</C>, which closes
              the intent (rent to the owner) and releases its reservation. Works while paused.
            </span>,
            "Nothing to recover: the tokens never left the wallet",
          ],
        ]}
      />
      <p>
        The reference keeper checks the owner&apos;s ATA before it signs anything. When the account is
        missing, frozen, does not approve the spender, or holds too little, it reports{" "}
        <C>underfunded / approval missing</C> with the reason and checks the intent again on every scan
        until it fires or expires. It keeps recording readings (paying their fees) only while the
        balance alone is short and the run is not yet complete, so the order can fire as soon as the
        wallet is topped up. A missing, frozen, or unapproved account gets no readings until fixed.
      </p>

      <H3 id="leftover-allowance">Leftover allowance</H3>
      <p>
        Execute lowers the token allowance by <C>spend_amount</C> but <C>reserved_total</C> by{" "}
        <C>max_spend_amount</C>, and expiry cannot touch the approval without the owner&apos;s
        signature. Either can leave the allowance above <C>reserved_total</C>. This is harmless: the
        spender can only be used by <C>execute_delegated_intent_v0</C> for the owner&apos;s other open
        delegated orders on that mint, each bounded by its own <C>max_spend_amount</C>, destination, and
        fees. When no order is open, no instruction can use it. The owner&apos;s next delegated create
        on the mint, or a revoke that can change the approval (below), sets it back to{" "}
        <C>reserved_total</C>.
      </p>

      <H3 id="revoke-approval">Revoke and the approval</H3>
      <p>
        <C>revoke_delegated_intent_v0</C> always closes the intent and releases its reservation. It then
        sets the approval to the new <C>reserved_total</C> (clears it at 0), except in these cases, where
        it leaves the approval as it is:
      </p>
      <ul>
        <li>
          Another app holds the delegate slot: that app&apos;s approval is not ours to change.
        </li>
        <li>The owner&apos;s token account is frozen: the token program refuses approve and revoke.</li>
        <li>
          Token-2022 CPI Guard is on and other delegated orders stay open: the token program refuses an
          approve made through a program. (With no order left, revoke clears the approval: CPI Guard
          allows a revoke.)
        </li>
      </ul>
      <p>
        When the approval is left above <C>reserved_total</C> this way, the leftover can only serve the
        owner&apos;s other open delegated orders on the mint, as described under{" "}
        <a href="#leftover-allowance">Leftover allowance</a>.
      </p>
      <p>
        Setting the approval to <C>reserved_total</C> can also raise it. If the owner lowered the
        allowance by hand (approving the spender for less than its open orders reserve), revoking one
        order approves the spender again for everything the remaining orders reserve. To keep a lower
        allowance, revoke the orders it should no longer cover, then lower it again.
      </p>

      <H3 id="cpi-guard">Token-2022 CPI Guard</H3>
      <p>
        If the owner&apos;s Token-2022 account has CPI Guard enabled, the token program refuses an
        approve made through a program, so <C>create_delegated_intent_v0</C> fails. It also refuses a
        transfer the owner authorizes through a program, so escrow-mode <C>create_intent_v0</C> fails
        too. The owner must turn CPI Guard off for that account to create either kind of order.
      </p>
      <p>
        Turning CPI Guard on after creating keep-in-wallet orders does not stop them: execute moves
        the tokens as the approved delegate, which CPI Guard allows. Revoke still closes the order and
        releases its reservation. While other orders stay open it cannot lower the approval, so the
        approval stays at its old amount and only serves those orders; revoking the last one clears it.
      </p>

      <H2 id="copy">What the app should tell users</H2>
      <p>Plain-language copy an app can show, matching what the program enforces:</p>
      <ul>
        <li>
          <strong>Choosing escrow:</strong> &quot;Your {"{amount}"} {"{token}"} is set aside now and
          locked until the order fills, you cancel, or it expires. Cancelling or expiry returns it.&quot;
        </li>
        <li>
          <strong>Choosing keep-in-wallet:</strong> &quot;Your {"{token}"} stays in your wallet. You
          approve this protocol to spend up to {"{total}"} {"{token}"} for your open orders. Keep at
          least {"{amount}"} in this wallet, or the order can&apos;t fill.&quot;
        </li>
        <li>
          <strong>Orders above the balance:</strong> &quot;Your open orders on {"{token}"} add up to{" "}
          {"{total}"}, more than the {"{balance}"} in your wallet. Whichever fills first is paid; the
          others wait until your wallet holds enough again.&quot;
        </li>
        <li>
          <strong>Approval warning:</strong> &quot;A wallet can approve only one app at a time for each
          token. If another app asks for an approval on {"{token}"}, your orders here can&apos;t fill
          until you approve again.&quot;
        </li>
        <li>
          <strong>Underfunded order:</strong> &quot;Your order to buy {"{asset}"} triggered but your
          wallet holds less than {"{amount}"} {"{token}"}. Add funds before {"{expiry}"} and it will
          fill on the next check.&quot;
        </li>
        <li>
          <strong>Approval missing:</strong> &quot;Your order can&apos;t fill because the spending
          approval was changed. Approve again to keep it active.&quot;
        </li>
      </ul>

      <H2 id="smart-wallets">Smart wallets</H2>
      <p>
        An intent&apos;s owner can be a program-derived address. The program only requires the owner to
        sign create and revoke, and a smart wallet signs through its own program with a CPI. This is
        tested on a local validator with Squads v4 (the devnet program loaded into the test validator):
        a 1-of-1 multisig whose vault PDA owns the intent creates, revokes, and owns an order that fires,
        in both escrow and keep-in-wallet mode, each step run as a Squads vault transaction. Keepers do
        not need the owner&apos;s signature, so execution is unchanged.
      </p>

      <Callout title="How this relates to Squads" tone="neutral">
        <p>
          Squads controls who can move a wallet&apos;s funds: which members must approve a transaction.
          This protocol controls when an order moves them: only after verified market readings meet the
          rule. They compose. A Squads vault can own an intent, so its members approve the order once,
          and it then fires on the market condition without another multisig vote, paying only the
          intent&apos;s fixed destination and fees.
        </p>
      </Callout>
    </Page>
  );
}
