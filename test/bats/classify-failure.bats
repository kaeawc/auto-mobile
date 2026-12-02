#!/usr/bin/env bats
# bats file_tags=parallel-within-file

SCRIPT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../.." && pwd)/scripts/ci/classify-failure.sh"

setup() {
  FAKE_BIN="$BATS_TEST_TMPDIR/fake-bin"
  FIXTURE="$BATS_TEST_TMPDIR/run.json"
  FIXTURE_DIR="$(cd "$BATS_TEST_DIRNAME/../fixtures/ci-classify-failure" && pwd)"
  export FIXTURE_DIR
  mkdir -p "$FAKE_BIN"
  cat > "$FIXTURE" <<'JSON'
{
  "headBranch": "work/example",
  "jobs": [
    {"databaseId": 1, "name": "Node Unit Timing Budget", "conclusion": "failure", "steps": [{"name": "Enforce 100ms budget for changed unit tests", "conclusion": "failure"}]},
    {"databaseId": 2, "name": "Node Tests", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON
  cat > "$FAKE_BIN/gh" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
annotation_response() {
  local page="$1"
  if [[ "$gh_args" == *"--paginate"* ]]; then
    printf '[%s]\n' "$page"
  else
    printf '%s\n' "$page"
  fi
}
gh_args="$*"
case "$1 $2" in
  'run view')
    if [[ -n "${FAKE_GH_RUN_VIEW_ARGS:-}" ]]; then
      printf '%s\n' "$*" > "$FAKE_GH_RUN_VIEW_ARGS"
    fi
    cat "$CLASSIFY_FIXTURE"
    ;;
  api\ *)
    # Model gh's flag-sensitivity so fetch_job_log's feature detection is
    # exercised. FAKE_GH_ALLOW_ESCAPE selects the client:
    #   supported (default) = gh >= 2.101.0: --help lists the flag, and a job-log
    #     request REFUSES (non-zero, nothing written) unless the flag is passed.
    #   unsupported          = gh < 2.101.0: --help omits the flag, and passing
    #     it is an "unknown flag" error; the log emits only WITHOUT the flag.
    if [[ "$*" == *"--help"* ]]; then
      if [[ "${FAKE_GH_ALLOW_ESCAPE:-supported}" == "supported" ]]; then
        printf '%s\n' '      --allow-escape-sequences   Allow escape sequences in the output'
      else
        printf '%s\n' '      --paginate   Make additional HTTP requests to fetch all pages'
      fi
      exit 0
    fi
    if [[ "$*" == *"/logs" ]]; then
      if [[ "${FAKE_GH_ALLOW_ESCAPE:-supported}" == "supported" ]]; then
        if [[ "$*" != *"--allow-escape-sequences"* ]]; then
          echo "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway" >&2
          exit 1
        fi
      elif [[ "$*" == *"--allow-escape-sequences"* ]]; then
        echo "unknown flag: --allow-escape-sequences" >&2
        exit 1
      fi
    fi
    case "$*" in
      */check-runs/1/annotations*) annotation_response '[]' ;;
      */actions/jobs/1/logs) printf 'Test exceeded 100ms: timing budget fixture\n' ;;
      */check-runs/3/annotations*) annotation_response '[{"message":"sharp: Could not load the sharp module"}]' ;;
      */check-runs/4/annotations*) annotation_response '[{"message":"expect(received).toBe(expected) ... deviceDiscoveryReconcileFunnel assertion failed"}]' ;;
      */check-runs/5/annotations*) annotation_response '[{"message":"XCTAssertEqual failed: (\"foo\") is not equal to (\"bar\")"}]' ;;
      */check-runs/9/annotations*) annotation_response '[{"message":"expect(received).toBe(expected) ... some product assertion failed"}]' ;;
      */check-runs/10/annotations*) annotation_response '[{"message":"oxlint: no-unused-vars lint failure"}]' ;;
      */check-runs/30/annotations*)
        if [[ "$gh_args" == *"--paginate"* ]]; then
          printf '%s\n' '[[],[{"message":"sys.boot_completed is not 1"}]]'
        else
          printf '[]\n'
        fi
        ;;
      */check-runs/33/annotations*) annotation_response '[]' ;;
      */check-runs/34/annotations*) annotation_response '[]' ;;
      */check-runs/37/annotations*) annotation_response '[]' ;;
      */check-runs/60/annotations*) annotation_response '[]' ;;
      */check-runs/64/annotations*|*/check-runs/65/annotations*)
        jq -n --arg message "$FAKE_ANNOTATION" '[{message:$message}]' | { if [[ "$gh_args" == *"--paginate"* ]]; then sed '1s/^/[/; $s/$/]/'; else cat; fi; }
        ;;
      */check-runs/61/annotations*|*/check-runs/62/annotations*)
        annotation_fixture="$FIXTURE_DIR/host-integration-assertion-$( [[ "$gh_args" == *'/check-runs/61/'* ]] && printf ubuntu || printf windows ).log"
        annotation_text="$(awk '/^.*##\[error\]Received:/ { sub(/^.*##\[error\]/, ""); print; found=1; next } found { sub(/^[0-9-]+T[^ ]+Z /, ""); if ($0 ~ /^[[:space:]]+at /) { print; exit } print }' "$annotation_fixture")"
        jq -n --arg message "$annotation_text" '[{message:$message}]' | { if [[ "$gh_args" == *"--paginate"* ]]; then sed '1s/^/[/; $s/$/]/'; else cat; fi; }
        ;;
      */check-runs/12/annotations*|*/check-runs/13/annotations*|*/check-runs/14/annotations*) annotation_response '[]' ;;
      */check-runs/15/annotations*|*/check-runs/16/annotations*|*/check-runs/17/annotations*) annotation_response '[]' ;;
      */actions/jobs/6/logs) printf 'readiness phase exceeded the remaining deadline\n' ;;
      */actions/jobs/45/logs) printf '%s\n' "$FAKE_EMULATOR_LOG" ;;
      */actions/jobs/46/logs) printf '%s\n' "$FAKE_RUNNER_LOG" ;;
      */actions/jobs/60/logs) cat "$FIXTURE_DIR/unit-shard-enoent-unhandled.log" ;;
      */actions/jobs/61/logs) cat "$FIXTURE_DIR/host-integration-assertion-ubuntu.log" ;;
      */actions/jobs/62/logs) cat "$FIXTURE_DIR/host-integration-assertion-windows.log" ;;
      */actions/jobs/63/logs) printf '%s\n' "$FAKE_RUNNER_LOG" ;;
      */actions/jobs/64/logs) printf '%s\n' "$FAKE_NO_TIMESTAMP_LOG" ;;
      */actions/jobs/65/logs) cat "$FAKE_ORDINARY_EXIT_LOG" ;;
      */actions/jobs/44/logs) printf '%s\n' "$FAKE_XCTEST_LOG" ;;
      */actions/jobs/35/logs) printf 'First emulator attempt failed; captured diagnostics follow:\ngetAndroid automation runner readiness failed: phase=runner-connect attempts=241\nStarting emulator retry attempt 2.\ngetAndroid automation runner readiness failed: phase=runner-connect attempts=237: readiness phase exceeded the remaining deadline\n' ;;
      */actions/jobs/36/logs) printf 'getAndroid automation runner readiness failed: phase=runner-health attempts=4\n' ;;
      */actions/jobs/31/logs) printf 'First emulator attempt failed; captured diagnostics follow:\nsys.boot_completed is not 1\nStarting emulator retry attempt 2.\nexpect(received).toBe(expected) ... someRealRegression assertion failed\n' ;;
      */actions/jobs/32/logs) printf 'First emulator attempt failed; captured diagnostics follow:\nsys.boot_completed is not 1\nexpect(received).toBe(expected) ... someRealRegression assertion failed\n' ;;
      */actions/jobs/33/logs) printf '##[group]Run for attempt in $(seq 1 "${attempts}"); do\n  echo "::group::iOS device capture integration (attempt ${attempt}/${attempts})"\n  if [ "${attempt}" -gt 1 ]; then\n    echo "Starting emulator retry attempt 2."\n  fi\n  ...\n##[endgroup]\niOS device capture attempt 1 failed (exit 1): iOS WHEP viewer did not recover to a fresh IDR within ~2000ms of the relayed PLI\nReaping MediaMTX / daemon / Chrome before one retry.\nStarting emulator retry attempt 2.\niOS device capture attempt 2 failed (exit 1): TypeError: Cannot read properties of undefined (reading '\''sessionId'\'')\niOS device capture failed after 2 attempts.\n' ;;
      */actions/jobs/34/logs) printf '##[group]Run for attempt in $(seq 1 "${attempts}"); do\n  if [ "${attempt}" -gt 1 ]; then\n    echo "Starting emulator retry attempt 2."\n  fi\n##[endgroup]\niOS device capture attempt 1 failed (exit 1): iOS WHEP viewer did not recover to a fresh IDR within ~2000ms of the relayed PLI\niOS device capture failed after 1 attempts.\n' ;;
      */actions/jobs/37/logs) printf 'iOS device capture attempt 1 failed (exit 1): first attempt failure\nStarting emulator retry attempt 2.\niOS device capture attempt 2 failed (exit 1): No connected ios devices found (after 5 attempts).\niOS device capture failed after 2 attempts.\n' ;;
      */actions/jobs/18/logs) printf 'Test exceeded 100ms: some/test.ts > some test (median 142.31ms of 3 isolated runs)\n' ;;
      */actions/jobs/22/logs) printf 'Test exceeded 100ms: foo.bar (150.00ms; recheck produced 2 of 5 isolated samples)\n' ;;
      */actions/jobs/43/logs) printf '2026-09-27T14:26:44.12Z WATCHDOG: integration test exceeded 899s; last started-but-not-ended file: test/server/toolRegistry.collaborators.integration.test.ts\n' ;;
      */actions/jobs/19/logs|*/actions/jobs/20/logs|*/actions/jobs/21/logs) : ;;
      */actions/runs/*/artifacts*)
        if [[ "$*" == *"--paginate"* ]]; then
          printf '%s\n' '[{"artifacts":[{"id":102,"name":"mcp-build-test-logs-ubuntu-latest"}]},{"artifacts":[{"id":101,"name":"mcp-build-test-logs-windows-latest"}]}]'
        else
          printf '%s\n' '{"artifacts":[{"id":102,"name":"mcp-build-test-logs-ubuntu-latest"}]}'
        fi
        ;;
      */actions/artifacts/101/zip) printf 'sharp: Could not load the sharp module\n' ;;
      */actions/artifacts/102/zip) printf 'ordinary ubuntu log text\n' ;;
      */actions/jobs/12/logs|*/actions/jobs/13/logs|*/actions/jobs/14/logs|*/actions/jobs/15/logs|*/actions/jobs/16/logs|*/actions/jobs/17/logs) printf 'integration fixture failure\n' ;;
      *) printf '[]\n' ;;
    esac
    ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
SHIM
  chmod +x "$FAKE_BIN/gh"
}

@test "parses host integration frames when timestamps are absent" {
  fixture="$BATS_TEST_TMPDIR/no-timestamp-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"Node Host Integration Tests (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run host integration","conclusion":"failure"}]}]}
JSON
  # Derive a timestamp-free variant of the captured Ubuntu host integration log.
  no_timestamp_log="$(sed -E 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[^ ]+Z //' "$FIXTURE_DIR/host-integration-assertion-ubuntu.log")"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_NO_TIMESTAMP_LOG="$no_timestamp_log" bash "$SCRIPT" 603
  [ "$status" -eq 0 ]
  [[ "$output" == *"test/db/keyedJsonConfigRepository.integration.test.ts:248"* ]]
}

@test "collapses multiline annotation whitespace before truncation" {
  fixture="$BATS_TEST_TMPDIR/annotation-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":65,"name":"Node TypeScript Build and Test (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run unit tests","conclusion":"failure"}]}]}
JSON
  annotation=$'Received: {\n  nested: { value: true }\n}\n    at <anonymous>\n    more details'
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION="$annotation" bash "$SCRIPT" 604
  [ "$status" -eq 0 ]
  [ "${#lines[@]}" -eq 1 ]
  [[ "$output" == *"} at <anonymous>"* ]]
  [[ "$output" != *$'}\nat'* ]]
}

@test "Installer Minimal action-download failures from codeload.github.com classify as rerun" {
  fixture="$BATS_TEST_TMPDIR/installer-codeload-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"Installer Minimal (macos-latest)","conclusion":"failure","steps":[{"name":"Set up job","conclusion":"failure"}]}]}
JSON
  for message in \
    'nodename nor servname provided, or not known (codeload.github.com:443)' \
    'Failed to download archive https://codeload.github.com/actions/checkout/tar.gz/abc after 3 attempts.' \
    "Action 'actions/upload-artifact@v6' download has timed out after 3 attempts."; do
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION="$message" bash "$SCRIPT" 604
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — self-hosted Mac pool cannot fetch actions"* ]]
  done
}

@test "a Swift Packages or Swift Prototype Apps job-limit cancellation classifies as rerun (#18429)" {
  fixture="$BATS_TEST_TMPDIR/issue-18429-run.json"
  for job in 'Swift Packages (Xcode 26.6)' 'Swift Prototype Apps (prototype-viewer, Xcode 26.6)'; do
    printf '{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"%s","conclusion":"cancelled","steps":[{"name":"Build Swift Packages","conclusion":"cancelled"}]}]}\n' "$job" > "$fixture"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='The job has exceeded the maximum execution time of 45m0s' bash "$SCRIPT" 607
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — hosted macos-26 throughput"* ]]
  done

  # A plain cancellation (superseded run) and other jobs' timeouts stay unclassified.
  printf '{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"Swift Packages (Xcode 26.6)","conclusion":"cancelled","steps":[]}]}\n' > "$fixture"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='The operation was canceled.' bash "$SCRIPT" 608
  [ "$status" -eq 0 ]
  [[ "$output" != *"hosted macos-26 throughput"* ]]
  printf '{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"Build Xcode Projects (Xcode 26.6)","conclusion":"cancelled","steps":[]}]}\n' > "$fixture"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='The job has exceeded the maximum execution time of 25m0s' bash "$SCRIPT" 609
  [ "$status" -eq 0 ]
  [[ "$output" != *"hosted macos-26 throughput"* ]]
}

@test "the BATS lane budget and bounded FFmpeg install annotations classify as rerun (#17131)" {
  fixture="$BATS_TEST_TMPDIR/issue-17131-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":65,"name":"BATS Shell Tests (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run BATS Unit Tests","conclusion":"failure"}]}]}
JSON
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='BATS unit lane took 440s, exceeding 420s (serial pass 167s); no test failed' bash "$SCRIPT" 605
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — slow-runner lane wall budget"* ]]

  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":64,"name":"WebRTC Publisher Integration (MediaMTX)","conclusion":"failure","steps":[{"name":"Run ./.github/actions/ci-webrtc-publisher-integration","conclusion":"failure"}]}]}
JSON
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='could not install ffmpeg: the default mirror and http://archive.ubuntu.com/ubuntu both failed or stalled (see the timed attempts above); rerun the job' bash "$SCRIPT" 606
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — Ubuntu mirror stalled"* ]]
}

@test "a corrupt system-image download in the Live Idle Release nightly classifies as rerun (#19481)" {
  fixture="$BATS_TEST_TMPDIR/issue-19481-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":64,"name":"Live Idle Release Check","conclusion":"failure","steps":[{"name":"Run ./.github/actions/android-emulator","conclusion":"failure"}]}]}
JSON
  local avd_log=$'Warning: An error occurred while preparing SDK package Google APIs Intel x86_64 Atom System Image: Error reading Zip content from a SeekableByteChannel.\nerror: could not connect to TCP port 5554: Connection refused'
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' FAKE_NO_TIMESTAMP_LOG="$avd_log" bash "$SCRIPT" 609
  [ "$status" -eq 0 ]
  [[ "$output" == *"Live Idle Release Check → "*"RERUN-DONT-FIX — emulator SDK system-image download corruption"* ]]
}

@test "Ubuntu apt mirror stalls in the XMLStarlet and fast-validation installs classify as rerun (#17930)" {
  fixture="$BATS_TEST_TMPDIR/issue-17930-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":64,"name":"Validate XML","conclusion":"failure","steps":[{"name":"Run XMLStarlet","conclusion":"failure"}]}]}
JSON
  # Pre-#17930 plain `sudo apt-get install xmlstarlet` against a failing mirror.
  local legacy_log=$'Err:1 http://azure.archive.ubuntu.com/ubuntu noble/universe amd64 xmlstarlet amd64 1.6.1-4\n  Could not connect to azure.archive.ubuntu.com:80 (52.252.75.106), connection timed out\nE: Failed to fetch http://azure.archive.ubuntu.com/ubuntu/pool/universe/x/xmlstarlet/xmlstarlet_1.6.1-4_amd64.deb  Could not connect to azure.archive.ubuntu.com:80\nE: Unable to fetch some archives, maybe run apt-get update or try with --fix-missing?'
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 100.' FAKE_NO_TIMESTAMP_LOG="$legacy_log" bash "$SCRIPT" 608
  [ "$status" -eq 0 ]
  [[ "$output" == *"Validate XML → Run XMLStarlet → "*"RERUN-DONT-FIX — pre-#17930 plain apt-get"* ]]

  # The bounded helper's final failure, now used by Validate XML and the
  # fast-validation installer.
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='could not install xmlstarlet: the default mirror and http://archive.ubuntu.com/ubuntu both failed or stalled (see the timed attempts above); rerun the job' FAKE_NO_TIMESTAMP_LOG='' bash "$SCRIPT" 608
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — Ubuntu apt mirror outage"* ]]

  # The pre-#17930 install-fast-validation-deps.sh, whose failed update was fatal.
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"Shell Changed Files","conclusion":"failure","steps":[{"name":"Install BATS","conclusion":"failure"}]}]}
JSON
  local deps_log=$'[install-fast-validation-deps] apt-get update failed with exit 100\n[install-fast-validation-deps] apt-get update failed after 2 attempts (last exit 100)\n[install-fast-validation-deps] ERROR: apt-get update failed after 2 attempts'
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' FAKE_NO_TIMESTAMP_LOG="$deps_log" bash "$SCRIPT" 608
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — pre-#17930 install-fast-validation-deps.sh"* ]]
}

@test "a recovered GNU parallel install failure does not mask a real BATS failure (#17930)" {
  fixture="$BATS_TEST_TMPDIR/issue-17930-bats-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"BATS Shell Tests (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run BATS Unit Tests","conclusion":"failure"}]}]}
JSON
  # run-bats.sh falls back to a serial run when parallel cannot be installed, so
  # the helper's annotation sits next to a genuine test failure.
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='could not install parallel: the default mirror and http://archive.ubuntu.com/ubuntu both failed or stalled (see the timed attempts above); rerun the job' FAKE_NO_TIMESTAMP_LOG='not ok 3 a real regression' bash "$SCRIPT" 610
  [ "$status" -eq 0 ]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]

  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":64,"name":"Fast Validation","conclusion":"failure","steps":[{"name":"Install fast validation dependencies","conclusion":"failure"}]}]}
JSON
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='could not install xmlstarlet: the default mirror and http://archive.ubuntu.com/ubuntu both failed or stalled (see the timed attempts above); rerun the job' FAKE_NO_TIMESTAMP_LOG='' bash "$SCRIPT" 610
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — Ubuntu apt mirror outage"* ]]
}

@test "an exit-100 failure without an apt mirror fetch error stays unclassified (#17930)" {
  fixture="$BATS_TEST_TMPDIR/issue-17930-negative-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":64,"name":"Validate XML","conclusion":"failure","steps":[{"name":"Run XMLStarlet","conclusion":"failure"}]}]}
JSON
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 100.' FAKE_NO_TIMESTAMP_LOG='E: Unable to locate package xmlstarlett' bash "$SCRIPT" 609
  [ "$status" -eq 0 ]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "a WHEP artifact-download GetSignedArtifactURL reset classifies as rerun (#17369)" {
  fixture="$BATS_TEST_TMPDIR/issue-17369-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":64,"name":"Android Device Capture to WHEP","conclusion":"failure","steps":[{"name":"Run ./.github/actions/ci-android-device-whep","conclusion":"failure"}]}]}
JSON
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Unable to download artifact(s): Failed to GetSignedArtifactURL: Unable to make request: ECONNRESET' bash "$SCRIPT" 607
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — GitHub artifact service reset"* ]]
}

@test "does not treat signal evidence as diagnosis when status is ordinary failure" {
  fixture="$BATS_TEST_TMPDIR/ordinary-exit-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":65,"name":"Node TypeScript Build and Test (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run unit tests","conclusion":"failure"}]}]}
JSON
  # Derive the contradictory signal-evidence case from the captured shard fixture's FAIL line.
  ordinary_exit_log="$(sed -n '/^FAIL: unit shard 2 exited with status 1$/p' "$FIXTURE_DIR/unit-shard-enoent-unhandled.log")"
  ordinary_exit_log+=$'\nKilled'
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ORDINARY_EXIT_LOG="$ordinary_exit_log" bash "$SCRIPT" 605
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
  [[ "$output" != *"signal evidence in log"* ]]
}

@test "diagnoses captured ENOENT unit shard fixture without calling status 1 a signal" {
  fixture="$BATS_TEST_TMPDIR/enoent-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":60,"name":"Node TypeScript Build and Test (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run unit tests","conclusion":"failure"}]}]}
JSON
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 600
  [ "$status" -eq 0 ]
  [[ "$output" == *"INVESTIGATE"*"ResourceRegistry.ts"* ]]
  [[ "$output" == *"src/server/ResourceRegistry.ts"* ]]
  [[ "$output" == *"test/server/deviceTools.appResourceDependencies.test.ts"* ]]
  [[ "$output" == *"x4"*"exited with status 1 (not a signal kill)"* ]]
  [[ "$output" != *"UNKNOWN"* && "$output" != *"signal-killed"* && "$output" != *"killed by signal"* ]]
}

@test "diagnoses captured Ubuntu and Windows host assertion fixtures on one report line" {
  fixture="$BATS_TEST_TMPDIR/host-assertion-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":61,"name":"Node Host Integration Tests (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run host integration","conclusion":"failure"}]},{"databaseId":62,"name":"Node Host Integration Tests (windows-latest)","conclusion":"failure","steps":[{"name":"Run host integration","conclusion":"failure"}]}]}
JSON
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 601
  [ "$status" -eq 0 ]
  [ "${#lines[@]}" -eq 2 ]
  for report_line in "${lines[@]}"; do
    [[ "$report_line" == *"INVESTIGATE"*"device_snapshot_configs rejects invalid config"*"test/db/keyedJsonConfigRepository.integration.test.ts:248"*"expect(received).toBeNull()"* ]]
    [[ "$report_line" != *"UNKNOWN"* ]]
  done
}

@test "derives SIGKILL from a mutation of the captured shard fixture status" {
  fixture="$BATS_TEST_TMPDIR/signal-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":63,"name":"Node TypeScript Build and Test (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run unit tests","conclusion":"failure"}]}]}
JSON
  # Mutate only the captured exit-status line; all other evidence stays real.
  FAKE_SIGNAL_LOG="$(sed 's/exited with status 1$/exited with status 137/' "$FIXTURE_DIR/unit-shard-enoent-unhandled.log")"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_RUNNER_LOG="$FAKE_SIGNAL_LOG" bash "$SCRIPT" 602
  [ "$status" -eq 0 ]
  [[ "$output" == *"killed by signal SIGKILL (status 137)"* ]]
}

@test "passes the selected attempt to gh run view and classifies its watchdog log" {
  fixture="$BATS_TEST_TMPDIR/earlier-attempt-run.json"
  calls="$BATS_TEST_TMPDIR/run-view-args.txt"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "docs-only-pr",
  "jobs": [
    {"databaseId": 43, "name": "Node Host Integration Tests (ubuntu-latest)", "conclusion": "failure", "steps": [{"name": "Run host integration lane", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_GH_RUN_VIEW_ARGS="$calls" bash "$SCRIPT" 36324886670 --attempt 1
  [ "$status" -eq 0 ]
  [ "$(cat "$calls")" = "run view 36324886670 -R kaeawc/auto-mobile --attempt 1 --json jobs,headBranch" ]
  [[ "$output" == *"Node Host Integration Tests (ubuntu-latest) → Run host integration lane → none → RERUN-DONT-FIX — historical pre-#7773"* ]]
}

@test "no attempt selector keeps the latest-attempt query and empty-run output" {
  fixture="$BATS_TEST_TMPDIR/latest-attempt-run.json"
  calls="$BATS_TEST_TMPDIR/run-view-args.txt"
  cat > "$fixture" <<'JSON'
{"headBranch":"docs-only-pr","jobs":[]}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_GH_RUN_VIEW_ARGS="$calls" bash "$SCRIPT" 36324886670
  [ "$status" -eq 0 ]
  [ "$(cat "$calls")" = "run view 36324886670 -R kaeawc/auto-mobile --json jobs,headBranch" ]
  [ "$output" = "No failed or cancelled jobs in run 36324886670." ]
}

@test "classifies a Dependabot sharp failure as a known non-fix" {
  fixture="$BATS_TEST_TMPDIR/dependabot-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "dependabot/npm_and_yarn/sharp-0.35.4",
  "jobs": [
    {"databaseId": 3, "name": "Bun Security Audit", "conclusion": "failure", "steps": [{"name": "Audit", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 456
  [ "$status" -eq 0 ]
  [[ "$output" == *"Bun Security Audit → Audit → sharp: Could not load the sharp module → KNOWN-NONFIX"* ]]
}

@test "does not classify an unrelated failure on a Dependabot sharp branch as a known non-fix" {
  fixture="$BATS_TEST_TMPDIR/dependabot-sharp-unrelated-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "dependabot/npm_and_yarn/sharp-0.35.4",
  "jobs": [
    {"databaseId": 10, "name": "Bun Lint", "conclusion": "failure", "steps": [{"name": "Run oxlint", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 457
  [ "$status" -eq 0 ]
  [[ "$output" == *"Bun Lint → Run oxlint → oxlint: no-unused-vars lint failure → UNKNOWN"* ]]
  [[ "$output" != *"KNOWN-NONFIX"* ]]
}

@test "does not classify an unrelated Node Unit Tests assertion as a rerun flake" {
  fixture="$BATS_TEST_TMPDIR/node-bug-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/device-discovery",
  "jobs": [
    {"databaseId": 4, "name": "Node Unit Tests (ubuntu-latest)", "conclusion": "failure", "steps": [{"name": "Run unit lane", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 789
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node Unit Tests (ubuntu-latest) → Run unit lane → expect(received).toBe(expected) ... deviceDiscoveryReconcileFunnel assertion failed → UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "does not let a non-producer job inherit a build/test artifact diagnostic" {
  fixture="$BATS_TEST_TMPDIR/matrix-artifact-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "dependabot/npm_and_yarn/sharp-0.35.4",
  "jobs": [
    {"databaseId": 19, "name": "Node Unit Tests (windows-latest)", "conclusion": "failure", "steps": [{"name": "Run unit lane", "conclusion": "failure"}]},
    {"databaseId": 20, "name": "Node Unit Tests (ubuntu-latest)", "conclusion": "failure", "steps": [{"name": "Run unit lane", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 790
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node Unit Tests (windows-latest) → Run unit lane → none → UNKNOWN"* ]]
  [[ "$output" == *"Node Unit Tests (ubuntu-latest) → Run unit lane → none → UNKNOWN"* ]]
}

@test "uses the matching build/test artifact for its producer job" {
  fixture="$BATS_TEST_TMPDIR/build-test-artifact-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "dependabot/npm_and_yarn/sharp-0.35.4",
  "jobs": [
    {"databaseId": 21, "name": "Node TypeScript Build and Test (windows-latest)", "conclusion": "failure", "steps": [{"name": "Run build/test lane", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 791
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node TypeScript Build and Test (windows-latest) → Run build/test lane → none → KNOWN-NONFIX"* ]]
}

@test "classifies an advisory timing-budget log flake and its red aggregator without annotations" {
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node Unit Timing Budget → Enforce 100ms budget for changed unit tests → none → RERUN-DONT-FIX"* ]]
  [[ "$output" == *"Node Tests → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "classifies a timing-budget flap on the folded budget step of the ubuntu unit leg" {
  fixture="$BATS_TEST_TMPDIR/folded-timing-budget-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/folded-timing-budget",
  "jobs": [
    {"databaseId": 1, "name": "Node Unit Tests (ubuntu-latest)", "conclusion": "failure", "steps": [{"name": "Enforce 100ms budget for changed unit tests", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 127
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node Unit Tests (ubuntu-latest) → Enforce 100ms budget for changed unit tests → none → RERUN-DONT-FIX"* ]]
}

@test "classifies a timing-budget flap on the required Ubuntu build-and-test job (#10893)" {
  fixture="$BATS_TEST_TMPDIR/required-timing-budget-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/required-timing-budget",
  "jobs": [
    {"databaseId": 1, "name": "Node TypeScript Build and Test (ubuntu-latest)", "conclusion": "failure", "steps": [{"name": "Enforce 100ms budget for changed unit tests", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 127
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node TypeScript Build and Test (ubuntu-latest) → Enforce 100ms budget for changed unit tests → none → RERUN-DONT-FIX"* ]]
}

@test "investigates a timing-budget breach retained by isolated median rechecks" {
  fixture="$BATS_TEST_TMPDIR/timing-budget-median-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/timing-budget-median",
  "jobs": [
    {"databaseId": 18, "name": "Node Unit Timing Budget", "conclusion": "failure", "steps": [{"name": "Enforce 100ms budget for changed unit tests", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 125
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node Unit Timing Budget → Enforce 100ms budget for changed unit tests → none → INVESTIGATE"* ]]
  [[ "$output" != *"Node Unit Timing Budget"*"RERUN-DONT-FIX"* ]]
}

@test "investigates an incomplete timing-budget isolated recheck" {
  fixture="$BATS_TEST_TMPDIR/timing-budget-incomplete-recheck-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/timing-budget-incomplete-recheck",
  "jobs": [
    {"databaseId": 22, "name": "Node Unit Timing Budget", "conclusion": "failure", "steps": [{"name": "Enforce 100ms budget for changed unit tests", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 126
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node Unit Timing Budget → Enforce 100ms budget for changed unit tests → none → INVESTIGATE"* ]]
  [[ "$output" != *"Node Unit Timing Budget"*"RERUN-DONT-FIX"* ]]
}

@test "does not classify a plain XCTest assertion as a rerun flake" {
  fixture="$BATS_TEST_TMPDIR/xctest-assertion-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/xctest-assertion",
  "jobs": [
    {"databaseId": 5, "name": "XCTestRunner Simulator Tests", "conclusion": "failure", "steps": [{"name": "Run XCTestRunner integration tests", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 987
  [ "$status" -eq 0 ]
  [[ "$output" == *"XCTestRunner Simulator Tests → Run XCTestRunner integration tests → XCTAssertEqual failed"*"→ UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "classifies the JUnit emulator display name as a known advisory flake" {
  fixture="$BATS_TEST_TMPDIR/junit-emulator-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-emulator",
  "jobs": [
    {"databaseId": 6, "name": "Run JUnit Runner Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run AutoMobile tests that require emulator", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 654
  [ "$status" -eq 0 ]
  [[ "$output" == *"Run JUnit Runner Emulator Tests → Run AutoMobile tests that require emulator → none → RERUN-DONT-FIX"* ]]
}

@test "classifies anchored XCTestRunner caret-probe and Xcode launch timing as advisory flakes" {
  fixture="$BATS_TEST_TMPDIR/xctest-ui-timing-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/xctest-ui-timing",
  "jobs": [
    {"databaseId": 44, "name": "XCTestRunner Simulator Tests", "conclusion": "failure", "steps": [{"name": "Run CtrlProxy iOS UI tests", "conclusion": "failure"}]}
  ]
}
JSON

  for message in \
    "2026-10-05T03:47:22.1307380Z /Users/runner/work/auto-mobile/auto-mobile/ios/control-proxy/Tests/CtrlProxyUITests/HierarchyIntegrationTests.swift:278: error: -[CtrlProxyUITests.HierarchyIntegrationTests testPressKeyForwardDeleteRemovesFollowingCharacter] : failed - first arrow_left press failed: arrow key was not sent: runner time budget exhausted at caret probe after 4363ms; retry" \
    "2026-10-04T15:43:10.4341440Z /Users/runner/work/auto-mobile/auto-mobile/ios/control-proxy/Tests/CtrlProxyUITests/HierarchyIntegrationTests.swift:38: error: -[CtrlProxyUITests.HierarchyIntegrationTests testScreenshotMatchesNativeDimensionsOnOddWidthDevice] : Failed to launch <XCUIApplicationImpl: 0x102ba7800 dev.jasonpearson.automobile.ctrlproxy at /private/tmp/automobile-ctrl-proxy/Build/Products/Debug-iphonesimulator/AutoMobileTest.app> via Xcode: Timed out while launching application via Xcode."; do
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_XCTEST_LOG="$message" bash "$SCRIPT" 9565
    [ "$status" -eq 0 ]
    [[ "$output" == *"XCTestRunner Simulator Tests → Run CtrlProxy iOS UI tests → none → RERUN-DONT-FIX"* ]]
    [[ "$output" == *"non-required, rerun; #9565"* ]]
  done
}

@test "does not classify an XCTestRunner session heartbeat failure as a rerun flake" {
  fixture="$BATS_TEST_TMPDIR/xctest-ui-timing-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/xctest-ui-timing",
  "jobs": [
    {"databaseId": 44, "name": "XCTestRunner Simulator Tests", "conclusion": "failure", "steps": [{"name": "Run CtrlProxy iOS UI tests", "conclusion": "failure"}]}
  ]
}
JSON

  message="error: session ownership heartbeat failed: The token no longer owns session 5d4881bf-a0e1-4636-b64a-51d1c73f525b's liveness. Re-claim with a fresh token and --claim-liveness-ownership, or stop the keeper."
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_XCTEST_LOG="$message" bash "$SCRIPT" 9565
  [ "$status" -eq 0 ]
  [[ "$output" == *"XCTestRunner Simulator Tests → Run CtrlProxy iOS UI tests → none → UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "does not classify XCTestRunner product assertions or unanchored timing text as rerun flakes" {
  fixture="$BATS_TEST_TMPDIR/xctest-ui-timing-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/xctest-ui-timing",
  "jobs": [
    {"databaseId": 44, "name": "XCTestRunner Simulator Tests", "conclusion": "failure", "steps": [{"name": "Run CtrlProxy iOS UI tests", "conclusion": "failure"}]}
  ]
}
JSON

  for message in \
    "2026-10-05T02:44:15.5935830Z /Users/runner/work/auto-mobile/auto-mobile/ios/control-proxy/Sources/CtrlProxy/GesturePerformer.swift:1792: error: -[CtrlProxyUITests.HierarchyIntegrationTests testPressKeyForwardDeleteRemovesFollowingCharacter] : failed: caught error: \"gestureFailed(\"Forward delete unavailable: could not verify the caret position; use text replacement instead\")\"" \
    "2026-10-05T03:49:57.4071890Z /Users/runner/work/auto-mobile/auto-mobile/ios/control-proxy/Tests/CtrlProxyUITests/HierarchyIntegrationTests.swift:354: error: -[CtrlProxyUITests.HierarchyIntegrationTests testHierarchyIncludesTypedTextInputsMissingFromSnapshotTree] : failed - Element 'secure-field' did not gain keyboard focus" \
    "runner time budget exhausted at caret probe" \
    "Timed out while launching application via Xcode"; do
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_XCTEST_LOG="$message" bash "$SCRIPT" 9565
    [ "$status" -eq 0 ]
    [[ "$output" == *"XCTestRunner Simulator Tests → Run CtrlProxy iOS UI tests → none → UNKNOWN"* ]]
    [[ "$output" != *"RERUN-DONT-FIX"* ]]
  done
}

@test "does not let a keyboard-focus assertion mask an XCTestRunner session heartbeat failure" {
  fixture="$BATS_TEST_TMPDIR/xctest-ui-timing-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/xctest-ui-timing",
  "jobs": [
    {"databaseId": 44, "name": "XCTestRunner Simulator Tests", "conclusion": "failure", "steps": [{"name": "Run CtrlProxy iOS UI tests", "conclusion": "failure"}]}
  ]
}
JSON

  message="error: session ownership heartbeat failed: The token no longer owns session 5d4881bf-a0e1-4636-b64a-51d1c73f525b's liveness. Re-claim with a fresh token and --claim-liveness-ownership, or stop the keeper."
  message+=$'\n'
  message+="2026-10-05T03:49:57.4071890Z /Users/runner/work/auto-mobile/auto-mobile/ios/control-proxy/Tests/CtrlProxyUITests/HierarchyIntegrationTests.swift:354: error: -[CtrlProxyUITests.HierarchyIntegrationTests testHierarchyIncludesTypedTextInputsMissingFromSnapshotTree] : failed - Element 'secure-field' did not gain keyboard focus"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_XCTEST_LOG="$message" bash "$SCRIPT" 9565
  [ "$status" -eq 0 ]
  [[ "$output" == *"XCTestRunner Simulator Tests → Run CtrlProxy iOS UI tests → none → UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "keeps Playground getAndroid runner-connect separate from boot flakes" {
  fixture="$BATS_TEST_TMPDIR/playground-runner-connect-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-runner-connect",
  "jobs": [
    {"databaseId": 35, "name": "Run Playground Automobile Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run ./.github/actions/android-emulator", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 7785
  [ "$status" -eq 0 ]
  [[ "$output" == *"Run Playground Automobile Emulator Tests → Run ./.github/actions/android-emulator → none → INVESTIGATE"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "classifies the combined Android emulator job's boot flake and runner-connect (#10891)" {
  fixture="$BATS_TEST_TMPDIR/combined-emulator-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-emulator-combined",
  "jobs": [
    {"databaseId": 6, "name": "Run Android Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run ./.github/actions/android-emulator", "conclusion": "failure"}]},
    {"databaseId": 35, "name": "Run Android Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run ./.github/actions/android-emulator", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 7786
  [ "$status" -eq 0 ]
  [[ "${lines[0]}" == *"Run Android Emulator Tests → Run ./.github/actions/android-emulator → none → RERUN-DONT-FIX"* ]]
  [[ "${lines[1]}" == *"Run Android Emulator Tests → Run ./.github/actions/android-emulator → none → INVESTIGATE"* ]]
}

@test "does not classify a Playground runner-health failure as runner-connect" {
  fixture="$BATS_TEST_TMPDIR/playground-runner-health-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-runner-health",
  "jobs": [
    {"databaseId": 36, "name": "Run Playground Automobile Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run ./.github/actions/android-emulator", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 7785
  [ "$status" -eq 0 ]
  [[ "$output" == *"Run Playground Automobile Emulator Tests → Run ./.github/actions/android-emulator → none → UNKNOWN"* ]]
}
@test "reads job logs on gh < 2.101.0 that lacks --allow-escape-sequences" {
  # Feature detection must OMIT the flag on an older gh that rejects it as an
  # unknown flag, or every job-log read would fail there and log-based
  # signatures would silently stop matching. Same fixture as above, older client.
  fixture="$BATS_TEST_TMPDIR/junit-emulator-old-gh-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-emulator",
  "jobs": [
    {"databaseId": 6, "name": "Run JUnit Runner Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run AutoMobile tests that require emulator", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_GH_ALLOW_ESCAPE=unsupported bash "$SCRIPT" 656
  [ "$status" -eq 0 ]
  [[ "$output" == *"Run JUnit Runner Emulator Tests → Run AutoMobile tests that require emulator → none → RERUN-DONT-FIX"* ]]
}

@test "classifies the terminal Android emulator retry instead of attempt one's flake" {
  fixture="$BATS_TEST_TMPDIR/junit-emulator-terminal-regression-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-terminal-regression",
  "jobs": [
    {"databaseId": 31, "name": "Run JUnit Runner Emulator Tests", "conclusion": "failure", "steps": [{"name": "Boot and test Emulator (Retry)", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 655
  [ "$status" -eq 0 ]
  [[ "$output" == *"Run JUnit Runner Emulator Tests → Boot and test Emulator (Retry) → none → UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "does not classify ambiguous markerless emulator retry diagnostics as a known flake" {
  fixture="$BATS_TEST_TMPDIR/junit-emulator-markerless-retry-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-markerless-retry",
  "jobs": [
    {"databaseId": 32, "name": "Run JUnit Runner Emulator Tests", "conclusion": "failure", "steps": [{"name": "Boot and test Emulator (Retry)", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 658
  [ "$status" -eq 0 ]
  [[ "$output" == *"Run JUnit Runner Emulator Tests → Boot and test Emulator (Retry) → none → UNKNOWN"* ]]
  [[ "$output" == *"log predates the retry marker"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "does not classify a terminal iOS regression behind a stale attempt-one IDR flake" {
  fixture="$BATS_TEST_TMPDIR/ios-device-capture-terminal-regression-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/ios-terminal-regression",
  "jobs": [
    {"databaseId": 33, "name": "iOS Device Capture to WHEP", "conclusion": "failure", "steps": [{"name": "Run iOS device capture", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 660
  [ "$status" -eq 0 ]
  [[ "$output" == *"iOS Device Capture to WHEP → Run iOS device capture → none → UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "does not classify exhausted iOS discovery after the second attempt as a flake" {
  fixture="$BATS_TEST_TMPDIR/ios-discovery-exhausted-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/ios-discovery",
  "jobs": [
    {"databaseId": 37, "name": "iOS Device Capture to WHEP", "conclusion": "failure", "steps": [{"name": "Run iOS device capture", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 662
  [ "$status" -eq 0 ]
  [[ "$output" == *"iOS Device Capture to WHEP → Run iOS device capture → none → UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "does not classify an echoed retry marker as an executed retry" {
  fixture="$BATS_TEST_TMPDIR/ios-device-capture-never-retried-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/ios-retry-never-executed",
  "jobs": [
    {"databaseId": 34, "name": "iOS Device Capture to WHEP", "conclusion": "failure", "steps": [{"name": "Run iOS device capture", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 661
  [ "$status" -eq 0 ]
  [[ "$output" == *"iOS Device Capture to WHEP → Run iOS device capture → none → UNKNOWN"* ]]
  [[ "$output" == *"retry attempt never executed"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "uses a known flake annotation from the second page" {
  fixture="$BATS_TEST_TMPDIR/paginated-annotations-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/paginated-annotations",
  "jobs": [
    {"databaseId": 30, "name": "Run JUnit Runner Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run AutoMobile tests that require emulator", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 656
  [ "$status" -eq 0 ]
  [[ "$output" == *"sys.boot_completed is not 1 → RERUN-DONT-FIX"* ]]
}

@test "classifies timed out jobs and failed timed out steps" {
  fixture="$BATS_TEST_TMPDIR/timed-out-job-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/timed-out-job",
  "jobs": [
    {"databaseId": 40, "name": "Unexpected Timeout Job", "conclusion": "timed_out", "steps": [{"name": "Wait for service", "conclusion": "timed_out"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 657
  [ "$status" -eq 0 ]
  [[ "$output" == *"Unexpected Timeout Job → Wait for service → none → UNKNOWN"* ]]
  [[ "$output" != *"No failed or cancelled jobs"* ]]
}

@test "classifies startup failure jobs" {
  fixture="$BATS_TEST_TMPDIR/startup-failure-job-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/startup-failure-job",
  "jobs": [
    {"databaseId": 41, "name": "Unexpected Startup Failure", "conclusion": "startup_failure", "steps": []}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 658
  [ "$status" -eq 0 ]
  [[ "$output" == *"Unexpected Startup Failure → none → none → UNKNOWN"* ]]
  [[ "$output" != *"No failed or cancelled jobs"* ]]
}

@test "does not mark Node Tests advisory-only when a matrix host integration job also fails" {
  fixture="$BATS_TEST_TMPDIR/node-matrix-hard-and-advisory-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/node-matrix-hard-and-advisory",
  "jobs": [
    {"databaseId": 1, "name": "Node Unit Timing Budget", "conclusion": "failure", "steps": [{"name": "Enforce 100ms budget for changed unit tests", "conclusion": "failure"}]},
    {"databaseId": 42, "name": "Node Host Integration Tests (ubuntu-latest)", "conclusion": "failure", "steps": [{"name": "Run host integration", "conclusion": "failure"}]},
    {"databaseId": 2, "name": "Node Tests", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 659
  [ "$status" -eq 0 ]
  [[ "$output" == *"Node Tests → Check results → none → UNKNOWN — no signature match, investigate"* ]]
  [[ "$output" != *"Node Tests → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "does not classify a JUnit assertion in Playground Emulator Tests as an advisory flake" {
  fixture="$BATS_TEST_TMPDIR/playground-emulator-assertion-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/playground-emulator-assertion",
  "jobs": [
    {"databaseId": 9, "name": "Run Playground Automobile Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run AutoMobile tests that require emulator", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 912
  [ "$status" -eq 0 ]
  [[ "$output" == *"Run Playground Automobile Emulator Tests → Run AutoMobile tests that require emulator → expect(received).toBe(expected) ... some product assertion failed → UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "marks Android as upstream-only when Playground Automobile Emulator is its only failure" {
  fixture="$BATS_TEST_TMPDIR/android-advisory-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-emulator",
  "jobs": [
    {"databaseId": 7, "name": "Run Playground Automobile Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run AutoMobile tests that require emulator", "conclusion": "failure"}]},
    {"databaseId": 8, "name": "Android", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 321
  [ "$status" -eq 0 ]
  [[ "$output" == *"Android → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "does not mark Android advisory-only when Build CtrlProxy APK also fails" {
  fixture="$BATS_TEST_TMPDIR/android-hard-and-advisory-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-hard-and-advisory",
  "jobs": [
    {"databaseId": 7, "name": "Run Playground Automobile Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run AutoMobile tests that require emulator", "conclusion": "failure"}]},
    {"databaseId": 11, "name": "Build CtrlProxy APK", "conclusion": "failure", "steps": [{"name": "Build Android APK", "conclusion": "failure"}]},
    {"databaseId": 8, "name": "Android", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 322
  [ "$status" -eq 0 ]
  [[ "$output" == *"Android → Check results → none → UNKNOWN — no signature match, investigate"* ]]
  [[ "$output" != *"Android → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "does not mark Android advisory-only when Android Emulator Compile Smoke also fails" {
  fixture="$BATS_TEST_TMPDIR/android-compile-smoke-hard-and-advisory-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/android-compile-smoke-hard",
  "jobs": [
    {"databaseId": 7, "name": "Run Playground Automobile Emulator Tests", "conclusion": "failure", "steps": [{"name": "Run AutoMobile tests that require emulator", "conclusion": "failure"}]},
    {"databaseId": 12, "name": "Android Emulator Compile Smoke", "conclusion": "failure", "steps": [{"name": "Compile test sources", "conclusion": "failure"}]},
    {"databaseId": 8, "name": "Android", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 323
  [ "$status" -eq 0 ]
  [[ "$output" == *"Android → Check results → none → UNKNOWN — no signature match, investigate"* ]]
  [[ "$output" != *"Android → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "does not mark iOS advisory-only when matrix Playground Tests also fails" {
  fixture="$BATS_TEST_TMPDIR/ios-hard-and-advisory-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/ios-playground-hard-failure",
  "jobs": [
    {"databaseId": 12, "name": "XCTestRunner Simulator Tests", "conclusion": "failure", "steps": [{"name": "Run XCTestRunner integration tests", "conclusion": "failure"}]},
    {"databaseId": 13, "name": "iOS Playground Tests (iPhone 17)", "conclusion": "failure", "steps": [{"name": "Run Playground tests", "conclusion": "failure"}]},
    {"databaseId": 14, "name": "iOS", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 323
  [ "$status" -eq 0 ]
  [[ "$output" == *"iOS → Check results → none → UNKNOWN — no signature match, investigate"* ]]
  [[ "$output" != *"iOS → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "does not mark iOS advisory-only even when it is the only failure (no advisory lane left in the gate)" {
  fixture="$BATS_TEST_TMPDIR/ios-simulator-only-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/ios-simulator-only-failure",
  "jobs": [
    {"databaseId": 20, "name": "XCTestRunner Simulator Tests", "conclusion": "failure", "steps": [{"name": "Run XCTestRunner integration tests", "conclusion": "failure"}]},
    {"databaseId": 21, "name": "iOS", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 324
  [ "$status" -eq 0 ]
  [[ "$output" == *"iOS → Check results → none → UNKNOWN — no signature match, investigate"* ]]
  [[ "$output" != *"iOS → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "does not mark WebRTC upstream-only when the publisher lane fails" {
  fixture="$BATS_TEST_TMPDIR/webrtc-advisory-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/webrtc-capture",
  "jobs": [
    {"databaseId": 15, "name": "WebRTC Publisher Integration (MediaMTX)", "conclusion": "failure", "steps": [{"name": "Run MediaMTX integration", "conclusion": "failure"}]},
    {"databaseId": 16, "name": "iOS Device Capture to WHEP", "conclusion": "failure", "steps": [{"name": "Run iOS capture", "conclusion": "failure"}]},
    {"databaseId": 17, "name": "WebRTC", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 324
  [ "$status" -eq 0 ]
  [[ "$output" == *"WebRTC → Check results → none → UNKNOWN — no signature match, investigate"* ]]
  [[ "$output" != *"WebRTC → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

@test "marks WebRTC upstream-only when only an iOS capture lane fails" {
  fixture="$BATS_TEST_TMPDIR/webrtc-ios-advisory-run.json"
  cat > "$fixture" <<'JSON'
{
  "headBranch": "work/webrtc-capture",
  "jobs": [
    {"databaseId": 16, "name": "iOS Device Capture to WHEP", "conclusion": "failure", "steps": [{"name": "Run iOS capture", "conclusion": "failure"}]},
    {"databaseId": 17, "name": "WebRTC", "conclusion": "failure", "steps": [{"name": "Check results", "conclusion": "failure"}]}
  ]
}
JSON

  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" bash "$SCRIPT" 325
  [ "$status" -eq 0 ]
  [[ "$output" == *"WebRTC → Check results → none → CHECK-UPSTREAM-FIRST"* ]]
}

startup_fixture() {
  local job="$1"
  jq -n --arg job "$job" '{headBranch:"work/ci", jobs:[{databaseId:45,name:$job,conclusion:"failure",steps:[{name:"Create AVD and generate snapshot for caching",conclusion:"failure"}]}]}' > "$FIXTURE"
}

@test "JUnit emulator startup log classifies without an executed retry" {
  startup_fixture "Run JUnit Runner Emulator Tests"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_EMULATOR_LOG=$'Warning: Error on ZipFile unknown archive\nerror: could not connect to TCP port 5554: Connection refused' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — emulator start-up infra failure"* ]]
}

@test "Playground emulator connection refusal and ZipFile each classify" {
  startup_fixture "Run Playground Automobile Emulator Tests"
  for message in 'could not connect to TCP port 5554: Connection refused' 'Error on ZipFile unknown archive'; do
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_EMULATOR_LOG="$message" bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — emulator start-up infra failure"* ]]
  done
}

@test "JUnit connection refusal and ZipFile each classify with ANSI log text" {
  startup_fixture "Run JUnit Runner Emulator Tests"
  for message in 'could not connect to TCP port 5554: Connection refused' 'Error on ZipFile unknown archive'; do
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_EMULATOR_LOG=$'\033[31m'"$message"$'\033[0m' bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — emulator start-up infra failure"* ]]
  done
}

@test "unrelated Node job cannot inherit emulator startup signatures" {
  startup_fixture "Node Unit Tests"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_EMULATOR_LOG=$'Error on ZipFile unknown archive\ncould not connect to TCP port 5554: Connection refused' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

runner_shutdown_fixture() {
  local job="$1"
  jq -n --arg job "$job" '{headBranch:"work/ci", jobs:[{databaseId:46,name:$job,conclusion:"failure",steps:[{name:"Run build/test lane",conclusion:"failure"}]}]}' > "$FIXTURE"
}

# Real capture from #10015 (runs 37396277713 and 37398684911).
RUNNER_SHUTDOWN_LOG=$'##[error]The runner has received a shutdown signal. This can happen when the runner service is stopped, or a manually started runner is canceled.\n##[error]Process completed with exit code 143.'

@test "classifies a hosted runner shutdown signal as a rerun infrastructure failure on any job" {
  for job in "Node TypeScript Build and Test (ubuntu-latest)" "JUnit Runner Kotlin Consumer Compatibility"; do
    runner_shutdown_fixture "$job"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="$RUNNER_SHUTDOWN_LOG" bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — hosted runner shut down mid-job (exit 143), infrastructure failure"* ]]
    [[ "$output" != *"UNKNOWN"* ]]
  done
}

@test "classifies a runner shutdown signal in a timestamped ANSI log line" {
  runner_shutdown_fixture "Node TypeScript Build and Test (ubuntu-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG=$'2026-10-06T01:02:03.4567890Z \033[31m'"$RUNNER_SHUTDOWN_LOG"$'\033[0m' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — hosted runner shut down mid-job"* ]]
}

@test "does not classify a bare exit code 143 without the runner shutdown message" {
  runner_shutdown_fixture "Node TypeScript Build and Test (ubuntu-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG=$'expect(received).toBe(expected) ... someRealRegression assertion failed\n##[error]Process completed with exit code 143.' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

# Gradle resolution failure shape from #16791 (run 41777981835).
MAVEN_CENTRAL_403_LOG=$'2026-11-04T05:20:11.1234567Z A problem occurred configuring root project \'auto-mobile-android\'.\n> Could not resolve all files for configuration \':classpath\'.\n   > Could not resolve org.ow2.asm:asm:9.9.\n      > Could not GET \'https://repo.maven.apache.org/maven2/org/ow2/asm/asm/9.9/asm-9.9.pom\'. Received status code 403 from server: Forbidden'

@test "classifies a Maven Central 403 Forbidden during Gradle resolution as a rerun (#16791)" {
  for job in "SDK Debug Inspector Consumer" "Kotlin Code Coverage"; do
    runner_shutdown_fixture "$job"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="$MAVEN_CENTRAL_403_LOG" bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — Maven Central returned 403 Forbidden"* ]]
    [[ "$output" != *"UNKNOWN"* ]]
  done
}

@test "does not classify a 403 Forbidden from a non-Maven-Central host as the Maven Central flake" {
  runner_shutdown_fixture "SDK Debug Inspector Consumer"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="${MAVEN_CENTRAL_403_LOG//repo.maven.apache.org/maven.example.com}" bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
  [[ "$output" != *"Maven Central returned 403"* ]]
}

# Gradle resolution of a Robolectric jar rate-limited by Maven Central (run 41799019138).
MAVEN_CENTRAL_429_LOG=$'2026-11-04T08:25:42.8530004Z    > Could not resolve all files for configuration \':protoviewer:robolectricAndroidAll34\'.\n      > Could not download android-all-instrumented-14-robolectric-10818077-i7.jar\n               > Could not GET \'https://repo.maven.apache.org/maven2/org/robolectric/android-all-instrumented/14-robolectric-10818077-i7/android-all-instrumented-14-robolectric-10818077-i7.jar\'.\n                  > Received status code 429 from server: Too Many Requests'

@test "classifies a Maven Central 429 during Gradle resolution as a rerun (#16802)" {
  for job in "Run CtrlProxy Unit Tests" "Kotlin Code Coverage"; do
    runner_shutdown_fixture "$job"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="$MAVEN_CENTRAL_429_LOG" bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — Maven Central returned 429 Too Many Requests"* ]]
    [[ "$output" != *"UNKNOWN"* ]]
  done
}

@test "does not classify a 429 from a non-Maven-Central host as the Maven Central flake" {
  runner_shutdown_fixture "Run CtrlProxy Unit Tests"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="${MAVEN_CENTRAL_429_LOG//repo.maven.apache.org/maven.example.com}" bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
}

# Robolectric android-all download failure shape from #16802 (run 41789949312).
ROBOLECTRIC_FETCH_LOG=$'2026-11-04T07:09:55.9539251Z AutoMobileSDKFirstActivityTapTrackingTest > classMethod FAILED\n2026-11-04T07:09:55.9669437Z     java.lang.AssertionError at MavenArtifactFetcher.java:130\n2026-11-04T07:09:55.9800000Z         Caused by: java.util.concurrent.ExecutionException at AbstractFuture.java:168\n2026-11-04T07:09:55.9962332Z             Caused by: java.io.IOException at HttpURLConnection.java:2034'

@test "investigates a Robolectric MavenArtifactFetcher IOException instead of rerunning it (#16808)" {
  for job in "Kotlin Code Coverage" "Run CtrlProxy Unit Tests"; do
    runner_shutdown_fixture "$job"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="$ROBOLECTRIC_FETCH_LOG" bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"INVESTIGATE — Robolectric tried to download its own android-all jar"* ]]
    [[ "$output" != *"RERUN-DONT-FIX"* ]]
    [[ "$output" != *"UNKNOWN"* ]]
  done
}

@test "does not classify a MavenArtifactFetcher assertion without the IOException cause as the download flake" {
  runner_shutdown_fixture "Kotlin Code Coverage"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="${ROBOLECTRIC_FETCH_LOG//java.io.IOException/java.lang.SecurityException}" bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
  [[ "$output" != *"download its own android-all jar"* ]]
}

# Unit-shard infra retry (#10583): lines as scripts/test-ts.sh prints them.
@test "reruns a calibrated contended unit timeout before the both-attempts signature" {
  for job in "Node Unit Tests (ubuntu-latest)" "Node TypeScript Build and Test (windows-latest)" "TypeScript Code Coverage" "TypeScript Code Coverage (1/2)"; do
    runner_shutdown_fixture "$job"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" \
      FAKE_RUNNER_LOG=$'RUNNER-CONTENDED: unit shard 0 hit its 720s wall-clock budget after a retry on a starved runner (probe slowdown 8x >= 4x); not retrying on the same runner. Re-run the job to get a fresh runner.\nTIMEOUT: unit shard 0 exceeded its wall-clock budget after a retry' bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — runner starved (calibration probe slowdown above threshold), not a code regression"* ]]
    [[ "$output" != *"INVESTIGATE"* ]]
  done
}

@test "reruns suspected runner starvation before the plain timeout signature for both Node jobs" {
  for job in "Node Unit Tests (ubuntu-latest)" "Node TypeScript Build and Test (windows-latest)" "TypeScript Code Coverage" "TypeScript Code Coverage (1/2)"; do
    runner_shutdown_fixture "$job"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" \
      FAKE_RUNNER_LOG=$'TIMEOUT: unit shard 0 exceeded its wall-clock budget after a retry\nRUNNER-STARVED-SUSPECTED: all 3 unit shards hit the 720 s wall-clock budget on both attempts (worst probe slowdown 2x); every shard being slow on a retried runner points at a starved runner, not a code regression.' bash "$SCRIPT" 123
    [ "$status" -eq 0 ]
    [[ "$output" == *"RERUN-DONT-FIX — every shard timed out on both attempts, treat as runner starvation; rerun the job once on a fresh runner; if it recurs on the rerun, investigate"* ]]
    [[ "$output" != *"INVESTIGATE"* ]]
  done
}

@test "investigates a unit shard that timed out on both attempts of its infra retry" {
  runner_shutdown_fixture "Node Unit Tests (ubuntu-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG=$'RETRY: unit shard 2 hit its 720s wall-clock budget (exit 124) after 721s; retrying once with the same budget\nTIMEOUT: unit shard 2 exceeded its wall-clock budget after a retry\ntest-ts: unit shards total wall=1450s status=124 retried=1' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"INVESTIGATE — unit shard hit its wall budget on both attempts of the in-job infra retry"* ]]
}

@test "investigates a Windows unit shard timeout in the required Windows build job (#10894)" {
  runner_shutdown_fixture "Node TypeScript Build and Test (windows-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG=$'TIMEOUT: unit shard 1 exceeded its wall-clock budget after a retry' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"INVESTIGATE — unit shard hit its wall budget on both attempts of the in-job infra retry"* ]]
}

@test "investigates a unit shard killed by a signal on both attempts of its infra retry" {
  runner_shutdown_fixture "Node Unit Tests (ubuntu-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG=$'RETRY: unit shard 0 was killed by signal 9 (exit 137) after 300s; retrying once with the same budget\nFAIL: unit shard 0 exited with status 137 after a retry' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"INVESTIGATE — unit shard was killed by a signal on both attempts of the in-job infra retry"* ]]
}

@test "does not join an ordinary build unit failure to later passing retry text" {
  runner_shutdown_fixture "Node TypeScript Build and Test (ubuntu-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" \
    FAKE_RUNNER_LOG=$'FAIL: unit shard 1 exited with status 1\n(pass) BindingAcquisition back-out retry > timer failure leaves inspectable cleanup with no task, after a retry=true [1.96ms]' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" != *"infra retry"* ]]
}

@test "does not join an ordinary unit failure to later passing retry text" {
  runner_shutdown_fixture "Node Unit Tests (ubuntu-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" \
    FAKE_RUNNER_LOG=$'FAIL: unit shard 1 exited with status 1\n(pass) BindingAcquisition back-out retry > timer failure leaves inspectable cleanup with no task, after a retry=true [1.96ms]' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" != *"infra retry"* ]]
}

@test "does not join an ordinary coverage failure to later passing retry text" {
  runner_shutdown_fixture "TypeScript Code Coverage"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" \
    FAKE_RUNNER_LOG=$'FAIL: coverage shard 1/3 exited with status 1\n(pass) BindingAcquisition back-out retry > timer failure leaves inspectable cleanup with no task, after a retry=true [1.96ms]' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" != *"infra retry"* ]]
}

@test "does not classify an ordinary unit shard failure or a passing retry as a retry signature" {
  runner_shutdown_fixture "Node Unit Tests (ubuntu-latest)"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG=$'RETRY: unit shard 0 hit its 720s wall-clock budget (exit 124) after 721s; retrying once with the same budget\ntest-ts: unit shard 0 passed on its retry\nFAIL: unit shard 1 exited with status 1' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
  [[ "$output" != *"infra retry"* ]]
}

@test "coverage unit gate preserves timing flap versus confirmed regression classification" {
  local id verdict
  for pair in '1 RERUN-DONT-FIX' '18 INVESTIGATE' '22 INVESTIGATE' '4 UNKNOWN'; do
    read -r id verdict <<< "$pair"
    jq -n --argjson id "$id" '{jobs:[{databaseId:$id,name:"TypeScript Code Coverage",conclusion:"failure",steps:[{name:"Unit gate",conclusion:"failure"}]}]}' > "$FIXTURE"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" bash "$SCRIPT" 127
    [ "$status" -eq 0 ]
    [[ "$output" == *"TypeScript Code Coverage → Unit gate → "*" → $verdict"* ]]
  done
}

@test "coverage infra retries preserve investigate verdicts without weakening ordinary assertion failures" {
  # The lane runs in "TypeScript Code Coverage (N/2)" part jobs (#16377).
  for job in "TypeScript Code Coverage" "TypeScript Code Coverage (2/2)"; do
    runner_shutdown_fixture "$job"
    for diagnostic in 'TIMEOUT: coverage shard 3 exceeded its wall-clock budget after a retry' 'FAIL: coverage shard 3 exited with status 137 after a retry'; do
      run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG="$diagnostic" bash "$SCRIPT" 123
      [ "$status" -eq 0 ]
      [[ "$output" == *"INVESTIGATE"* ]]
      [[ "$output" == *"both attempts of the in-job infra retry"* ]]
      [[ "$output" != *"RERUN-DONT-FIX"* ]]
    done
  done
  runner_shutdown_fixture "TypeScript Code Coverage"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" FAKE_RUNNER_LOG='FAIL: coverage shard 1 exited with status 1' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"UNKNOWN"* ]]
}

@test "coverage first samples without rerunnable identities require investigation" {
  runner_shutdown_fixture "TypeScript Code Coverage"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$FIXTURE" \
    FAKE_RUNNER_LOG=$'Test exceeded 100ms: fixture (150.00ms)\nFAIL: fixture | FAIL (not re-runnable; first sample stands) | first sample: 150.00ms | re-run samples: none | median: not computed' bash "$SCRIPT" 123
  [ "$status" -eq 0 ]
  [[ "$output" == *"INVESTIGATE — instrumented first sample has no plain isolated recheck"* ]]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "a GitHub release download 5xx classifies as infrastructure, not UNKNOWN (#17624)" {
  fixture="$BATS_TEST_TMPDIR/issue-17624-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":65,"name":"Fast Validation","conclusion":"failure","steps":[{"name":"Run fast validation checks","conclusion":"failure"}]}]}
JSON
  # ktfmt.log as the 2026-11-09 outage left it (reconstructed from the lines
  # quoted in #17624): curl's 504s, then the URL.
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$FIXTURE_DIR/github-release-504-ktfmt.log" bash "$SCRIPT" 608
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — pre-#17624"* ]]

  # The installer's own marker, which the Fast Validation summary now echoes.
  log="$BATS_TEST_TMPDIR/marker.log"
  printf '%s\n' 'FAIL ktfmt           81234ms (log: /tmp/fast-validate/ktfmt.log)' \
    '     [ktfmt] UPSTREAM-DOWNLOAD-FAILURE: https://github.com/facebook/ktfmt/releases/download/v0.65/ktfmt-0.65-with-dependencies.jar failed after 6 attempts (last error: curl: (22) The requested URL returned error: 504).' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 609
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — GitHub release asset download"* ]]

  # BATS output from the shfmt auto-install: URL first, then curl's 502.
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":65,"name":"BATS Shell Tests (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run BATS Unit Tests","conclusion":"failure"}]}]}
JSON
  printf '%s\n' '# Downloading shfmt from GitHub releases...' \
    '# URL: https://github.com/mvdan/sh/releases/download/v3.10.0/shfmt_v3.10.0_linux_amd64' \
    '# curl: (22) The requested URL returned error: 502' '# Failed to download shfmt binary' '# Failed to install shfmt' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 610
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — pre-#17624"* ]]
}

@test "a GitHub release download 404 is not classified as infrastructure (#17624)" {
  fixture="$BATS_TEST_TMPDIR/issue-17624-404-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":65,"name":"Fast Validation","conclusion":"failure","steps":[{"name":"Run fast validation checks","conclusion":"failure"}]}]}
JSON
  log="$BATS_TEST_TMPDIR/404.log"
  sed 's/error: 504/error: 404/' "$FIXTURE_DIR/github-release-504-ktfmt.log" > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 611
  [ "$status" -eq 0 ]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "a 5xx that recovered on retry does not mask a later failure (#17624)" {
  fixture="$BATS_TEST_TMPDIR/issue-17624-recovered-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":65,"name":"BATS Shell Tests (ubuntu-latest)","conclusion":"failure","steps":[{"name":"Run BATS Unit Tests","conclusion":"failure"}]}]}
JSON
  log="$BATS_TEST_TMPDIR/recovered.log"
  printf '%s\n' 'Downloading https://github.com/mvdan/sh/releases/download/v3.10.0/shfmt_v3.10.0_linux_amd64 (attempt 1/6)' \
    'curl: (22) The requested URL returned error: 504' 'Download failed (exit 22); retrying in 3s' \
    'Downloading https://github.com/mvdan/sh/releases/download/v3.10.0/shfmt_v3.10.0_linux_amd64 (attempt 2/6)' \
    'Cached shfmt_v3.10.0_linux_amd64 in /home/runner/.cache/auto-mobile/tools/shfmt/3.10.0/abc' \
    'not ok 12 new violation fails naming file and line' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 612
  [ "$status" -eq 0 ]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "a 5xx then a terminal checksum mismatch or 404 is not classified as infrastructure (#17624)" {
  fixture="$BATS_TEST_TMPDIR/issue-17624-terminal-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"work/ci","jobs":[{"databaseId":65,"name":"Fast Validation","conclusion":"failure","steps":[{"name":"Run fast validation checks","conclusion":"failure"}]}]}
JSON
  url='https://github.com/facebook/ktfmt/releases/download/v0.65/ktfmt-0.65-with-dependencies.jar'
  log="$BATS_TEST_TMPDIR/terminal.log"
  for terminal in \
    "Checksum mismatch for /home/runner/.local/bin/ktfmt.jar.partial.x: expected aba9, got 0000|Refusing to install ktfmt-0.65-with-dependencies.jar: its checksum does not match the pin." \
    "curl: (22) The requested URL returned error: 404|Download of ${url} failed with HTTP 404; not retrying. Check the pinned version and asset name."; do
    printf '%s\n' 'Fetching ktfmt JAR from GitHub Releases...' "Downloading ${url} (attempt 1/6)" \
      'curl: (22) The requested URL returned error: 504' 'Download failed (exit 22); retrying in 3s' \
      "Downloading ${url} (attempt 2/6)" "${terminal%%|*}" "${terminal#*|}" \
      "Failed to download ktfmt JAR from ${url}" > "$log"
    run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
      FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 613
    [ "$status" -eq 0 ]
    [[ "$output" != *"RERUN-DONT-FIX"* ]]
  done
}

@test "a ripgrep release download 5xx classifies as infrastructure, old and new installer (#17624)" {
  fixture="$BATS_TEST_TMPDIR/issue-17624-ripgrep-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":65,"name":"Run JUnit Runner Unit Tests","conclusion":"failure","steps":[{"name":"Install ripgrep","conclusion":"failure"}]}]}
JSON
  url='https://github.com/BurntSushi/ripgrep/releases/download/15.1.0/ripgrep-15.1.0-x86_64-unknown-linux-musl.tar.gz'
  # The pre-#17624 setup-ripgrep action: one curl, no retry (main, 07:28Z).
  log="$BATS_TEST_TMPDIR/ripgrep-legacy.log"
  printf '%s\n' '[setup-ripgrep] Platform: linux-x86_64' '[setup-ripgrep] Version: 15.1.0' \
    "[setup-ripgrep] Download URL: ${url}" '[setup-ripgrep] Install directory: /home/runner/.local/bin' \
    '[setup-ripgrep] Downloading ripgrep 15.1.0...' 'curl: (22) The requested URL returned error: 504' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 22.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 614
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — pre-#17624 setup-ripgrep"* ]]

  # The installer now routes through release_fetch_pinned and its marker.
  printf '%s\n' "[setup-ripgrep] Download URL: ${url}" '[setup-ripgrep] Fetching ripgrep 15.1.0 (sha256 1c92)...' \
    "Downloading ${url} (attempt 6/6)" 'curl: (22) The requested URL returned error: 504' \
    "UPSTREAM-DOWNLOAD-FAILURE: ${url} failed after 6 attempts (last error: curl: (22) The requested URL returned error: 504)." \
    "[setup-ripgrep] ERROR: Failed to download ripgrep from ${url}" > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 615
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — GitHub release asset download"* ]]

  # A new-installer 5xx that recovered must not match the legacy row.
  printf '%s\n' "[setup-ripgrep] Download URL: ${url}" '[setup-ripgrep] Fetching ripgrep 15.1.0 (sha256 1c92)...' \
    "Downloading ${url} (attempt 1/6)" 'curl: (22) The requested URL returned error: 504' \
    "Downloading ${url} (attempt 2/6)" 'Cached ripgrep-15.1.0-x86_64-unknown-linux-musl.tar.gz in /home/runner/.cache' \
    'not ok 3 a real regression' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 616
  [ "$status" -eq 0 ]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]
}

@test "a lychee release download 5xx classifies as infrastructure, old and new installer (#17641)" {
  url='https://github.com/lycheeverse/lychee/releases/download/lychee-v0.22.0/lychee-x86_64-unknown-linux-gnu.tar.gz'
  fixture="$BATS_TEST_TMPDIR/issue-17641-fast-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":65,"name":"Fast Validation","conclusion":"failure","steps":[{"name":"Install fast validation dependencies","conclusion":"failure"}]}]}
JSON
  local legacy_attempt=('Downloading lychee binary from GitHub releases...' "URL: ${url}"
    'curl: (22) The requested URL returned error: 504' 'Failed to download lychee binary' 'Installation failed!')
  # The pre-#17641 installer under install-fast-validation-deps.sh: both
  # wrapper attempts hit the 504 (main, 08:20Z).
  log="$BATS_TEST_TMPDIR/lychee-legacy.log"
  printf '%s\n' '[install-fast-validation-deps] install lychee (attempt 1/2, timeout 60s)' "${legacy_attempt[@]}" \
    '[install-fast-validation-deps] install lychee (attempt 2/2, timeout 60s)' "${legacy_attempt[@]}" \
    '[install-fast-validation-deps] ERROR: install lychee failed after 2 attempts' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 617
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — pre-#17641 lychee installer under install-fast-validation-deps.sh"* ]]

  # A legacy 504 that recovered on the wrapper's retry must not mask a later failure.
  printf '%s\n' "${legacy_attempt[@]}" '[install-fast-validation-deps] install lychee (attempt 2/2, timeout 60s)' \
    'lychee installed successfully' '[install-fast-validation-deps] Fast Validation dependencies ready' \
    'not ok 3 a real regression' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 618
  [ "$status" -eq 0 ]
  [[ "$output" != *"RERUN-DONT-FIX"* ]]

  # The installer now routes through release_fetch_pinned and its marker.
  printf '%s\n' "Fetching lychee 0.22.0 from GitHub releases..." "URL: ${url}" \
    "Downloading ${url} (attempt 6/6)" 'curl: (22) The requested URL returned error: 504' \
    "UPSTREAM-DOWNLOAD-FAILURE: ${url} failed after 6 attempts (last error: curl: (22) The requested URL returned error: 504)." \
    'Failed to download lychee binary' 'Installation failed!' > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 619
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — GitHub release asset download"* ]]

  # The merge link check ran the legacy installer directly, with no wrapper.
  fixture="$BATS_TEST_TMPDIR/issue-17641-links-run.json"
  cat > "$fixture" <<'JSON'
{"headBranch":"main","jobs":[{"databaseId":65,"name":"Validate Documentation Links","conclusion":"failure","steps":[{"name":"Install Lychee","conclusion":"failure"}]}]}
JSON
  printf '%s\n' "${legacy_attempt[@]}" > "$log"
  run env PATH="$FAKE_BIN:$PATH" CLASSIFY_FIXTURE="$fixture" FAKE_ANNOTATION='Process completed with exit code 1.' \
    FAKE_ORDINARY_EXIT_LOG="$log" bash "$SCRIPT" 620
  [ "$status" -eq 0 ]
  [[ "$output" == *"RERUN-DONT-FIX — pre-#17641 lychee installer in the merge link check"* ]]
}
