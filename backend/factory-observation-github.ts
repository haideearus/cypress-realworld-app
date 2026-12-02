import { createPrivateKey, sign } from "node:crypto";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

const REPOSITORY = "haideearus/cypress-realworld-app";
const API = "https://api.github.com";
const ISSUES = API + "/repos/" + REPOSITORY + "/issues";
const PERMISSIONS = { issues: "write", metadata: "read" };
const MINUTE = 60000;
const PER_PAGE = 50;
const MAX_PAGES = 5;

type Held = { kind: "held" };
type Retry = { kind: "retry"; afterMs: number };
type Ready = { kind: "ready" };
export interface ObservationIssueTransport {
  botLogin: string;
  botId: number;
  prepare(): Promise<Ready | Retry | Held>;
  createIssue(text: {
    title: string;
    body: string;
  }): Promise<
    { kind: "received"; issue: unknown } | { kind: "uncertain"; afterMs?: number } | Retry | Held
  >;
  findIssues(): Promise<{ kind: "received"; issues: unknown[] } | Retry | Held>;
}

export interface ObservationGitHubConfig {
  appId: number;
  installationId: number;
  repositoryId: number;
  botLogin: string;
  botId: number;
  keyFile: string;
}

export function readObservationGitHubConfig(env: NodeJS.ProcessEnv): ObservationGitHubConfig {
  const value = (name: string) => env["FACTORY_OBSERVATION_GITHUB_" + name] ?? "";
  const number = (name: string) => {
    const raw = value(name);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
      throw new Error("Invalid observation GitHub identity");
    return Number(raw);
  };
  const botLogin = value("BOT_LOGIN");
  const keyFile = value("KEY_FILE");
  if (botLogin.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*\[bot\]$/.test(botLogin))
    throw new Error("Invalid observation GitHub bot login");
  if (
    !isAbsolute(keyFile) ||
    keyFile.length > 4096 ||
    /^[\\/]{2}/.test(keyFile) ||
    Array.from(keyFile).some((character) => character.charCodeAt(0) < 32)
  )
    throw new Error("Invalid observation GitHub private key path");
  return {
    appId: number("APP_ID"),
    installationId: number("INSTALLATION_ID"),
    repositoryId: number("REPOSITORY_ID"),
    botLogin,
    botId: number("BOT_ID"),
    keyFile,
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function makeAppJwt(config: ObservationGitHubConfig, now: number) {
  const file = await open(config.keyFile, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > 16384) throw new Error("Invalid app key");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    try {
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw new Error("Incomplete app key");
        offset += bytesRead;
      }
      const key = createPrivateKey(bytes);
      if (key.asymmetricKeyType !== "rsa") throw new Error("Invalid app key type");
      const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
      const seconds = Math.floor(now / 1000);
      const input =
        encode({ alg: "RS256", typ: "JWT" }) +
        "." +
        encode({ iat: seconds - 60, exp: seconds + 540, iss: String(config.appId) });
      return input + "." + sign("RSA-SHA256", Buffer.from(input), key).toString("base64url");
    } finally {
      bytes.fill(0);
    }
  } finally {
    await file.close();
  }
}

function discard(response: Response) {
  void response.body?.cancel().catch(() => {});
}

class InvalidGitHubResponse extends Error {}

async function readJson(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new InvalidGitHubResponse();
  try {
    if (Number(response.headers.get("content-length")) > limit) throw new InvalidGitHubResponse();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new InvalidGitHubResponse();
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// GitHub can deny a write with a 403 for either a permission error or a rate limit.
async function rejection(response: Response, now: number): Promise<Held | Retry | undefined> {
  const status = response.status;
  const seconds = (value: string | null) =>
    value && /^\d{1,12}$/.test(value) ? Number(value) : undefined;
  const delay = seconds(response.headers.get("retry-after"));
  const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
  const reset = exhausted ? seconds(response.headers.get("x-ratelimit-reset")) : undefined;
  let limited = status === 429 || (status === 403 && (exhausted || delay !== undefined));
  if (status === 403 && !limited) {
    try {
      const body = await readJson(response, 16384);
      limited =
        object(body) &&
        typeof body.message === "string" &&
        /^(?:You have exceeded a secondary rate limit\b|API rate limit exceeded\b)/i.test(
          body.message
        );
    } catch {
      /* Missing rate evidence keeps a permission denial held. */
    }
  } else {
    discard(response);
  }
  if (limited) {
    const hinted = Math.max((delay ?? 0) * 1000, (reset ?? 0) * 1000 - now);
    return { kind: "retry", afterMs: hinted > 0 ? hinted : MINUTE };
  }
  if (status === 401) return { kind: "retry", afterMs: MINUTE };
  if ([400, 403, 404, 410, 422].includes(status)) return { kind: "held" };
  return undefined;
}

function isIssue(
  value: unknown
): value is { number: number; user: { login: string; id: number; type: string } } {
  return (
    object(value) &&
    typeof value.number === "number" &&
    Number.isSafeInteger(value.number) &&
    value.number > 0 &&
    value.url === ISSUES + "/" + value.number &&
    typeof value.title === "string" &&
    (typeof value.body === "string" || value.body === null) &&
    object(value.user) &&
    typeof value.user.login === "string" &&
    Number.isSafeInteger(value.user.id) &&
    typeof value.user.type === "string"
  );
}

function hasNextPage(links: string | null, repositoryId: number, page: number) {
  if (!links) return false;
  let next = false;
  for (const part of links.split(/,\s*(?=<)/)) {
    const match = /^<([^<>]+)>;\s*rel="(next|prev|first|last)"$/.exec(part.trim());
    if (!match || !URL.canParse(match[1])) throw new InvalidGitHubResponse();
    const url = new URL(match[1]);
    if (
      url.origin !== API ||
      !["/repos/" + REPOSITORY + "/issues", "/repositories/" + repositoryId + "/issues"].includes(
        url.pathname
      )
    )
      throw new InvalidGitHubResponse();
    if (match[2] === "next") {
      if (next || url.searchParams.get("page") !== String(page + 1))
        throw new InvalidGitHubResponse();
      next = true;
    }
  }
  return next;
}

export function createObservationGitHub(
  config: ObservationGitHubConfig,
  deps: { fetch?: typeof fetch; now?: () => number } = {}
): ObservationIssueTransport {
  const send = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  let cached: { token: string; expires: number } | undefined;
  let preparing: Promise<Ready | Held | Retry> | undefined;
  const retry = (): Retry => ({ kind: "retry", afterMs: MINUTE });

  async function request(url: string, method: "POST" | "GET", credential: string, data?: object) {
    const response = await send(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: "Bearer " + credential,
        "User-Agent": "factory-observation-publisher",
        ...(data && { "Content-Type": "application/json" }),
      },
      ...(data && { body: JSON.stringify(data) }),
    });
    if (response.redirected) {
      discard(response);
      throw new Error("Unexpected GitHub redirect");
    }
    return response;
  }

  async function mint(): Promise<Ready | Held | Retry> {
    let jwt;
    try {
      jwt = await makeAppJwt(config, now());
    } catch {
      return { kind: "held" };
    }
    try {
      const response = await request(
        API + "/app/installations/" + config.installationId + "/access_tokens",
        "POST",
        jwt,
        { repository_ids: [config.repositoryId], permissions: PERMISSIONS }
      );
      if (response.status !== 201) return (await rejection(response, now())) ?? retry();
      const grant = await readJson(response, 65536);
      if (
        !object(grant) ||
        typeof grant.token !== "string" ||
        !/^[!-~]{1,8192}$/.test(grant.token) ||
        typeof grant.expires_at !== "string" ||
        !object(grant.permissions) ||
        grant.permissions.issues !== "write" ||
        grant.permissions.metadata !== "read" ||
        Object.keys(grant.permissions).length !== 2 ||
        grant.repository_selection === "all"
      )
        return { kind: "held" };
      const repos = grant.repositories;
      if (
        repos !== undefined &&
        (!Array.isArray(repos) ||
          repos.length !== 1 ||
          !object(repos[0]) ||
          repos[0].id !== config.repositoryId ||
          repos[0].full_name !== REPOSITORY)
      )
        return { kind: "held" };
      const at = now();
      const expires = Math.min(Date.parse(grant.expires_at), at + 60 * MINUTE);
      if (!Number.isFinite(expires) || expires <= at + MINUTE) return { kind: "held" };
      cached = { token: grant.token, expires };
      return { kind: "ready" };
    } catch {
      return retry();
    }
  }

  function prepare(): Promise<Ready | Held | Retry> {
    if (cached && cached.expires > now() + MINUTE) return Promise.resolve({ kind: "ready" });
    cached = undefined;
    preparing ??= mint().finally(() => {
      preparing = undefined;
    });
    return preparing;
  }

  async function denied(response: Response, token: string) {
    if (response.status === 401 && cached?.token === token) cached = undefined;
    return rejection(response, now());
  }

  return {
    botLogin: config.botLogin,
    botId: config.botId,
    prepare,
    async createIssue(text) {
      if (
        typeof text?.title !== "string" ||
        !text.title.trim() ||
        text.title.length > 256 ||
        typeof text.body !== "string" ||
        !text.body ||
        Buffer.byteLength(text.body) > 65536
      )
        return { kind: "held" };
      const auth = await prepare();
      if (auth.kind !== "ready") return auth;
      const token = cached?.token;
      if (!token) return retry();
      try {
        const response = await request(ISSUES, "POST", token, {
          title: text.title,
          body: text.body,
        });
        if (response.status !== 201)
          return (await denied(response, token)) ?? { kind: "uncertain" };
        const issue = await readJson(response, 131072);
        return isIssue(issue) ? { kind: "received", issue } : { kind: "uncertain" };
      } catch {
        return { kind: "uncertain" };
      }
    },
    async findIssues() {
      const auth = await prepare();
      if (auth.kind !== "ready") return auth;
      const token = cached?.token;
      if (!token) return retry();
      const issues: unknown[] = [];
      const seen = new Set<number>();
      for (let page = 1; page <= MAX_PAGES; page++) {
        const query = new URLSearchParams({
          state: "all",
          creator: config.botLogin,
          sort: "created",
          direction: "asc",
          per_page: String(PER_PAGE),
          page: String(page),
        });
        let response;
        try {
          response = await request(ISSUES + "?" + query, "GET", token);
        } catch {
          return retry();
        }
        if (response.status !== 200) return (await denied(response, token)) ?? retry();
        try {
          const rows = await readJson(response, 1048576);
          if (!Array.isArray(rows) || rows.length > PER_PAGE) return { kind: "held" };
          for (const row of rows) {
            if (
              !isIssue(row) ||
              row.user.id !== config.botId ||
              row.user.login !== config.botLogin ||
              row.user.type !== "Bot" ||
              seen.has(row.number)
            )
              return { kind: "held" };
            seen.add(row.number);
            issues.push(row);
          }
          // Rebuild every page from the trusted origin, repo and bot filter.
          if (
            !hasNextPage(response.headers.get("link"), config.repositoryId, page) &&
            rows.length < PER_PAGE
          )
            return { kind: "received", issues };
        } catch (error) {
          return error instanceof InvalidGitHubResponse || error instanceof SyntaxError
            ? { kind: "held" }
            : retry();
        }
      }
      return { kind: "held" };
    },
  };
}
