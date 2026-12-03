# Hive environment setup lives in a repository script

- Kind: decision
- Date: 2026-12-03
- Source: #19550, part of epic #19549
- Shaped: [Hive environment](../how-it-works/ci/hive-environment.md)

## Context

Every Hive worker started on the bare base image and spent 5 to 10 minutes
installing the same tools. The bun installer failed first for lack of `unzip`,
and unpinned installs drifted to bun 1.4.5 against `packageManager: bun@1.4.4`.

## Options

- Let each worker install what it needs, as before.
- Inline the install commands in `.hive/environment.yml`.
- Have `.hive/environment.yml` call a script in the repository.
- Build a snapshot by hand and attach it to the repository in Hive.

## Decision

`.hive/environment.yml` calls `scripts/hive/setup.sh`. Hive builds the file once
on the default branch and starts later workers from the saved result, and a
script, unlike inline YAML, is linted by shellcheck and tested with stubbed
BATS tests in CI. The script reads versions from the repository's existing pin
files, and a small `scripts/hive/pins.sh` covers the tools that had none.
A hand-made snapshot is not reviewable and is per-person.

## Consequences

A tool bump is one edit in a pin file, and a pin-sync test fails if the script
stops following it. A pin-file bump does not change `environment.yml`, so the
environment rebuilds only when that file changes or someone chooses Build
environment in Hive. The JDK, Android SDK and Gradle cache come in later steps
of the epic.
