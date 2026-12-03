# Hive environment

Hive workers on this repository start from an environment that already has the
base toolchain. `.hive/environment.yml` runs `scripts/hive/setup.sh` once as
root; Hive saves what it installs and starts later workers from that result. The
checkout, `~/.npm` and `~/.cache` are not saved, so a worker still runs
`bun install --frozen-lockfile` itself.

## What it installs

| Group                           | Tools                                                                                                | Pinned in                                          |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| apt                             | `unzip`, `jq`, `bc`, `gawk`, `shellcheck`, `ruby`, `libgl1`, `xmlstarlet`, `git-lfs`, `python3-venv` | not pinned; `apt-get update` runs first            |
| bun, `bunx`                     | bun                                                                                                  | `package.json` `packageManager`                    |
| ripgrep                         | `rg`                                                                                                 | `.github/actions/setup-ripgrep/ripgrep_version.sh` |
| shfmt                           | `shfmt`                                                                                              | `scripts/shellcheck/shfmt_version.sh`              |
| lychee (musl build)             | `lychee`                                                                                             | `scripts/lychee/lychee_version.sh`                 |
| ktfmt                           | `ktfmt` wrapper and fat JAR; running it needs a JDK                                                  | `scripts/ktfmt/ktfmt_version.sh`                   |
| bats-core (from source), uv, yq | `bats`, `uv`, `uvx`, `yq`                                                                            | `scripts/hive/pins.sh`                             |

Binaries go to `/usr/local/bin` (the ktfmt JAR to `/usr/local/lib/ktfmt`).
Downloads are verified against the SHA-256 in the pin file. bun's checksum comes
from the `SHASUMS256.txt` of the pinned release. The bats-core tag must resolve
to the pinned commit.

setup.sh holds no version numbers, so a bump is one edit in a pin file.
`test/bats/hive-environment-pins.bats` fails when setup.sh or verify-tools.sh
stops reading a pin or hard-codes a version. It also fails when the bats-core
pin differs from `scripts/ci/install-fast-validation-deps.sh`.

setup.sh also writes `PATH` and `HOME` to `/etc/environment` and
`/etc/profile.d/automobile.sh`, because Hive runs the setup with an empty
environment and background and hook shells need both. It supports Linux x86_64
only, and is safe to re-run on a machine that has part of the result.

## Verify

`scripts/hive/verify-tools.sh` prints each tool's version and exits non-zero
when a tool is missing or differs from its pin. Run it in a bare shell, as a
background shell would see the worker:

```bash
env -i bash scripts/hive/verify-tools.sh
```

Without `java`, ktfmt is checked by its wrapper and pinned JAR rather than its
printed version.

## Change a pin or the script

1. Edit the pin file (version and checksum together) or `scripts/hive/setup.sh`.
2. Run `shellcheck scripts/hive/*.sh` and `bats test/bats/hive-environment.bats test/bats/hive-environment-pins.bats`.
3. Merge to the default branch. Hive notices a changed `.hive/environment.yml`
   when a worker starts, and the first worker that starts on the default branch
   rebuilds the environment on top of the previous one. A pin-file bump leaves
   `environment.yml` unchanged, so it does not rebuild by itself: choose
   **Build environment** under Hive's Settings → Computers → Repository
   environments, or change the file (a comment counts).

See [Hive's repository environments](https://hive.codes/docs/configure/repository-setup.md)
for the file's keys and limits, and the
[devlog entry](../../devlog/2026-12-03-hive-environment-setup-script.md) for why the setup lives in a script.
