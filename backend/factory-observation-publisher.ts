import {
  observationIssueNumber,
  observationIssueText,
} from "../scripts/factory/observation-issue-contract.cjs";
import { ObservationIssueTransport } from "./factory-observation-github";
import { FactoryObservations, PublicationClaim } from "./factory-observations";

const minute = 60_000;
const maxBackoff = 30 * minute;

function retryDelay(claim: PublicationClaim, providerDelay = 0) {
  return Math.max(Math.min(maxBackoff, minute * 2 ** (claim.attempt - 1)), providerDelay);
}

export class FactoryObservationPublisher {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private requested = false;
  private stopped = false;
  private lastActivitySweep = -Infinity;

  constructor(
    private readonly store: FactoryObservations,
    private readonly github: ObservationIssueTransport
  ) {}

  wake(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    clearTimeout(this.timer);
    this.requested = true;
    if (!this.running) {
      this.running = this.drain()
        .catch(() => this.schedule(minute))
        .finally(() => {
          this.running = undefined;
          if (this.requested) void this.wake();
        });
    }
    return this.running;
  }

  recoverOnActivity() {
    // Render can overlap two versions during deployment. A request that
    // already uses the service can recover a row committed by the old instance.
    const now = performance.now();
    if (now - this.lastActivitySweep < minute) return;
    this.lastActivitySweep = now;
    void this.wake();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(waitMs: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.wake(), Math.max(50, Math.min(waitMs, 2_147_483_647)));
    this.timer.unref();
  }

  private async drain() {
    while (!this.stopped) {
      this.requested = false;
      const claim = await this.store.claimPublication();
      if (claim.kind === "idle") {
        if (this.requested) continue;
        if (claim.waitMs !== null) this.schedule(claim.waitMs);
        return;
      }
      await this.publish(claim);
    }
  }

  private releaseUnsent(claim: PublicationClaim) {
    return this.store.settlePublication(claim, {
      state: claim.mode === "create" ? "pending" : "uncertain",
      afterMs: 0,
    });
  }

  private async publish(claim: PublicationClaim) {
    if (this.stopped) {
      await this.releaseUnsent(claim);
      return;
    }
    const text = observationIssueText(claim);
    const prepared = await this.github
      .prepare()
      .catch(() => ({ kind: "retry", afterMs: 0 }) as const);
    if (prepared.kind === "ready" && this.stopped) {
      await this.releaseUnsent(claim);
      return;
    }
    if (prepared.kind === "retry") {
      const afterMs = retryDelay(claim, prepared.afterMs);
      await this.store.settlePublication(claim, {
        state: claim.mode === "create" ? "pending" : "uncertain",
        afterMs,
        pauseAll: true,
      });
      return;
    }
    if (prepared.kind === "held") {
      await this.store.settlePublication(claim, {
        state: claim.mode === "create" ? "held" : "uncertain",
        afterMs: retryDelay(claim),
        pauseAll: true,
      });
      return;
    }
    const match = (issue: unknown) =>
      observationIssueNumber(issue, text, this.github.botLogin, this.github.botId);

    if (claim.mode === "reconcile") {
      const lookup = await this.github.findIssues().catch(() => ({ kind: "held" }) as const);
      const numbers =
        lookup.kind === "received" ? [...new Set(lookup.issues.map(match).filter(Boolean))] : [];
      if (numbers.length === 1 && numbers[0]) {
        await this.store.settlePublication(claim, { state: "published", issueNumber: numbers[0] });
      } else {
        await this.store.settlePublication(claim, {
          state: "uncertain",
          afterMs: retryDelay(claim, lookup.kind === "retry" ? lookup.afterMs : 0),
          pauseAll: lookup.kind === "retry",
        });
      }
      return;
    }

    // Authorization is scoped to this lease. After a successful arm, every
    // restart reconciles the issue and cannot send the create a second time.
    const armed = await this.store.armPublication(claim).catch(() => false);
    if (!armed || this.stopped) {
      // Only this live sender knows it has not invoked the GitHub request.
      // Keep another process's lease untouched if it has already taken over.
      await this.releaseUnsent(claim);
      return;
    }
    const outcome = await this.github
      .createIssue(text)
      .catch(() => ({ kind: "uncertain" }) as const);
    if (outcome.kind === "retry") {
      await this.store.settlePublication(claim, {
        state: "pending",
        afterMs: retryDelay(claim, outcome.afterMs),
        pauseAll: true,
      });
      return;
    }
    if (outcome.kind === "held") {
      await this.store.settlePublication(claim, {
        state: "held",
        afterMs: retryDelay(claim),
        pauseAll: true,
      });
      return;
    }
    const issueNumber = outcome.kind === "received" ? match(outcome.issue) : null;
    if (issueNumber) {
      await this.store.settlePublication(claim, { state: "published", issueNumber });
    } else {
      const hintedDelay =
        outcome.kind === "uncertain" && "afterMs" in outcome ? outcome.afterMs : 0;
      await this.store.settlePublication(claim, {
        state: "uncertain",
        afterMs: retryDelay(claim, hintedDelay),
        pauseAll: Boolean(hintedDelay),
      });
    }
  }
}
