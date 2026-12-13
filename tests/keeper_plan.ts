import { expect } from "chai";

import { Keypair } from "@solana/web3.js";

import {
  confirmationsAfterHit,
  delegatedFundingProblem,
  fundingProblemAllowsTicks,
  planKeeperStep,
  TickRunState,
} from "../packages/keeper/src";

// Pure keeper decisions; no validator needed. Expected values follow `record_tick_v1` /
// `execute_intent_v0`: cooldown 10 s, stale window max(10 * 10, 60) = 100 s, max age 30 s.
describe("keeper step plan", () => {
  const MAX_AGE = 30;
  const run = (over: Partial<TickRunState>): TickRunState => ({
    confirmations: 1,
    requiredConfirmations: 2,
    lastSequence: 1n,
    lastSourceUpdatedAt: 1_000,
    lastCountedTs: 1_000,
    lastAttestationTs: 1_000,
    confirmationCooldownSecs: 10,
    ...over,
  });

  describe("planKeeperStep", () => {
    it("skips a miss when there is no run to reset, and records it otherwise (also on a complete run)", () => {
      expect(planKeeperStep(run({ confirmations: 0 }), "TriggerConditionNotMet", 1_050, 1_050, 1_050, MAX_AGE)).to.deep.equal({
        kind: "skip",
        why: "miss_without_run",
      });
      expect(planKeeperStep(run({}), "TriggerConditionNotMet", 1_050, 1_050, 1_050, MAX_AGE)).to.deep.equal({ kind: "record" });
      expect(planKeeperStep(run({ confirmations: 2 }), "SourceStale", 1_050, 1_050, 1_050, MAX_AGE)).to.deep.equal({
        kind: "record",
      });
    });

    it("skips a same-source hit on an incomplete run, but records it on a complete run (refreshes freshness)", () => {
      expect(planKeeperStep(run({}), null, 1_000, 1_050, 1_050, MAX_AGE)).to.deep.equal({ kind: "skip", why: "same_source" });
      // Complete and stale (last tick 50 s > 30 s ago): recorded so execute can follow in the same tx.
      expect(planKeeperStep(run({ confirmations: 2 }), null, 1_000, 1_050, 1_050, MAX_AGE)).to.deep.equal({ kind: "record" });
    });

    it("waits for the cooldown from the last counted hit, not the last recorded reading", () => {
      // Last counted 1_000, a same-source reading recorded at 1_005: a new source at 1_010 may be recorded.
      expect(planKeeperStep(run({ lastAttestationTs: 1_005 }), null, 1_010, 1_010, 1_010, MAX_AGE)).to.deep.equal({
        kind: "record",
      });
      // 1_009 is inside the cooldown: 1 s left.
      expect(planKeeperStep(run({}), null, 1_009, 1_009, 1_009, MAX_AGE)).to.deep.equal({
        kind: "skip",
        why: "cooldown",
        cooldownLeftSecs: 1,
      });
      // No run in progress: no cooldown.
      expect(planKeeperStep(run({ confirmations: 0 }), null, 1_001, 1_001, 1_001, MAX_AGE)).to.deep.equal({ kind: "record" });
    });

    it("on a complete run inside the cooldown: executes alone while the last tick is fresh, waits once it is stale", () => {
      const complete = run({ confirmations: 2, lastCountedTs: 1_000, lastAttestationTs: 1_000, confirmationCooldownSecs: 60 });
      // now 1_030: last tick age 30 <= 30.
      expect(planKeeperStep(complete, null, 1_030, 1_030, 1_030, MAX_AGE)).to.deep.equal({ kind: "execute" });
      // now 1_031: age 31 > 30, and the new source cannot be recorded until 1_060.
      expect(planKeeperStep(complete, null, 1_031, 1_031, 1_031, MAX_AGE)).to.deep.equal({
        kind: "skip",
        why: "cooldown",
        cooldownLeftSecs: 29,
      });
      // At 1_060 the cooldown has passed: record (and execute in the same transaction).
      expect(planKeeperStep(complete, null, 1_060, 1_060, 1_060, MAX_AGE)).to.deep.equal({ kind: "record" });
    });
  });

  describe("confirmationsAfterHit", () => {
    it("continues on the next sequence with a newer source once the cooldown has passed", () => {
      expect(confirmationsAfterHit(run({}), 2n, 1_010, 1_010)).to.equal(2);
      // Saturates at required.
      expect(confirmationsAfterHit(run({ confirmations: 2 }), 2n, 1_050, 1_050)).to.equal(2);
    });

    it("returns null when the program would reject the hit inside the cooldown", () => {
      expect(confirmationsAfterHit(run({}), 2n, 1_009, 1_009)).to.equal(null);
    });

    it("restarts at 1 past the stale window, measured from the last counted hit", () => {
      // A same-source reading at 1_090 did not move last_counted_ts (1_000): 1_101 - 1_000 = 101 > 100.
      expect(confirmationsAfterHit(run({ lastAttestationTs: 1_090, lastSequence: 2n }), 3n, 1_101, 1_101)).to.equal(1);
      expect(confirmationsAfterHit(run({ lastAttestationTs: 1_090, lastSequence: 2n }), 3n, 1_100, 1_100)).to.equal(2);
    });

    it("keeps the count on a same-source hit and restarts on a sequence gap", () => {
      expect(confirmationsAfterHit(run({ confirmations: 2 }), 2n, 1_000, 1_005)).to.equal(2);
      expect(confirmationsAfterHit(run({ confirmations: 2 }), 3n, 1_000, 1_050)).to.equal(1);
      expect(confirmationsAfterHit(run({ confirmations: 2 }), 3n, 1_050, 1_050)).to.equal(1);
    });

    it("starts a run at 1 with no run in progress; an unchanged source after a miss stays at 0", () => {
      expect(confirmationsAfterHit(run({ confirmations: 0, lastSequence: 3n }), 4n, 1_050, 1_050)).to.equal(1);
      expect(confirmationsAfterHit(run({ confirmations: 0, lastSequence: 3n }), 4n, 1_000, 1_050)).to.equal(0);
    });
  });

  describe("delegatedFundingProblem", () => {
    // Mirrors execute_delegated_intent_v0's checks, in its order: delegate, allowance, balance;
    // a frozen account (refused by the token program) comes first.
    const spender = Keypair.generate().publicKey;
    const otherApp = Keypair.generate().publicKey;
    const account = (amount: bigint, delegate: typeof spender | null, delegatedAmount: bigint, isFrozen = false) => ({
      amount,
      delegate,
      delegatedAmount,
      isFrozen,
    });

    it("is null when the spender is approved for the spend and the balance covers it (boundaries included)", () => {
      expect(delegatedFundingProblem(account(100n, spender, 100n), spender, 100n)).to.equal(null);
      expect(delegatedFundingProblem(account(500n, spender, 900n), spender, 100n)).to.equal(null);
    });

    it("names the problem and the program error the execute would hit", () => {
      expect(delegatedFundingProblem(null, spender, 100n)).to.deep.equal({
        kind: "missing",
        detail: "the owner's token account does not exist (DelegationMissing)",
      });
      expect(delegatedFundingProblem(account(100n, null, 0n), spender, 100n)).to.deep.equal({
        kind: "unapproved",
        detail: "the owner's token account no longer approves the owner spender (DelegationMissing)",
      });
      expect(delegatedFundingProblem(account(100n, otherApp, 100n), spender, 100n)).to.deep.equal({
        kind: "unapproved",
        detail: "the owner's token account no longer approves the owner spender (DelegationMissing)",
      });
      expect(delegatedFundingProblem(account(100n, spender, 99n), spender, 100n)).to.deep.equal({
        kind: "unapproved",
        detail: "the approval covers 99 of 100 base units (DelegationMissing)",
      });
      expect(delegatedFundingProblem(account(99n, spender, 100n), spender, 100n)).to.deep.equal({
        kind: "balance",
        detail: "the owner's token account holds 99 of 100 base units (DelegatedFundsUnavailable)",
      });
      // Both short: the approval is checked first, like the program.
      expect(delegatedFundingProblem(account(1n, spender, 2n), spender, 100n)).to.deep.equal({
        kind: "unapproved",
        detail: "the approval covers 2 of 100 base units (DelegationMissing)",
      });
    });

    it("treats a frozen account as a problem even when it is approved and funded", () => {
      expect(delegatedFundingProblem(account(100n, spender, 100n, true), spender, 100n)).to.deep.equal({
        kind: "frozen",
        detail: "the owner's token account is frozen (the token program refuses the transfer)",
      });
      // Frozen is reported before the approval and the balance.
      expect(delegatedFundingProblem(account(0n, null, 0n, true), spender, 100n)?.kind).to.equal("frozen");
    });

    it("keeps recording ticks only for a balance shortfall; a missing, frozen or unapproved account gets no tick", () => {
      expect(fundingProblemAllowsTicks("balance")).to.equal(true);
      expect(fundingProblemAllowsTicks("missing")).to.equal(false);
      expect(fundingProblemAllowsTicks("frozen")).to.equal(false);
      expect(fundingProblemAllowsTicks("unapproved")).to.equal(false);
    });
  });
});
