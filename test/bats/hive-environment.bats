#!/usr/bin/env bats
# bats file_tags=parallel-within-file
#
# Tests for scripts/hive/setup.sh and scripts/hive/verify-tools.sh, which bake
# the base toolchain into the Hive environment (.hive/environment.yml). apt-get,
# curl, git, unzip, uname and sha256sum are stubbed and the install prefix and
# /etc are redirected into the test's temp dir, so nothing touches the real host
# or network.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../.." && pwd)"
  SETUP="$REPO_ROOT/scripts/hive/setup.sh"
  VERIFY="$REPO_ROOT/scripts/hive/verify-tools.sh"

  # shellcheck source=scripts/hive/pins.sh
  source "$REPO_ROOT/scripts/hive/pins.sh"
  # shellcheck source=.github/actions/setup-ripgrep/ripgrep_version.sh
  source "$REPO_ROOT/.github/actions/setup-ripgrep/ripgrep_version.sh"
  # shellcheck source=scripts/shellcheck/shfmt_version.sh
  source "$REPO_ROOT/scripts/shellcheck/shfmt_version.sh"
  # shellcheck source=scripts/lychee/lychee_version.sh
  source "$REPO_ROOT/scripts/lychee/lychee_version.sh"
  # shellcheck source=scripts/ktfmt/ktfmt_version.sh
  source "$REPO_ROOT/scripts/ktfmt/ktfmt_version.sh"
  BUN_VERSION="$(hive_bun_version "$REPO_ROOT")"

  STUB_BIN="$BATS_TEST_TMPDIR/stubs"
  FIXTURES="$BATS_TEST_TMPDIR/fixtures"
  PREFIX="$BATS_TEST_TMPDIR/prefix"
  ETC="$BATS_TEST_TMPDIR/etc"
  mkdir -p "$STUB_BIN" "$FIXTURES" "$ETC"
  export CALLS="$BATS_TEST_TMPDIR/calls.log"
  export CURL_LOG="$BATS_TEST_TMPDIR/curl.log"
  export LAST_SHA="$BATS_TEST_TMPDIR/last-sha"
  export FIXTURES BATS_CORE_COMMIT
  : > "$CALLS"
  : > "$CURL_LOG"

  make_fixtures
  make_stubs
  export PATH="$STUB_BIN:$PATH"
  export HIVE_PREFIX="$PREFIX"
  export HIVE_ETC_DIR="$ETC"
  # The setup records the HOME it ran with; do not depend on the runner having one.
  export HOME="$BATS_TEST_TMPDIR/home"
  mkdir -p "$HOME"
}

# fixture <asset-name> <sha256-the-stubbed-sha256sum-reports>
fixture_sha() {
  printf '%s\n' "$2" > "$FIXTURES/$1.sha"
}

make_fixtures() {
  local rg_dir="ripgrep-${RIPGREP_VERSION}-x86_64-unknown-linux-musl"
  local uv_dir="uv-x86_64-unknown-linux-musl"
  local src="$BATS_TEST_TMPDIR/archive-src"
  mkdir -p "$src/$rg_dir" "$src/$uv_dir" "$src/lychee"

  printf '#!/bin/sh\necho "ripgrep %s"\n' "$RIPGREP_VERSION" > "$src/$rg_dir/rg"
  printf '#!/bin/sh\necho "uv %s"\n' "$UV_VERSION" > "$src/$uv_dir/uv"
  printf '#!/bin/sh\necho "uvx %s"\n' "$UV_VERSION" > "$src/$uv_dir/uvx"
  printf '#!/bin/sh\necho "lychee %s"\n' "$LYCHEE_VERSION" > "$src/lychee/lychee"
  tar -czf "$FIXTURES/ripgrep-${RIPGREP_VERSION}-x86_64-unknown-linux-musl.tar.gz" -C "$src" "$rg_dir"
  tar -czf "$FIXTURES/uv-x86_64-unknown-linux-musl.tar.gz" -C "$src/$uv_dir/.." "$uv_dir"
  tar -czf "$FIXTURES/lychee-x86_64-unknown-linux-musl.tar.gz" -C "$src/lychee" lychee
  printf 'zip\n' > "$FIXTURES/bun-linux-x64.zip"
  printf '#!/bin/sh\necho "shfmt"\n' > "$FIXTURES/shfmt_v${SHFMT_VERSION}_linux_amd64"
  printf '#!/bin/sh\necho "yq"\n' > "$FIXTURES/yq_linux_amd64"
  printf 'jar\n' > "$FIXTURES/ktfmt-${KTFMT_VERSION}-with-dependencies.jar"

  # The checksum the stubbed sha256sum reports for each asset: its pin, so the
  # install passes. bun has no pin file, so its checksum comes from SHASUMS256.txt.
  fixture_sha "ripgrep-${RIPGREP_VERSION}-x86_64-unknown-linux-musl.tar.gz" "$(ripgrep_release_sha256 x86_64-unknown-linux-musl)"
  fixture_sha "uv-x86_64-unknown-linux-musl.tar.gz" "$UV_LINUX_X86_64_SHA256"
  fixture_sha "lychee-x86_64-unknown-linux-musl.tar.gz" "$(lychee_release_sha256 lychee-x86_64-unknown-linux-musl.tar.gz)"
  fixture_sha "shfmt_v${SHFMT_VERSION}_linux_amd64" "$(shfmt_release_sha256 linux_amd64)"
  fixture_sha "yq_linux_amd64" "$YQ_LINUX_AMD64_SHA256"
  fixture_sha "ktfmt-${KTFMT_VERSION}-with-dependencies.jar" "$KTFMT_SHA256"
  BUN_ZIP_SHA="$(printf 'b%.0s' {1..64})"
  fixture_sha "bun-linux-x64.zip" "$BUN_ZIP_SHA"
  printf '%s  bun-linux-x64.zip\n%s  bun-linux-x64-baseline.zip\n' "$BUN_ZIP_SHA" "$(printf 'c%.0s' {1..64})" > "$FIXTURES/SHASUMS256.txt"
}

make_stubs() {
  cat > "$STUB_BIN/uname" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == "-m" ]]; then echo "${UNAME_M:-x86_64}"; else echo Linux; fi
STUB
  cat > "$STUB_BIN/apt-get" <<'STUB'
#!/usr/bin/env bash
echo "apt-get $*" >> "$CALLS"
if [[ "${APT_FAIL:-}" == "update" && " $* " == *" update "* ]]; then
  echo "E: Failed to fetch" >&2
  exit 100
fi
STUB
  # Serves $FIXTURES/<asset name>; an asset the script should not request is a 404.
  cat > "$STUB_BIN/curl" <<'STUB'
#!/usr/bin/env bash
out="" prev="" url=""
for a in "$@"; do
  [[ "$prev" == "-o" ]] && out="$a"
  prev="$a"
  url="$a"
done
echo "$url" >> "$CURL_LOG"
name="${url##*/}"
if [[ ! -f "$FIXTURES/$name" ]]; then
  echo "curl: (22) The requested URL returned error: 404" >&2
  exit 22
fi
cp "$FIXTURES/$name" "$out"
[[ -f "$FIXTURES/$name.sha" ]] && cp "$FIXTURES/$name.sha" "$LAST_SHA"
exit 0
STUB
  # A fixture cannot hash to the real pin; report the checksum of the asset curl
  # served last.
  cat > "$STUB_BIN/sha256sum" <<'STUB'
#!/usr/bin/env bash
echo "$(cat "$LAST_SHA")  $1"
STUB
  cat > "$STUB_BIN/unzip" <<'STUB'
#!/usr/bin/env bash
dest=""
prev=""
for a in "$@"; do
  [[ "$prev" == "-d" ]] && dest="$a"
  prev="$a"
done
mkdir -p "$dest/bun-linux-x64"
printf '#!/bin/sh\necho %s\n' "${BUN_VERSION_STUB:-0}" > "$dest/bun-linux-x64/bun"
STUB
  cat > "$STUB_BIN/git" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == "clone" ]]; then
  dest="${*: -1}"
  echo "git $*" >> "$CALLS"
  mkdir -p "$dest"
  printf '#!/usr/bin/env bash\necho "bats install $1" >> "$CALLS"\nmkdir -p "$1/bin"\necho "#!/bin/sh" > "$1/bin/bats"\nchmod +x "$1/bin/bats"\n' > "$dest/install.sh"
  chmod +x "$dest/install.sh"
elif [[ "$1" == "-C" && "$3" == "rev-parse" ]]; then
  echo "${FAKE_BATS_COMMIT:-$BATS_CORE_COMMIT}"
fi
STUB
  chmod +x "$STUB_BIN"/*
}

run_setup() {
  run bash "$SETUP"
}

@test "apt-get update runs before the package install and installs every listed package" {
  run_setup
  [ "$status" -eq 0 ]
  update_line="$(grep -n 'apt-get .* update$' "$CALLS" | head -1 | cut -d: -f1)"
  install_line="$(grep -n 'apt-get .* install ' "$CALLS" | head -1 | cut -d: -f1)"
  [ -n "$update_line" ]
  [ -n "$install_line" ]
  [ "$update_line" -lt "$install_line" ]
  for pkg in unzip jq bc gawk shellcheck ruby libgl1 xmlstarlet git-lfs python3-venv; do
    grep -qE "apt-get .* install .* ${pkg}( |$)" "$CALLS"
  done
}

@test "a failed apt-get update stops the setup before anything is downloaded" {
  APT_FAIL=update run_setup
  [ "$status" -ne 0 ]
  [ ! -s "$CURL_LOG" ]
  [ ! -e "$PREFIX/bin/bun" ]
}

@test "every pinned tool lands in the prefix bin, with bunx linked to bun" {
  run_setup
  [ "$status" -eq 0 ]
  for tool in bun rg shfmt bats lychee uv uvx yq ktfmt; do
    [ -x "$PREFIX/bin/$tool" ]
  done
  [ "$(readlink "$PREFIX/bin/bunx")" = "bun" ]
  [ -f "$PREFIX/lib/ktfmt/ktfmt-${KTFMT_VERSION}-with-dependencies.jar" ]
  grep -q "ktfmt-${KTFMT_VERSION}-with-dependencies.jar" "$PREFIX/bin/ktfmt"
  grep -q "bats install $PREFIX" "$CALLS"
}

@test "downloads come from the versions in the repository's pin files" {
  run_setup
  [ "$status" -eq 0 ]
  grep -qF "/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-x64.zip" "$CURL_LOG"
  grep -qF "/BurntSushi/ripgrep/releases/download/${RIPGREP_VERSION}/ripgrep-${RIPGREP_VERSION}-x86_64-unknown-linux-musl.tar.gz" "$CURL_LOG"
  grep -qF "/mvdan/sh/releases/download/v${SHFMT_VERSION}/shfmt_v${SHFMT_VERSION}_linux_amd64" "$CURL_LOG"
  grep -qF "/lycheeverse/lychee/releases/download/lychee-v${LYCHEE_VERSION}/lychee-x86_64-unknown-linux-musl.tar.gz" "$CURL_LOG"
  grep -qF "/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-unknown-linux-musl.tar.gz" "$CURL_LOG"
  grep -qF "/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_amd64" "$CURL_LOG"
  grep -qF "/facebook/ktfmt/releases/download/v${KTFMT_VERSION}/ktfmt-${KTFMT_VERSION}-with-dependencies.jar" "$CURL_LOG"
  grep -qF "clone --quiet --depth 1 --branch ${BATS_CORE_TAG} " "$CALLS"
  # lychee's gnu build needs a newer glibc than the base image has.
  ! grep -q 'lychee.*gnu' "$CURL_LOG"
}

@test "a download whose checksum differs from its pin is not installed" {
  fixture_sha yq_linux_amd64 "$(printf '0%.0s' {1..64})"
  run_setup
  [ "$status" -ne 0 ]
  [[ "$output" == *"checksum"* ]]
  [ ! -e "$PREFIX/bin/yq" ]
}

@test "a bun zip that differs from the release's SHASUMS256.txt is not installed" {
  fixture_sha bun-linux-x64.zip "$(printf 'd%.0s' {1..64})"
  run_setup
  [ "$status" -ne 0 ]
  [[ "$output" == *"checksum"* ]]
  [ ! -e "$PREFIX/bin/bun" ]
}

@test "a bats-core tag that resolves to another commit is not installed" {
  FAKE_BATS_COMMIT="$(printf '1%.0s' {1..40})" run_setup
  [ "$status" -ne 0 ]
  [[ "$output" == *"expected ${BATS_CORE_COMMIT}"* ]]
  ! grep -q 'bats install' "$CALLS"
}

@test "an architecture other than x86_64 stops before any install" {
  UNAME_M=aarch64 run_setup
  [ "$status" -ne 0 ]
  [[ "$output" == *"x86_64 only"* ]]
  [ ! -s "$CALLS" ]
  [ ! -s "$CURL_LOG" ]
}

@test "from an empty environment the setup still finds HOME and writes the environment files" {
  run env -i PATH="$PATH" CALLS="$CALLS" CURL_LOG="$CURL_LOG" LAST_SHA="$LAST_SHA" FIXTURES="$FIXTURES" BATS_CORE_COMMIT="$BATS_CORE_COMMIT" HIVE_PREFIX="$PREFIX" HIVE_ETC_DIR="$ETC" CI=1 bash "$SETUP"
  [ "$status" -eq 0 ]
  grep -qx 'HOME="/root"' "$ETC/environment"
  grep -q "^PATH=\"$PREFIX/bin:" "$ETC/environment"
}

@test "re-running keeps one PATH and one HOME line and other lines in /etc/environment" {
  printf 'LANG="C.UTF-8"\nPATH="/old"\nHOME="/old"\n' > "$ETC/environment"
  run_setup
  [ "$status" -eq 0 ]
  run_setup
  [ "$status" -eq 0 ]
  [ "$(grep -c '^PATH=' "$ETC/environment")" -eq 1 ]
  [ "$(grep -c '^HOME=' "$ETC/environment")" -eq 1 ]
  grep -qx 'LANG="C.UTF-8"' "$ETC/environment"
  ! grep -q '/old' "$ETC/environment"
}

@test "profile.d puts the tools on PATH and sets HOME for a shell that has neither" {
  run_setup
  [ "$status" -eq 0 ]
  run env -i /bin/bash --noprofile --norc -c "PATH=/usr/bin:/bin; unset HOME; . '$ETC/profile.d/automobile.sh'; echo \"\$PATH\"; echo \"\$HOME\""
  [ "$status" -eq 0 ]
  [ "${lines[0]}" = "$PREFIX/bin:/usr/bin:/bin" ]
  [ "${lines[1]}" = "$HOME" ]
  # Sourcing it twice does not repeat the entry.
  run env -i /bin/bash --noprofile --norc -c "PATH=/usr/bin:/bin; . '$ETC/profile.d/automobile.sh'; . '$ETC/profile.d/automobile.sh'; echo \"\$PATH\""
  [ "$output" = "$PREFIX/bin:/usr/bin:/bin" ]
}

# --- verify-tools.sh ---------------------------------------------------------

# Stub every tool verify-tools.sh checks so its output reports the pinned version.
make_verified_environment() {
  local tools="$BATS_TEST_TMPDIR/verified"
  mkdir -p "$tools" "$PREFIX/lib/ktfmt"
  stub_tool() { printf '#!/bin/sh\necho "%s"\n' "$2" > "$tools/$1"; chmod +x "$tools/$1"; }
  stub_tool bun "$BUN_VERSION"
  stub_tool bunx "bunx"
  stub_tool rg "ripgrep ${RIPGREP_VERSION} (rev abc1234)"
  stub_tool shfmt "v${SHFMT_VERSION}"
  stub_tool bats "Bats ${BATS_CORE_TAG#v}"
  stub_tool lychee "lychee ${LYCHEE_VERSION}"
  stub_tool uv "uv ${UV_VERSION} (x86_64-unknown-linux-musl)"
  stub_tool yq "yq (https://github.com/mikefarah/yq/) version v${YQ_VERSION}"
  stub_tool ktfmt "ktfmt version ${KTFMT_VERSION}"
  stub_tool java "openjdk"
  for t in unzip bc gawk shellcheck ruby xmlstarlet git-lfs python3; do stub_tool "$t" "$t"; done
  printf '#!/bin/sh\necho "libGL.so.1 (libc6,x86-64) => /usr/lib/libGL.so.1"\n' > "$tools/ldconfig"
  chmod +x "$tools/ldconfig"
  printf 'PATH="/x"\nHOME="/root"\n' > "$ETC/environment"
  mkdir -p "$ETC/profile.d"
  : > "$ETC/profile.d/automobile.sh"
  export PATH="$tools:$PATH"
}

@test "verify-tools prints every tool's version and succeeds when all match their pins" {
  make_verified_environment
  run bash "$VERIFY"
  [ "$status" -eq 0 ]
  [[ "$output" == *"ok    bun          ${BUN_VERSION}"* ]]
  [[ "$output" == *"ok    rg           ${RIPGREP_VERSION}"* ]]
  [[ "$output" == *"ok    shfmt        ${SHFMT_VERSION}"* ]]
  [[ "$output" == *"ok    bats         ${BATS_CORE_TAG#v}"* ]]
  [[ "$output" == *"ok    lychee       ${LYCHEE_VERSION}"* ]]
  [[ "$output" == *"ok    uv           ${UV_VERSION}"* ]]
  [[ "$output" == *"ok    yq           ${YQ_VERSION}"* ]]
  [[ "$output" == *"ok    ktfmt        ${KTFMT_VERSION}"* ]]
  [[ "$output" == *"all tools match their pins"* ]]
}

@test "verify-tools fails and names the tool when a version differs from its pin" {
  make_verified_environment
  printf '#!/bin/sh\necho 1.4.5\n' > "$BATS_TEST_TMPDIR/verified/bun"
  run bash "$VERIFY"
  [ "$status" -ne 0 ]
  [[ "$output" == *"FAIL  bun          found 1.4.5, expected ${BUN_VERSION}"* ]]
}

@test "verify-tools fails when a tool prints no version, as a missing tool does" {
  make_verified_environment
  printf '#!/bin/sh\nexit 127\n' > "$BATS_TEST_TMPDIR/verified/lychee"
  run bash "$VERIFY"
  [ "$status" -ne 0 ]
  [[ "$output" == *"FAIL  lychee       missing, expected ${LYCHEE_VERSION}"* ]]
}

@test "verify-tools fails when the PATH and HOME environment files are missing" {
  make_verified_environment
  rm -rf "$ETC/environment" "$ETC/profile.d"
  run bash "$VERIFY"
  [ "$status" -ne 0 ]
  [[ "$output" == *"FAIL  env:PATH"* ]]
  [[ "$output" == *"FAIL  profile.d"* ]]
}
