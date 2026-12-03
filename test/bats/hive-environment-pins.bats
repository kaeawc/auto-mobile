#!/usr/bin/env bats
# bats file_tags=parallel-within-file
#
# Pin-sync guards for the Hive environment: scripts/hive/setup.sh and
# verify-tools.sh must read every version from the repository's pin files instead
# of repeating it, and the pins that live in scripts/hive/pins.sh must not drift
# from the copies CI already holds.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  SETUP="$REPO_ROOT/scripts/hive/setup.sh"
  VERIFY="$REPO_ROOT/scripts/hive/verify-tools.sh"
  # shellcheck source=scripts/hive/pins.sh
  source "$REPO_ROOT/scripts/hive/pins.sh"
}

# Non-comment lines of a script.
code_of() {
  grep -vE '^[[:space:]]*#' "$1"
}

@test "setup.sh and verify-tools.sh source every pin file" {
  for script in "$SETUP" "$VERIFY"; do
    for pin in scripts/hive/pins.sh \
      .github/actions/setup-ripgrep/ripgrep_version.sh \
      scripts/shellcheck/shfmt_version.sh \
      scripts/lychee/lychee_version.sh \
      scripts/ktfmt/ktfmt_version.sh; do
      [ -f "$REPO_ROOT/$pin" ]
      grep -qE "^source \"\\$\{(SCRIPT_DIR|REPO_ROOT)\}/.*$(basename "$pin")\"$" "$script"
    done
  done
}

@test "setup.sh and verify-tools.sh hold no version number of their own" {
  for script in "$SETUP" "$VERIFY"; do
    run bash -c "grep -vE '^[[:space:]]*#' '$script' | grep -nE '[0-9]+\\.[0-9]+\\.[0-9]+'"
    [ "$status" -eq 1 ]
  done
}

@test "setup.sh reads the bun pin from package.json, with the bunx link" {
  expected="$(jq -r '.packageManager' "$REPO_ROOT/package.json")"
  [ "bun@$(hive_bun_version "$REPO_ROOT")" = "$expected" ]
  code_of "$SETUP" | grep -qF "hive_bun_version \"\$REPO_ROOT\""
  code_of "$SETUP" | grep -qF "ln -sf bun \"\${BIN_DIR}/bunx\""
}

@test "hive_bun_version accepts only an exact bun version" {
  mkdir -p "$BATS_TEST_TMPDIR/repo"
  for value in '"bun@1.4.4+abc"' '"bun@^1.4.4"' '"pnpm@9.0.0"' 'null'; do
    printf '{"packageManager": %s}\n' "$value" > "$BATS_TEST_TMPDIR/repo/package.json"
    run hive_bun_version "$BATS_TEST_TMPDIR/repo"
    [ "$status" -ne 0 ]
  done
  printf '{"packageManager": "bun@2.0.1"}\n' > "$BATS_TEST_TMPDIR/repo/package.json"
  run hive_bun_version "$BATS_TEST_TMPDIR/repo"
  [ "$status" -eq 0 ]
  [ "$output" = "2.0.1" ]
}

@test "the bats-core pin equals the one CI installs" {
  ci_tag="$(sed -n 's/^BATS_CORE_TAG="\(.*\)"$/\1/p' "$REPO_ROOT/scripts/ci/install-fast-validation-deps.sh")"
  ci_commit="$(sed -n 's/^BATS_CORE_COMMIT="\(.*\)"$/\1/p' "$REPO_ROOT/scripts/ci/install-fast-validation-deps.sh")"
  [ -n "$ci_tag" ]
  [ "$BATS_CORE_TAG" = "$ci_tag" ]
  [ "$BATS_CORE_COMMIT" = "$ci_commit" ]
}

@test "every checksum in pins.sh is a SHA-256 and every version is x.y.z" {
  for sha in "$UV_LINUX_X86_64_SHA256" "$YQ_LINUX_AMD64_SHA256"; do
    [[ "$sha" =~ ^[0-9a-f]{64}$ ]]
  done
  [[ "$BATS_CORE_COMMIT" =~ ^[0-9a-f]{40}$ ]]
  [[ "$BATS_CORE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
  [[ "$UV_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  [[ "$YQ_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
}

@test "the lychee pin file carries a checksum for the musl build the setup installs" {
  # shellcheck source=scripts/lychee/lychee_version.sh
  source "$REPO_ROOT/scripts/lychee/lychee_version.sh"
  [[ "$(lychee_release_sha256 lychee-x86_64-unknown-linux-musl.tar.gz)" =~ ^[0-9a-f]{64}$ ]]
  code_of "$SETUP" | grep -qF 'lychee-x86_64-unknown-linux-musl.tar.gz'
}

@test ".hive/environment.yml runs scripts/hive/setup.sh within Hive's timeout range" {
  run bun -e '
    import { readFileSync } from "node:fs";
    const file = Bun.YAML.parse(readFileSync(process.argv[1], "utf8"));
    const minutes = Number.parseInt(String(file.timeout), 10);
    console.log(JSON.stringify({ version: file.version, setup: file.setup, minutes }));
  ' "$REPO_ROOT/.hive/environment.yml"
  [ "$status" -eq 0 ]
  [ "$(jq -r .version <<<"$output")" = "1" ]
  [[ "$(jq -r .setup <<<"$output")" == *"scripts/hive/setup.sh"* ]]
  minutes="$(jq -r .minutes <<<"$output")"
  [ "$minutes" -ge 1 ]
  [ "$minutes" -le 45 ]
}

@test "the Hive scripts are executable shell scripts under strict mode" {
  for script in "$SETUP" "$VERIFY"; do
    [ -x "$script" ]
    [ "$(head -1 "$script")" = "#!/usr/bin/env bash" ]
  done
  grep -qx 'set -euo pipefail' "$SETUP"
  grep -qx 'set -uo pipefail' "$VERIFY"
}
