import { createHash, randomUUID } from "crypto";
import { Pool, PoolClient } from "pg";
import { originalTrial } from "./factory-observation-trial-fault";
import type {
  ObservationTrialFault,
  ObservationTrialFaultRoute,
} from "./factory-observation-trial-fault";
import {
  FACTORY_OBSERVATION_CATEGORIES,
  FACTORY_OBSERVATION_ROUTES,
  FACTORY_OBSERVATION_VERSION,
  FactoryObservationCategory,
  FactoryObservationRoute,
} from "../src/utils/factoryObservationContract";

export type FactoryFault = {
  version: typeof FACTORY_OBSERVATION_VERSION;
  category: FactoryObservationCategory;
  routeKey: FactoryObservationRoute;
};

export type ObservationSource = "browser-hint" | "server-confirmed";
type ObservationOptions = {
  storageLimitBytes: number;
  retentionDays: number;
  onPending?: (id: string) => void | Promise<void>;
};

export type PublicationClaim = FactoryFault & {
  kind: "claim";
  id: string;
  token: string;
  fingerprint: string;
  firstRelease: string;
  firstObservedAt: string;
  mode: "create" | "reconcile";
  attempt: number;
};

type PublicationSettlement =
  | { state: "published"; issueNumber: number }
  | { state: "held" | "pending" | "uncertain"; afterMs: number; pauseAll?: boolean };

// Cover token minting and the transport's five bounded reconciliation pages.
const publicationLeaseMs = 90_000;
const publicationSpacingMs = 1_000;

const deployedRelease = /^[a-f0-9]{40}$/;
const receiptId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const relations =
  "pg_total_relation_size('rwa_factory_observations') + pg_total_relation_size('rwa_factory_observation_state')";
const fixedGroups = FACTORY_OBSERVATION_CATEGORIES.length * FACTORY_OBSERVATION_ROUTES.length;
const capacity = relations + " AS bytes, current_setting('block_size')::int * 32 AS headroom";

export function isFactoryFault(value: unknown): value is FactoryFault {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fault = value as FactoryFault;
  return (
    Object.keys(fault).length === 3 &&
    Object.hasOwn(fault, "version") &&
    Object.hasOwn(fault, "category") &&
    Object.hasOwn(fault, "routeKey") &&
    fault.version === FACTORY_OBSERVATION_VERSION &&
    FACTORY_OBSERVATION_CATEGORIES.includes(fault.category) &&
    FACTORY_OBSERVATION_ROUTES.includes(fault.routeKey)
  );
}

function validStorageLimit(bytes: number) {
  return Number.isSafeInteger(bytes) && bytes >= 32768 && bytes <= 8 * 1024 * 1024;
}

function validRetention(days: number) {
  return Number.isSafeInteger(days) && days >= 1 && days <= 365;
}

export function readObservationSettings(env: NodeJS.ProcessEnv, release: string) {
  const capture =
    env.FACTORY_OBSERVATION_CAPTURE_ENABLED === "true" && deployedRelease.test(release);
  const publish = env.FACTORY_OBSERVATION_PUBLISH_ENABLED === "true";
  const supplied = env.FACTORY_OBSERVATION_READ_SECRET;
  const collectorSecret = supplied && /^[\x21-\x7e]{32,256}$/.test(supplied) ? supplied : undefined;
  const storageLimitBytes = Number(env.FACTORY_OBSERVATION_STORAGE_BYTES);
  const retentionDays = Number(env.FACTORY_OBSERVATION_RETENTION_DAYS);
  if (
    (!capture && !publish && !collectorSecret) ||
    !validStorageLimit(storageLimitBytes) ||
    !validRetention(retentionDays)
  )
    return null;
  return { capture, publish, collectorSecret, storageLimitBytes, retentionDays };
}

export class FactoryObservations {
  constructor(
    private readonly pool: Pool,
    private readonly options: ObservationOptions
  ) {
    if (!validStorageLimit(options.storageLimitBytes) || !validRetention(options.retentionDays))
      throw new Error("Invalid observation storage configuration");
  }

  async initialize() {
    // All the SQL interpolations here come from the versioned constants above.
    const categories = FACTORY_OBSERVATION_CATEGORIES.map((value) => "'" + value + "'").join(",");
    const routes = FACTORY_OBSERVATION_ROUTES.map((value) => "'" + value + "'").join(",");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '2s'; SET LOCAL lock_timeout = '1s'");
      // The lock is dedicated to this schema. Overlapping deploys cannot race its DDL.
      await client.query("SELECT pg_advisory_xact_lock(1062511, 20261129)");
      await client.query(`
        CREATE TABLE IF NOT EXISTS rwa_factory_observation_state (
          id smallint PRIMARY KEY CHECK (id = 1),
          overflow boolean NOT NULL DEFAULT false
        );
        INSERT INTO rwa_factory_observation_state (id) VALUES (1) ON CONFLICT DO NOTHING;
        CREATE TABLE IF NOT EXISTS rwa_factory_observations (
          id uuid PRIMARY KEY,
          fingerprint varchar(64) UNIQUE NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
          version smallint NOT NULL CHECK (version = ${FACTORY_OBSERVATION_VERSION}),
          category varchar(24) NOT NULL CHECK (category IN (${categories})),
          route_key varchar(24) NOT NULL CHECK (route_key IN (${routes})),
          first_release varchar(40) NOT NULL CHECK (first_release ~ '^[a-f0-9]{40}$'),
          release varchar(40) NOT NULL CHECK (release ~ '^[a-f0-9]{40}$'),
          first_observed_at timestamptz NOT NULL,
          last_observed_at timestamptz NOT NULL,
          count integer NOT NULL CHECK (count > 0),
          server_release varchar(40) CHECK (server_release ~ '^[a-f0-9]{40}$'),
          server_observed_at timestamptz,
          publication_state varchar(12) NOT NULL DEFAULT 'pending'
            CHECK (publication_state IN ('pending', 'claimed', 'uncertain', 'published', 'held')),
          issue_number integer CHECK (issue_number > 0),
          UNIQUE (version, category, route_key),
          CHECK ((server_release IS NULL) = (server_observed_at IS NULL)),
          CHECK (server_release IS NULL OR category = 'server-error'),
          CHECK ((publication_state = 'published') = (issue_number IS NOT NULL))
        );
        ALTER TABLE rwa_factory_observations
          ADD COLUMN IF NOT EXISTS publication_token uuid,
          ADD COLUMN IF NOT EXISTS publication_due_at timestamptz NOT NULL DEFAULT '-infinity',
          ADD COLUMN IF NOT EXISTS publication_attempts smallint NOT NULL DEFAULT 0;
        ALTER TABLE rwa_factory_observation_state
          ADD COLUMN IF NOT EXISTS publisher_token uuid,
          ADD COLUMN IF NOT EXISTS publisher_ready_at timestamptz NOT NULL DEFAULT '-infinity',
          ADD COLUMN IF NOT EXISTS publisher_pause_until timestamptz NOT NULL DEFAULT '-infinity';
      `);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async initializeTrialFault() {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '2s'; SET LOCAL lock_timeout = '1s'");
      await client.query("SELECT pg_advisory_xact_lock(1062511, 20261129)");
      await client.query(`
        ALTER TABLE rwa_factory_observation_state
          ADD COLUMN IF NOT EXISTS trial_fault_scope varchar(64)
            CHECK (trial_fault_scope ~ '^[0-9a-f]{64}$'),
          ADD COLUMN IF NOT EXISTS trial_fault_uses smallint NOT NULL DEFAULT 0
            CHECK (trial_fault_uses BETWEEN 0 AND 3)
      `);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async consumeTrialFault(scope: ObservationTrialFault, route: ObservationTrialFaultRoute) {
    const client = await this.pool.connect().catch(() => null);
    if (!client) return false;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '800ms'; SET LOCAL lock_timeout = '200ms'");
      // Use the ordinary capture lock, then read the current usage while holding it.
      await client.query("SELECT id FROM rwa_factory_observation_state WHERE id = 1 FOR UPDATE");
      const {
        rows: [usage],
      } = await client.query<{ bytes: string; headroom: number; overflow: boolean }>(
        `SELECT overflow, ${capacity} FROM rwa_factory_observation_state WHERE id = 1`
      );
      if (
        !usage ||
        usage.overflow ||
        !(Number(usage.bytes) + usage.headroom < this.options.storageLimitBytes)
      ) {
        await client.query("ROLLBACK");
        return false;
      }
      // Recheck the window and consume the next permitted role in the same row update.
      const continuingFeed = "accountIdSha256" in scope && route === "transaction-feed";
      // Reconfirm the same published feed on its successor release. The digest change
      // consumes the one-time handoff and carries forward both unused notifications.
      const consumed = continuingFeed
        ? await client.query(
            `UPDATE rwa_factory_observation_state AS state SET trial_fault_scope = $1
         FROM rwa_factory_observations AS feed
         WHERE state.id = 1 AND trial_fault_scope = $4 AND trial_fault_uses = 1
           AND clock_timestamp() >= $2::timestamptz AND clock_timestamp() < $3::timestamptz
           AND feed.version = 1 AND feed.category = 'server-error' AND feed.route_key = 'transaction-feed'
           AND feed.first_release = $5 AND feed.publication_state = 'published' AND feed.issue_number = 355
           AND NOT EXISTS (SELECT 1 FROM rwa_factory_observations
                           WHERE version = 1 AND category = 'server-error' AND route_key = 'notifications')
         RETURNING feed.fingerprint`,
            [
              scope.scopeDigest,
              scope.startsAt,
              scope.expiresAt,
              originalTrial.scope,
              originalTrial.release,
            ]
          )
        : await client.query(
            `UPDATE rwa_factory_observation_state
         SET trial_fault_scope = $1, trial_fault_uses = trial_fault_uses + 1
         WHERE id = 1 AND (trial_fault_scope = $1 OR (trial_fault_scope IS NULL AND trial_fault_uses = 0))
           AND clock_timestamp() >= $2::timestamptz AND clock_timestamp() < $3::timestamptz
           AND (($4::text = 'transaction-feed' AND trial_fault_uses = 0)
                OR ($4::text = 'notifications' AND trial_fault_uses BETWEEN 1 AND 2))`,
            [scope.scopeDigest, scope.startsAt, scope.expiresAt, route]
          );
      if (continuingFeed && consumed.rowCount === 1) {
        await this.updateSighting(
          client,
          consumed.rows[0].fingerprint,
          scope.release,
          scope.release,
          1
        );
      }
      await client.query("COMMIT");
      return consumed.rowCount === 1;
    } catch {
      // An uncertain commit never emits a fault or replays this attempted consumption.
      await client.query("ROLLBACK").catch(() => {});
      return false;
    } finally {
      client.release();
    }
  }

  private async updateSighting(
    client: PoolClient,
    fingerprint: string,
    release: string,
    serverRelease: string | null,
    sightings: number
  ) {
    const changed = await client.query<{ id: string }>(
      `WITH stamp AS (SELECT clock_timestamp() AS now)
       UPDATE rwa_factory_observations AS observations
       SET release = $2, last_observed_at = GREATEST(last_observed_at, stamp.now),
           count = CASE
             WHEN last_observed_at < stamp.now - ($4::int * INTERVAL '1 day') THEN $5::int
             ELSE LEAST(2147483647, count::bigint + $5::int) END,
           server_release = CASE
             WHEN $3::varchar(40) IS NOT NULL THEN $3
             WHEN server_observed_at >= stamp.now - ($4::int * INTERVAL '1 day') THEN server_release
             END,
           server_observed_at = CASE
             WHEN $3::varchar(40) IS NOT NULL THEN stamp.now
             WHEN server_observed_at >= stamp.now - ($4::int * INTERVAL '1 day') THEN server_observed_at
             END
       FROM stamp WHERE fingerprint = $1 RETURNING observations.id`,
      [fingerprint, release, serverRelease, this.options.retentionDays, sightings]
    );
    return changed.rows[0].id;
  }

  async recordObservation(
    fault: FactoryFault,
    release: string,
    source: ObservationSource,
    sightings = 1
  ) {
    if (
      !isFactoryFault(fault) ||
      !deployedRelease.test(release) ||
      !Number.isInteger(sightings) ||
      sightings < 1 ||
      sightings > 2147483647 ||
      (source !== "browser-hint" &&
        (source !== "server-confirmed" || fault.category !== "server-error"))
    )
      return { status: "held", reason: "unsupported-fault" } as const;

    const fingerprint = createHash("sha256")
      .update([String(fault.version), fault.category, fault.routeKey].join("\n"))
      .digest("hex");
    const client = await this.pool.connect().catch(() => null);
    if (!client) return { status: "held", reason: "store-unavailable" } as const;
    let pendingId: string | undefined;
    let committing = false;
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '800ms'; SET LOCAL lock_timeout = '200ms'");
      // Serialize just the observation writes and capacity test across instances.
      await client.query("SELECT id FROM rwa_factory_observation_state WHERE id = 1 FOR UPDATE");
      const usage = await client.query<{ bytes: string; headroom: number }>("SELECT " + capacity);
      // Leave room for a heap/index extension and the single overflow transition.
      const { bytes, headroom } = usage.rows[0];
      if (Number(bytes) + headroom >= this.options.storageLimitBytes) {
        await client.query(
          "UPDATE rwa_factory_observation_state SET overflow = true WHERE id = 1 AND NOT overflow"
        );
        await client.query("COMMIT");
        return { status: "held", reason: "storage-limit" } as const;
      }
      const serverRelease = source === "server-confirmed" ? release : null;
      const inserted = await client.query<{ id: string }>(
        `WITH stamp AS (SELECT clock_timestamp() AS now)
         INSERT INTO rwa_factory_observations
           (id, fingerprint, version, category, route_key, first_release, release,
            first_observed_at, last_observed_at, count, server_release, server_observed_at)
         SELECT $1, $2, $3, $4, $5, $6, $6, now, now, $8, $7,
                CASE WHEN $7::varchar(40) IS NOT NULL THEN now END FROM stamp
         ON CONFLICT (fingerprint) DO NOTHING RETURNING id`,
        [
          randomUUID(),
          fingerprint,
          fault.version,
          fault.category,
          fault.routeKey,
          release,
          serverRelease,
          sightings,
        ]
      );
      pendingId = inserted.rows[0]?.id;
      const id =
        pendingId ??
        (await this.updateSighting(client, fingerprint, release, serverRelease, sightings));
      await client.query(
        "UPDATE rwa_factory_observation_state SET overflow = false WHERE id = 1 AND overflow"
      );
      committing = true;
      await client.query("COMMIT");
      return { status: "recorded", id, created: Boolean(pendingId) } as const;
    } catch {
      // If the server committed before losing the response, the wake finds
      // the durable row. A transaction that actually rolled back leaves no work.
      if (!committing) pendingId = undefined;
      await client.query("ROLLBACK").catch(() => {});
      return { status: "held", reason: "store-unavailable" } as const;
    } finally {
      client.release();
      if (pendingId && this.options.onPending) {
        const id = pendingId;
        void Promise.resolve()
          .then(() => this.options.onPending!(id))
          .catch(() => {});
      }
    }
  }

  private async publicationTransaction<T>(run: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout = '800ms'; SET LOCAL lock_timeout = '200ms'");
      // This row is also the capture capacity lock. No network I/O occurs in the transaction.
      await client.query("SELECT id FROM rwa_factory_observation_state WHERE id = 1 FOR UPDATE");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async claimPublication(): Promise<PublicationClaim | { kind: "idle"; waitMs: number | null }> {
    return this.publicationTransaction(async (client) => {
      const {
        rows: [next],
      } = await client.query(
        `SELECT observations.id, observations.fingerprint, observations.version, observations.category,
                observations.route_key, observations.first_release, observations.first_observed_at,
                observations.publication_state, ${capacity},
                CASE WHEN GREATEST(publication_due_at, publisher_ready_at, publisher_pause_until)
                            > statement_timestamp()
                  THEN CEIL(EXTRACT(EPOCH FROM
                    (GREATEST(publication_due_at, publisher_ready_at, publisher_pause_until)
                      - statement_timestamp())) * 1000)
                  ELSE 0 END AS wait_ms
         FROM rwa_factory_observations AS observations
         CROSS JOIN rwa_factory_observation_state
         WHERE publication_state IN ('pending', 'claimed', 'uncertain', 'held')
         ORDER BY publication_due_at, first_observed_at, observations.id LIMIT 1`
      );
      if (!next || Number(next.bytes) + next.headroom >= this.options.storageLimitBytes)
        return { kind: "idle", waitMs: null };
      const waitMs = Number(next.wait_ms);
      if (waitMs > 0) return { kind: "idle", waitMs };
      const token = randomUUID();
      const {
        rows: [lease],
      } = await client.query(
        `UPDATE rwa_factory_observation_state
         SET publisher_token = $1, publisher_ready_at = clock_timestamp() + $2::double precision * INTERVAL '1 ms'
         WHERE id = 1 RETURNING publisher_ready_at`,
        [token, publicationLeaseMs]
      );
      const {
        rows: [attempt],
      } = await client.query(
        `UPDATE rwa_factory_observations
         SET publication_token = $2, publication_due_at = $3,
             publication_attempts = LEAST(publication_attempts + 1, 6),
             publication_state = CASE WHEN publication_state = 'uncertain' THEN 'uncertain' ELSE 'claimed' END
         WHERE id = $1 RETURNING publication_attempts`,
        [next.id, token, lease.publisher_ready_at]
      );
      return {
        kind: "claim",
        id: next.id,
        token,
        fingerprint: next.fingerprint,
        version: next.version,
        category: next.category,
        routeKey: next.route_key,
        firstRelease: next.first_release,
        firstObservedAt: next.first_observed_at.toISOString(),
        mode: next.publication_state === "uncertain" ? "reconcile" : "create",
        attempt: attempt.publication_attempts,
      };
    });
  }

  async armPublication(claim: PublicationClaim) {
    if (claim.mode !== "create") return false;
    return this.publicationTransaction(async (client) => {
      const result = await client.query(
        `UPDATE rwa_factory_observations
         SET publication_state = 'uncertain'
         WHERE id = $1 AND publication_token = $2 AND publication_state = 'claimed'
           AND publication_due_at > clock_timestamp()
           AND EXISTS (
             SELECT 1 FROM rwa_factory_observation_state
             WHERE id = 1 AND publisher_token = $2 AND publisher_pause_until <= clock_timestamp()
           )`,
        [claim.id, claim.token]
      );
      return result.rowCount === 1;
    });
  }

  async settlePublication(claim: PublicationClaim, outcome: PublicationSettlement) {
    if (claim.mode === "reconcile" && !["uncertain", "published"].includes(outcome.state))
      return false;
    const afterMs = "afterMs" in outcome ? outcome.afterMs : 0;
    return this.publicationTransaction(async (client) => {
      if ("pauseAll" in outcome && outcome.pauseAll) {
        // A genuine late rate response still governs the publisher even
        // after another process has acquired a different publication lease.
        await client.query(
          `UPDATE rwa_factory_observation_state
           SET publisher_pause_until = GREATEST(
             publisher_pause_until, clock_timestamp() + $1::double precision * INTERVAL '1 ms'
           ) WHERE id = 1`,
          [afterMs]
        );
      }
      const result = await client.query(
        `UPDATE rwa_factory_observations
         SET publication_state = $3,
             issue_number = $4, publication_token = NULL,
             publication_due_at = clock_timestamp() + $5::double precision * INTERVAL '1 ms'
         WHERE id = $1 AND publication_token = $2
           AND (publication_state = 'uncertain' OR (publication_state = 'claimed' AND $6))
           AND (SELECT publisher_token FROM rwa_factory_observation_state WHERE id = 1) = $2`,
        [
          claim.id,
          claim.token,
          outcome.state,
          "issueNumber" in outcome ? outcome.issueNumber : null,
          afterMs,
          claim.mode === "create" && ["pending", "held"].includes(outcome.state),
        ]
      );
      if (result.rowCount !== 1) return false;
      await client.query(
        `UPDATE rwa_factory_observation_state
         SET publisher_token = NULL,
             publisher_ready_at = clock_timestamp() + $1::double precision * INTERVAL '1 ms'
         WHERE id = 1`,
        [publicationSpacingMs]
      );
      return true;
    });
  }

  async readReceipt(id: string) {
    if (!receiptId.test(id)) return null;
    const { rows } = await this.pool.query(
      `SELECT id, fingerprint, version, category, route_key, first_release, release,
              first_observed_at, last_observed_at, count, server_release, server_observed_at,
              publication_state, issue_number,
              last_observed_at >= CURRENT_TIMESTAMP - ($2::int * INTERVAL '1 day') AS current,
              server_observed_at >= CURRENT_TIMESTAMP - ($2::int * INTERVAL '1 day') AS server_current
       FROM rwa_factory_observations WHERE id = $1`,
      [id, this.options.retentionDays]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id as string,
      fingerprint: row.fingerprint as string,
      version: row.version as FactoryFault["version"],
      category: row.category as FactoryObservationCategory,
      routeKey: row.route_key as FactoryObservationRoute,
      firstRelease: row.first_release as string,
      release: row.release as string,
      firstObservedAt: row.first_observed_at.toISOString() as string,
      lastObservedAt: row.last_observed_at.toISOString() as string,
      count: row.count as number,
      evidenceStatus: row.current ? ("current" as const) : ("expired" as const),
      serverConfirmation:
        row.server_current && row.server_release === row.release
          ? {
              release: row.server_release as string,
              observedAt: row.server_observed_at.toISOString() as string,
            }
          : null,
      publication: {
        state: row.publication_state as string,
        issueNumber: row.issue_number as number | null,
      },
    };
  }

  async readStatus() {
    const { rows } = await this.pool.query(
      `SELECT overflow, ${capacity},
          CASE WHEN publisher_pause_until > CURRENT_TIMESTAMP THEN publisher_pause_until END
            AS publisher_paused_until,
          (SELECT count(*) FROM rwa_factory_observations) AS groups,
          (SELECT jsonb_object_agg(publication_state, total)
           FROM (SELECT publication_state, count(*) AS total
                 FROM rwa_factory_observations GROUP BY publication_state) AS counts)
            AS publication_counts
       FROM rwa_factory_observation_state WHERE id = 1`
    );
    return {
      overflow:
        rows[0].overflow ||
        Number(rows[0].bytes) + rows[0].headroom >= this.options.storageLimitBytes,
      bytes: Number(rows[0].bytes),
      writeHeadroomBytes: rows[0].headroom,
      storageLimitBytes: this.options.storageLimitBytes,
      groups: Number(rows[0].groups),
      maxGroups: fixedGroups,
      publicationCounts: rows[0].publication_counts || {},
      publisherPausedUntil: rows[0].publisher_paused_until?.toISOString() ?? null,
      retentionDays: this.options.retentionDays,
    };
  }
}
