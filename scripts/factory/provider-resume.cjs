const { GitHub, localGitHubToken } = require("./github.cjs");
const { LifecycleStore } = require("./lifecycle-store.cjs");
const { validProviderScope, validProviderWaitId } = require("./lifecycle-contract.cjs");

function parse(args) {
  if (!args.length) return { execute: false };
  const [scopeFlag, scope, waitFlag, waitId, confirmation] = args;
  if (
    args.length !== 5 ||
    scopeFlag !== "--scope" ||
    waitFlag !== "--wait" ||
    confirmation !== "--execute" ||
    !validProviderScope(scope) ||
    !validProviderWaitId(waitId)
  )
    throw Error(
      "Usage: node scripts/factory/provider-resume.cjs [--scope SCOPE --wait WAIT_ID --execute]"
    );
  return { execute: true, scope, waitId };
}

async function main(env = process.env, args = process.argv.slice(2), { fetch, now } = {}) {
  const input = parse(args);
  const api = new GitHub({ token: localGitHubToken(env), fetch });
  const store = new LifecycleStore(api, { writeEnabled: input.execute, now });
  return store.resumeProviderWait(input);
}

if (require.main === module)
  main()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
    })
    .catch(() => {
      console.error(
        "Provider clearance held. Run without arguments for an owner-authenticated preview."
      );
      process.exitCode = 1;
    });

module.exports = { main };
