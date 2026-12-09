#!/usr/bin/env bash
set -euo pipefail
umask 077

root="${RUNNER_TEMP:?}/factory-runtime-qualification-review-recovery-18f95a47"
tools="$root/tools"
scripts="$PWD/scripts/runtime-qualification"
source=18f95a47fcb72dc5de804976fb1df30aec3ca8a3
lock=adcb4a8512f74eef2066e1cd036dde112e36057af8126392ada6a9f3556ccf29
node_bin="$(command -v node)"

no_credentials() {
  [[ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}${FACTORY_ZERO_COST_POLICY:-}${ANTHROPIC_API_KEY:-}${ANTHROPIC_AUTH_TOKEN:-}${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]]
}

isolated() {
  /usr/bin/sudo -n /usr/bin/unshare --net -- /usr/bin/setpriv \
    --reuid "$(id -u)" --regid "$(id -g)" --clear-groups --no-new-privs -- \
    /usr/bin/env -i PATH="$(dirname "$node_bin"):/usr/bin:/bin" HOME="$root/home" \
    USERPROFILE="$root/home" TMPDIR="$root" "$@"
}

case "${1:-}" in
  prepare|prepare-source)
    no_credentials
    [[ "$(git rev-parse HEAD)" == "$GITHUB_SHA" && "$(git show -s --format=%P HEAD)" == "$source" ]]
    [[ "$("$node_bin" -p 'process.version')" == 'v22.20.0' ]]
    git diff --quiet "$source" HEAD -- scripts/factory scripts/tests
    mkdir -m 700 "$root"
    mkdir -m 700 "$tools" "$root/home"
    "$node_bin" "$scripts/qualification.cjs" "$PWD" "$source" "$scripts/historical-calibration.json" > "$root/source.json"
    "$node_bin" -e '
      const report = require(process.argv[1]);
      if (report.verdict !== "HOLD_RUNTIME_CAPABILITY" || report.modelCalls !== 0 ||
          Object.keys(report.localFixtures).length !== 14 || Object.values(report.localFixtures).some(s => s !== "passed"))
        process.exit(1);
      console.log("QUALIFICATION_SOURCE_FIXTURES " + JSON.stringify(report));
    ' "$root/source.json"
    git show "$source:scripts/factory/runtime-tools/package.json" > "$tools/package.json"
    git show "$source:scripts/factory/runtime-tools/package-lock.json" > "$tools/package-lock.json"
    printf '%s  %s\n' "$lock" "$tools/package-lock.json" | sha256sum --check --status
    if [[ "$1" == prepare-source ]]; then exit 0; fi
    touch "$root/empty-user.npmrc" "$root/empty-global.npmrc"
    /usr/bin/env -i PATH="$(dirname "$node_bin"):/usr/bin:/bin" HOME="$root/home" TMPDIR="$root" \
      npm --prefix "$tools" ci --ignore-scripts --no-audit --fund=false --update-notifier=false \
        --fetch-retries=0 --fetch-timeout=20000 --registry=https://registry.npmjs.org \
        --userconfig="$root/empty-user.npmrc" --globalconfig="$root/empty-global.npmrc" \
        --cache="$root/npm-temporary" > "$root/npm-install.log" 2>&1 || {
          printf '%s\n' 'HOLD_QUALIFICATION_PUBLIC_TOOLS'
          exit 1
        }
    ;;
  sample)
    no_credentials
    isolated "$node_bin" -e '
      const fs = require("node:fs");
      const v4 = fs.readFileSync("/proc/net/route", "utf8").trim();
      const v6 = fs.readFileSync("/proc/net/ipv6_route", "utf8").trim();
      if (v4.split("\n").length !== 1 || v6.split("\n").filter(Boolean).some(line => !line.endsWith(" lo"))) process.exit(1);
    '
    isolated "$node_bin" "$scripts/sdk-child.cjs" "$tools" "$root" > "$root/sdk.json"
    "$node_bin" -e '
      const result = require(process.argv[1]);
      if (result.state !== "measured" || result.configRemoved !== true) process.exit(1);
      console.log("QUALIFICATION_HOSTED_SDK " + JSON.stringify(result));
    ' "$root/sdk.json"
    ;;
  clean)
    [[ ! -L "$root" && "$(realpath -m -- "$root")" == "$(realpath -m -- "$RUNNER_TEMP")/factory-runtime-qualification-review-recovery-18f95a47" ]]
    if [[ -d "$root" ]]; then rm -rf -- "$root"; fi
    ;;
  *) exit 64 ;;
esac
