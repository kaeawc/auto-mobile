#!/usr/bin/env bash
#
# Bakes the base toolchain into a Hive worker's environment (.hive/environment.yml
# calls this). Hive runs it as root, with an empty environment and CI=1, from
# the repository checkout; what it installs under /usr, /opt, /etc and /root is
# saved, the checkout and ~/.cache are not.
#
# Installs the apt packages, then every pinned tool into ${HIVE_PREFIX}/bin
# (default /usr/local/bin), then writes PATH and HOME to ${HIVE_ETC_DIR}/environment
# (default /etc) and profile.d so background and hook shells find the tools.
# Safe to re-run on a machine that already has part of the result.
#
# Pins are read from the repository's pin files, never repeated here; see
# docs/how-it-works/ci/hive-environment.md. verify-tools.sh checks the result.
#
# Environment overrides, for the BATS tests only:
#   HIVE_PREFIX   install prefix (default /usr/local)
#   HIVE_ETC_DIR  directory holding environment and profile.d (default /etc)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

# The setup starts with an empty environment: no HOME, and PATH may be unset.
# A PATH that is set stays as it is, so the BATS tests can put stubs first.
export HOME="${HOME:-/root}"
export PATH="${PATH:-/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"
export DEBIAN_FRONTEND=noninteractive

PREFIX="${HIVE_PREFIX:-/usr/local}"
ETC_DIR="${HIVE_ETC_DIR:-/etc}"
BIN_DIR="${PREFIX}/bin"
# What a non-login shell gets: the tool prefix first, then the system default.
WORKER_PATH="${BIN_DIR}:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin"

APT_PACKAGES=(unzip jq bc gawk shellcheck ruby libgl1 xmlstarlet git-lfs python3-venv)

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
# Checksum-verified release download with bounded retry (#17624).
# shellcheck source=scripts/lib/release-download.sh
source "${REPO_ROOT}/scripts/lib/release-download.sh"

WORK_DIR=""

log() {
  echo "[hive-setup] $*"
}

die() {
  echo "[hive-setup] ERROR: $*" >&2
  exit 1
}

cleanup() {
  if [[ -n "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR"
  fi
}

# Release assets and their checksums below are the Linux x86_64 ones, the
# architecture of Hive's VMs.
require_linux_x86_64() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  if [[ "$os" != "Linux" || ("$arch" != "x86_64" && "$arch" != "amd64") ]]; then
    die "supports Linux x86_64 only, found ${os} ${arch}"
  fi
}

install_apt_packages() {
  log "apt-get update"
  apt-get -o Acquire::Retries=3 update
  log "apt-get install ${APT_PACKAGES[*]}"
  apt-get -o Acquire::Retries=3 install -y --no-install-recommends "${APT_PACKAGES[@]}"
}

# fetch <url> <sha256> <cache-namespace> <file-name>: verified download into a
# fresh directory; prints the downloaded file's path.
fetch() {
  local url="$1" sha="$2" namespace="$3" name="$4" dir
  dir="$(mktemp -d "${WORK_DIR}/fetch.XXXXXX")"
  release_fetch_pinned "$url" "$sha" "${dir}/${name}" "$namespace" >&2 || die "download of ${url} failed"
  printf '%s\n' "${dir}/${name}"
}

# extract <archive>: unpacks a .zip or .tar.gz into a fresh directory and prints it.
extract() {
  local archive="$1" dir
  dir="$(mktemp -d "${WORK_DIR}/extract.XXXXXX")"
  case "$archive" in
    *.zip) unzip -q "$archive" -d "$dir" ;;
    *) tar -xzf "$archive" -C "$dir" ;;
  esac
  printf '%s\n' "$dir"
}

install_bun() {
  local version base asset sums expected zip dir
  version="$(hive_bun_version "$REPO_ROOT")" || die "cannot read the bun pin from package.json"
  base="https://github.com/oven-sh/bun/releases/download/bun-v${version}"
  asset="bun-linux-x64.zip"
  log "bun ${version}"

  # package.json holds the version only, so take the checksum from the release's
  # own SHASUMS256.txt.
  sums="${WORK_DIR}/bun-SHASUMS256.txt"
  release_download_with_backoff "${base}/SHASUMS256.txt" "$sums" || die "download of bun checksums failed"
  expected="$(awk -v asset="$asset" '$2 == asset { print $1 }' "$sums")"
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die "no SHA-256 for ${asset} in bun ${version} SHASUMS256.txt"

  zip="$(fetch "${base}/${asset}" "$expected" "bun/${version}" "$asset")"
  dir="$(extract "$zip")"
  install -m 0755 "${dir}/bun-linux-x64/bun" "${BIN_DIR}/bun"
  ln -sf bun "${BIN_DIR}/bunx"
}

install_ripgrep() {
  log "ripgrep ${RIPGREP_VERSION}"
  bash "${REPO_ROOT}/.github/actions/setup-ripgrep/install-ripgrep.sh" --install-dir "$BIN_DIR"
}

install_shfmt() {
  local file
  log "shfmt ${SHFMT_VERSION}"
  file="$(fetch "https://github.com/mvdan/sh/releases/download/v${SHFMT_VERSION}/shfmt_v${SHFMT_VERSION}_linux_amd64" \
    "$(shfmt_release_sha256 linux_amd64)" "shfmt/${SHFMT_VERSION}" shfmt)"
  install -m 0755 "$file" "${BIN_DIR}/shfmt"
}

install_yq() {
  local file
  log "yq ${YQ_VERSION}"
  file="$(fetch "https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_amd64" \
    "$YQ_LINUX_AMD64_SHA256" "yq/${YQ_VERSION}" yq)"
  install -m 0755 "$file" "${BIN_DIR}/yq"
}

install_uv() {
  local asset="uv-x86_64-unknown-linux-musl" archive dir
  log "uv ${UV_VERSION}"
  archive="$(fetch "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${asset}.tar.gz" \
    "$UV_LINUX_X86_64_SHA256" "uv/${UV_VERSION}" "${asset}.tar.gz")"
  dir="$(extract "$archive")"
  install -m 0755 "${dir}/${asset}/uv" "${BIN_DIR}/uv"
  install -m 0755 "${dir}/${asset}/uvx" "${BIN_DIR}/uvx"
}

# The musl build: the gnu one needs a newer glibc than Ubuntu 22.04 has.
install_lychee() {
  local asset="lychee-x86_64-unknown-linux-musl.tar.gz" archive dir
  log "lychee ${LYCHEE_VERSION} (musl)"
  archive="$(fetch "https://github.com/lycheeverse/lychee/releases/download/lychee-v${LYCHEE_VERSION}/${asset}" \
    "$(lychee_release_sha256 "$asset")" "lychee/${LYCHEE_VERSION}" "$asset")"
  dir="$(extract "$archive")"
  install -m 0755 "${dir}/lychee" "${BIN_DIR}/lychee"
}

# The fat JAR plus a wrapper; running it needs a JDK, which the environment does
# not install yet.
install_ktfmt() {
  local jar_name="ktfmt-${KTFMT_VERSION}-with-dependencies.jar" jar lib_dir="${PREFIX}/lib/ktfmt"
  log "ktfmt ${KTFMT_VERSION}"
  jar="$(fetch "https://github.com/facebook/ktfmt/releases/download/v${KTFMT_VERSION}/${jar_name}" \
    "$KTFMT_SHA256" "ktfmt/${KTFMT_VERSION}" "$jar_name")"
  mkdir -p "$lib_dir"
  install -m 0644 "$jar" "${lib_dir}/${jar_name}"
  printf '#!/usr/bin/env bash\nexec java -jar "%s" "$@"\n' "${lib_dir}/${jar_name}" > "${BIN_DIR}/ktfmt"
  chmod 0755 "${BIN_DIR}/ktfmt"
}

# bats-core from source: apt's 1.2.1 is too old for this repo's tests.
install_bats() {
  local src commit
  log "bats-core ${BATS_CORE_TAG}"
  src="${WORK_DIR}/bats-core"
  git clone --quiet --depth 1 --branch "$BATS_CORE_TAG" https://github.com/bats-core/bats-core.git "$src"
  commit="$(git -C "$src" rev-parse HEAD)"
  [[ "$commit" == "$BATS_CORE_COMMIT" ]] \
    || die "bats-core ${BATS_CORE_TAG} resolved to ${commit}, expected ${BATS_CORE_COMMIT}"
  "${src}/install.sh" "$PREFIX"
}

# Replace the NAME= line of an /etc/environment-style file, keeping the others.
set_environment_line() {
  local file="$1" name="$2" value="$3" tmp
  tmp="$(mktemp "${WORK_DIR}/environment.XXXXXX")"
  if [[ -f "$file" ]]; then
    grep -v "^${name}=" "$file" > "$tmp" || true
  fi
  printf '%s="%s"\n' "$name" "$value" >> "$tmp"
  cat "$tmp" > "$file"
}

# Background and hook shells do not run the agent's profile, so give them PATH
# and HOME from the files PAM and login shells read.
write_environment_files() {
  log "writing PATH and HOME to ${ETC_DIR}/environment and ${ETC_DIR}/profile.d/automobile.sh"
  mkdir -p "${ETC_DIR}/profile.d"
  touch "${ETC_DIR}/environment"
  set_environment_line "${ETC_DIR}/environment" PATH "$WORKER_PATH"
  set_environment_line "${ETC_DIR}/environment" HOME "$HOME"
  cat > "${ETC_DIR}/profile.d/automobile.sh" << EOF
# Written by scripts/hive/setup.sh: the Hive environment's tools and HOME.
case ":\${PATH:-}:" in
  *":${BIN_DIR}:"*) ;;
  *) PATH="${BIN_DIR}\${PATH:+:\$PATH}" ;;
esac
export PATH
export HOME="\${HOME:-${HOME}}"
EOF
}

main() {
  require_linux_x86_64
  WORK_DIR="$(mktemp -d)"
  trap cleanup EXIT
  # Keep the download cache with the temporary files; ~/.cache is not saved.
  export AUTOMOBILE_TOOL_CACHE_DIR="${WORK_DIR}/cache"
  mkdir -p "$BIN_DIR"

  install_apt_packages
  install_bun
  install_ripgrep
  install_shfmt
  install_bats
  install_lychee
  install_uv
  install_yq
  install_ktfmt
  write_environment_files
  log "done"
}

main "$@"
