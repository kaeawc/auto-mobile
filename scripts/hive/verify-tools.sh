#!/usr/bin/env bash
#
# Prints each Hive environment tool's version and exits non-zero when a tool is
# missing or differs from its pin. Run it in a worker started from the
# environment (or after scripts/hive/setup.sh) in a non-login shell:
#
#   env -i bash scripts/hive/verify-tools.sh
#
# Pins come from the same files scripts/hive/setup.sh installs from.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
ETC_DIR="${HIVE_ETC_DIR:-/etc}"

# A non-login shell started with an empty environment has no PATH or HOME.
# A PATH that is set stays as it is, so the BATS tests can put stubs first.
export HOME="${HOME:-/root}"
export PATH="${PATH:-/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"

# shellcheck source=scripts/hive/pins.sh
source "${SCRIPT_DIR}/pins.sh"
# shellcheck source=.github/actions/setup-ripgrep/ripgrep_version.sh
source "${REPO_ROOT}/.github/actions/setup-ripgrep/ripgrep_version.sh"
# shellcheck source=scripts/shellcheck/shfmt_version.sh
source "${REPO_ROOT}/scripts/shellcheck/shfmt_version.sh"
# shellcheck source=scripts/lychee/lychee_version.sh
source "${REPO_ROOT}/scripts/lychee/lychee_version.sh"
# shellcheck source=scripts/ktfmt/ktfmt_version.sh
source "${REPO_ROOT}/scripts/ktfmt/ktfmt_version.sh"

# Tools without a repository pin: apt's version is accepted, presence is checked.
APT_COMMANDS=(unzip jq bc gawk shellcheck ruby xmlstarlet git-lfs)

failures=0

ok() {
  printf 'ok    %-12s %s\n' "$1" "$2"
}

fail() {
  printf 'FAIL  %-12s %s\n' "$1" "$2"
  failures=$((failures + 1))
}

# check <name> <expected> <found>: a tool whose version is pinned.
check() {
  local name="$1" expected="$2" found="$3"
  if [[ "$found" == "$expected" ]]; then
    ok "$name" "$found"
  elif [[ -z "$found" ]]; then
    fail "$name" "missing, expected ${expected}"
  else
    fail "$name" "found ${found}, expected ${expected}"
  fi
}

# first_version <command...>: the first x.y.z in the command's output, or empty.
first_version() {
  local output
  output="$("$@" 2>&1)" || true
  if [[ "$output" =~ ([0-9]+\.[0-9]+(\.[0-9]+)?) ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
  fi
}

check_pinned_tools() {
  local bun_pin
  if bun_pin="$(hive_bun_version "$REPO_ROOT")"; then
    check bun "$bun_pin" "$(command -v bun > /dev/null && bun --version 2>&1)"
  else
    fail bun "cannot read the pin from package.json"
  fi
  if command -v bunx > /dev/null 2>&1; then ok bunx "$(command -v bunx)"; else fail bunx "missing"; fi
  check rg "$RIPGREP_VERSION" "$(command -v rg > /dev/null && first_version rg --version)"
  check shfmt "$SHFMT_VERSION" "$(installed_shfmt_version)"
  check bats "${BATS_CORE_TAG#v}" "$(command -v bats > /dev/null && first_version bats --version)"
  check lychee "$LYCHEE_VERSION" "$(command -v lychee > /dev/null && first_version lychee --version)"
  check uv "$UV_VERSION" "$(command -v uv > /dev/null && first_version uv --version)"
  check yq "$YQ_VERSION" "$(command -v yq > /dev/null && first_version yq --version)"
}

# ktfmt runs on a JDK the environment does not install yet, so without java
# check the wrapper and the pinned JAR instead of the version it prints.
check_ktfmt() {
  local jar="${HIVE_PREFIX:-/usr/local}/lib/ktfmt/ktfmt-${KTFMT_VERSION}-with-dependencies.jar"
  if ! command -v ktfmt > /dev/null 2>&1; then
    fail ktfmt "missing, expected ${KTFMT_VERSION}"
  elif command -v java > /dev/null 2>&1; then
    check ktfmt "$KTFMT_VERSION" "$(normalize_ktfmt_version "$(installed_ktfmt_version)")"
  elif [[ -f "$jar" ]]; then
    ok ktfmt "${KTFMT_VERSION} (jar present, no java to run it)"
  else
    fail ktfmt "wrapper present but pinned jar ${jar} is missing"
  fi
}

check_apt_tools() {
  local name libraries
  for name in "${APT_COMMANDS[@]}"; do
    if command -v "$name" > /dev/null 2>&1; then ok "$name" "$(command -v "$name")"; else fail "$name" "missing"; fi
  done
  if python3 -c 'import ensurepip, venv' > /dev/null 2>&1; then ok python3-venv "importable"; else fail python3-venv "missing"; fi
  libraries="$(ldconfig -p 2> /dev/null || true)"
  if [[ "$libraries" == *"libGL.so.1 "* ]]; then ok libgl1 "libGL.so.1"; else fail libgl1 "missing"; fi
}

check_environment_files() {
  local name
  for name in PATH HOME; do
    if grep -q "^${name}=" "${ETC_DIR}/environment" 2> /dev/null; then ok "env:${name}" "${ETC_DIR}/environment"; else fail "env:${name}" "not set in ${ETC_DIR}/environment"; fi
  done
  if [[ -f "${ETC_DIR}/profile.d/automobile.sh" ]]; then ok profile.d "${ETC_DIR}/profile.d/automobile.sh"; else fail profile.d "missing ${ETC_DIR}/profile.d/automobile.sh"; fi
}

check_pinned_tools
check_ktfmt
check_apt_tools
check_environment_files

if ((failures > 0)); then
  echo "${failures} check(s) failed; re-run scripts/hive/setup.sh" >&2
  exit 1
fi
echo "all tools match their pins"
