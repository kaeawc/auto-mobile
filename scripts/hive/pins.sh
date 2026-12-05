#!/usr/bin/env bash

# Pins for the Hive environment tools that no other pin file in the repository
# covers. Sourced by setup.sh and verify-tools.sh, and checked against the
# repository's other pin files by test/bats/hive-environment-pins.bats.
#
# The rest of the pins stay in their existing files: bun in package.json
# (`packageManager`), ripgrep in .github/actions/setup-ripgrep/ripgrep_version.sh,
# shfmt in scripts/shellcheck/shfmt_version.sh, lychee in
# scripts/lychee/lychee_version.sh and ktfmt in scripts/ktfmt/ktfmt_version.sh.
#
# Bump a version and its checksum together. Upstream publishes the checksums:
# uv's `<asset>.sha256` and yq's `checksums` file sit beside each release asset.

# shellcheck disable=SC2034 # every variable is read by setup.sh, verify-tools.sh or the bats tests

# bats-core is installed from source. The tag must equal the BATS_CORE_TAG that
# scripts/ci/install-fast-validation-deps.sh installs for CI, and the commit
# is what that tag resolves to.
BATS_CORE_TAG="v1.14.0"
BATS_CORE_COMMIT="eb7f42f8d608ac693d7a4b67474f6714ea68cfc5"

# SHA-256 of uv-x86_64-unknown-linux-musl.tar.gz from the uv release.
UV_VERSION="0.13.12"
UV_LINUX_X86_64_SHA256="0161ae6528adaf5e9d4520bdbe8d55f88de35a3ee6e1ec2db6da9b0358e859f1"

# SHA-256 of yq_linux_amd64 from the yq release.
YQ_VERSION="4.54.3"
YQ_LINUX_AMD64_SHA256="129534601871538efe0ba4c5e62a34fb1d5f469bcb975c4fddeb467d82974973"

# bun is pinned by package.json, so its version cannot live next to a checksum
# here. Print it from `packageManager` (e.g. "bun@1.4.4" -> "1.4.4"), failing
# when the field is not an exact bun version.
hive_bun_version() {
  local repo_root="$1" package_manager
  package_manager="$(jq -r '.packageManager // empty' "${repo_root}/package.json")" || return 1
  if [[ "$package_manager" =~ ^bun@([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
    return 0
  fi
  echo "package.json packageManager is '${package_manager}', expected bun@<major>.<minor>.<patch>" >&2
  return 1
}
