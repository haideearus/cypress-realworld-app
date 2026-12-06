import "./environment";
import { readFileSync } from "fs";
import { join } from "path";
import { Pool } from "pg";
import { createApp } from "./app";
import { readConfig } from "./config";
import { stateAccess } from "./database";
import { PostgresState } from "./postgres-state";
import { FactoryObservations, readObservationSettings } from "./factory-observations";
import { FactoryObservationRuntime } from "./factory-observation-routes";
import { createObservationGitHub, readObservationGitHubConfig } from "./factory-observation-github";
import { FactoryObservationPublisher } from "./factory-observation-publisher";
import { readObservationTrialFault } from "./factory-observation-trial-fault";
import { createHostedSupervisionRoute } from "./factory-supervision-route";

async function main() {
  const config = readConfig();
  const pool = config.production
    ? new Pool({
        connectionString: config.databaseUrl,
        max: 3,
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 15000,
      })
    : undefined;
  pool?.on("error", () => console.error("Database connection interrupted"));
  let persistence;
  let observationPublisher: FactoryObservationPublisher | undefined;
  if (pool) {
    const state = new PostgresState(pool, stateAccess);
    await state.initialize(
      JSON.parse(readFileSync(join(__dirname, "../data/database-seed.json"), "utf8"))
    );
    let observations: FactoryObservationRuntime | undefined;
    const observationSettings = readObservationSettings(process.env, config.release);
    if (process.env.FACTORY_OBSERVATION_CAPTURE_ENABLED === "true" && !observationSettings?.capture)
      console.error("Factory observation capture is held by its configuration");
    if (process.env.FACTORY_OBSERVATION_PUBLISH_ENABLED === "true" && !observationSettings?.publish)
      console.error("Factory observation publication is held by its configuration");
    if (observationSettings) {
      try {
        const store = new FactoryObservations(pool, {
          ...observationSettings,
          onPending: () => observationPublisher?.wake(),
        });
        await store.initialize();
        observations = {
          store,
          capture: observationSettings.capture,
          collectorSecret: observationSettings.collectorSecret,
        };
        if (observationSettings.publish) {
          try {
            const github = createObservationGitHub(readObservationGitHubConfig(process.env));
            observationPublisher = new FactoryObservationPublisher(store, github);
            observations.onActivity = () => observationPublisher?.recoverOnActivity();
          } catch {
            console.error(
              "Factory observation publication is held by its GitHub App configuration"
            );
          }
        }
        const fixture = readObservationTrialFault(process.env, config.release);
        if (
          fixture &&
          observations.capture &&
          observations.collectorSecret &&
          observationPublisher
        ) {
          try {
            await store.initializeTrialFault();
            observations.trialFault = fixture;
          } catch {
            console.warn("Factory observation trial fault is held by its persistence");
          }
        }
      } catch {
        console.error("Factory observation storage is unavailable");
      }
    }
    persistence = { pool, state, observations };
  }
  const supervision = config.production ? createHostedSupervisionRoute(process.env) : undefined;
  const server = createApp(config, persistence, supervision).listen(
    config.port,
    config.host,
    () => {
      console.log(
        `Application listening on port ${config.port} (${config.production ? "production" : "development"})`
      );
      void observationPublisher?.wake();
    }
  );
  server.on("error", () => {
    console.error("Server failed to start");
    process.exit(1);
  });
  const shutdown = () => {
    const stopped = observationPublisher?.stop();
    server.close(() => {
      void Promise.resolve(stopped)
        .then(() => pool?.end())
        .then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 20000).unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

void main().catch(() => {
  console.error("Application startup failed; check server configuration and database availability");
  process.exit(1);
});
