#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ "${GITHUB_ACTIONS:-}" == "true" && "${RUNNER_OS:-}" == "Linux" &&
   "${RUNNER_ENVIRONMENT:-}" == "github-hosted" && "$(id -u)" != "0" ]]
[[ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}${ANTHROPIC_API_KEY:-}${ANTHROPIC_AUTH_TOKEN:-}${OPENAI_API_KEY:-}" ]]
[[ -z "${FACTORY_ZERO_COST_POLICY:-}${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]]
[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:?}" ]]
git diff --quiet HEAD -- scripts/factory scripts/tests scripts/runtime-qualification

node_bin="$(command -v node)"
node_path="$(dirname "$node_bin"):/usr/bin:/bin"
[[ "$("$node_bin" -p 'process.version')" == 'v22.20.0' ]]

scripts="$PWD/scripts/runtime-qualification"
runner_temp="$(realpath -- "${RUNNER_TEMP:?}")"
root="$(mktemp -d -- "$runner_temp/factory-v3-runtime-qualification.XXXXXXXX")"
cleanup() {
  if [[ ! -L "$root" && "$(realpath -m -- "$root")" == "$root" ]]; then
    rm -rf -- "$root"
  fi
}
trap cleanup EXIT

tools="$root/tools"
mkdir -- "$tools" "$root/home" "$root/workspace"
git show HEAD:scripts/factory/runtime-tools/package.json > "$tools/package.json"
git show HEAD:scripts/factory/runtime-tools/package-lock.json > "$tools/package-lock.json"
printf '%s  %s\n' '02ab43dbcff441dd5cf3ce42d26931e64968426e1f3bbd6a567bbaa40e074bdc' \
  "$tools/package-lock.json" | sha256sum --check --status
touch "$root/empty-user.npmrc" "$root/empty-global.npmrc"

(
  cd -- "$tools"
  /usr/bin/env -i PATH="$node_path" HOME="$root/home" TMPDIR="$root" \
    npm ci --ignore-scripts --no-audit --fund=false --update-notifier=false \
      --fetch-retries=0 --fetch-timeout=20000 --registry=https://registry.npmjs.org \
      --userconfig="$root/empty-user.npmrc" --globalconfig="$root/empty-global.npmrc" \
      --cache="$root/npm-cache"
) > "$root/npm-install.log" 2>&1 || {
  printf '%s\n' 'HOLD_QUALIFICATION_PUBLIC_TOOLS'
  exit 1
}

# These tests exercise publication before the app install. Give a clean copy
# of the tracked tree only the verified formatter. Keep both the checkout and
# the SDK used for the separate runtime measurement untouched.
mkdir -- "$root/tests"
git archive --format=tar HEAD | tar -xf - -C "$root/tests"
(
  cd -- "$root/tests"
  mkdir -- scripts/factory/runtime-tools/node_modules
  cp -a -- "$tools/node_modules/prettier" scripts/factory/runtime-tools/node_modules/
  "$node_bin" --test \
    scripts/tests/factory-model-runtime.test.cjs \
    scripts/tests/factory-checkpoint.test.cjs \
    scripts/tests/factory-runtime-first-pass.test.cjs \
    scripts/tests/factory-runtime-first-pass-stage.test.cjs \
    scripts/tests/factory-ticket-code.test.cjs \
    scripts/tests/factory-runtime-review.test.cjs \
    scripts/tests/factory-v3-normal-review-gate.test.cjs
)

host_namespace="$(/usr/bin/readlink /proc/self/ns/net)"
(
  cd -- "$root/workspace"
  /usr/bin/sudo -n /usr/bin/unshare --net -- /usr/bin/setpriv \
    --reuid "$(id -u)" --regid "$(id -g)" --clear-groups --no-new-privs -- \
    /usr/bin/env -i PATH="$node_path" HOME="$root/home" USERPROFILE="$root/home" TMPDIR="$root" \
    "$node_bin" "$scripts/sdk-child.cjs" "$tools" "$root" "$host_namespace"
) < /dev/null > "$root/sdk.json" 2> "$root/sdk-error.log" || {
  printf '%s\n' 'HOLD_QUALIFICATION_ISOLATED_SDK'
  exit 1
}

"$node_bin" "$scripts/report.cjs" "$root/sdk.json"
