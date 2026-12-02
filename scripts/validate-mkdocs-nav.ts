#!/usr/bin/env bun

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { load } from "js-yaml";
import { dropGitIgnored } from "./lib/gitIgnored";

const COPIED_FILES = new Set(["changelog.md", "contributing.md"]);
const EXCLUDED_FILES = new Set([
  "ai/structure.md",
  "ai/platforms.md",
  "ai/mcp-tools.md",
  "ai/vision-fallback-design.md",
  "ai/vision-model-research.md",
  "origin.md",
  "how-it-works/mcp/system-design.md",
  "how-it-works/mcp/vision-fallback.md",
  "how-it-works/plat/android/docker.md",
  // Internal Swift-6 rewrite working docs (status/resume guide + deferred-fixup
  // notes), not user-facing site pages — excluded like the other internal
  // how-it-works pages above rather than published to the MkDocs nav.
  "how-it-works/plat/ios/ctrlproxy-rewrite/README.md",
  "how-it-works/plat/ios/ctrlproxy-rewrite/STATUS.md",
  "how-it-works/plat/ios/ctrlproxy-rewrite/fixup-hierarchy-merger-geometry.md",
  "how-it-works/plat/ios/ctrlproxy-rewrite/golden-replay.md",
  "using/perf-analysis.md",
  // Author/design docs kept in the repo but intentionally off the site nav
  // (mirrors mkdocs.yml `not_in_nav`).
  "how-it-works/mcp/daemon/screen-control-mapping.md",
  "how-it-works/plat/android/system-tray-lookfor.md",
  "how-it-works/plat/android/accessibility-data-sensitive-windows.md",
  "how-it-works/plat/android/android-17-target-sdk-audit.md",
  "how-it-works/plat/android/android17-playground-audit.md",
  "how-it-works/plat/android/dependency-injection.md",
  "release/ios-simulator-continuity.md",
  "release/device-claims-registry-migration.md",
  "how-it-works/plat/ios/xctestrunner/ci-integration.md",
  // Test authoring stays off the nav until recording and authoring tests is easy.
  "using/ui-tests.md",
  "using/ui-tests-accessibility.md",
  "how-it-works/plat/android/junit-runner/index.md",
  // Store-required ProtoViewer URLs, linked from the store listing.
  "protoviewer/privacy.md",
  "protoviewer/support.md",
  "protoviewer/terms.md",
]);
// Copied files mirror root documents (lychee/deploy copy CHANGELOG.md into
// docs/), so their release-note text, which can legitimately mention "TODOs",
// is not docs-page TODO debt.
const TODO_IGNORED_FILES = new Set(["changelog.md", "contributing.md"]);

export function collectNavFiles(value: unknown): string[] {
  if (typeof value === "string") {
    return value.endsWith(".md") ? [value] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap(collectNavFiles);
  }
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(collectNavFiles);
  }
  return [];
}

async function markdownFiles(docsDir: string): Promise<string[]> {
  const glob = new Bun.Glob("**/*.md");
  const files: string[] = [];
  for await (const file of glob.scan({ cwd: docsDir, onlyFiles: true })) {
    if (!file.startsWith(".")) {
      files.push(file);
    }
  }
  // Ignored files (docs/changelog.md is generated locally) do not exist on a CI checkout.
  const repoRoot = path.dirname(docsDir);
  const tracked = new Set(
    dropGitIgnored(
      repoRoot,
      files.map((file) => `docs/${file}`),
    ),
  );
  return files.filter((file) => tracked.has(`docs/${file}`)).sort();
}

/** Parses mkdocs.yml into its top-level keys (empty when it is not a mapping). */
export async function loadMkdocsConfig(mkdocsPath: string): Promise<Record<string, unknown>> {
  // MkDocs accepts Python-specific tags in plugin configuration. They are not
  // nav data and js-yaml cannot construct them, so neutralize only the tag
  // annotation before structurally parsing the document.
  const yaml = (await readFile(mkdocsPath, "utf8")).replace(/!!python\/name:[^\s]+/g, "");
  const parsed = load(yaml, { filename: mkdocsPath });
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

async function main(): Promise<void> {
  const root = process.cwd();
  const mkdocsPath = path.join(root, "mkdocs.yml");
  const docsDir = path.join(root, "docs");
  const nav = (await loadMkdocsConfig(mkdocsPath)).nav;
  if (!nav) {
    throw new Error("mkdocs.yml has no nav section");
  }

  const navFiles = collectNavFiles(nav);
  const referenced = new Set(navFiles);
  const actual = await markdownFiles(docsDir);
  const missing = [...referenced].filter(
    (file) => !COPIED_FILES.has(file) && !existsSync(path.join(docsDir, file)),
  );
  const orphaned = actual.filter(
    (file) => !COPIED_FILES.has(file) && !EXCLUDED_FILES.has(file) && !referenced.has(file),
  );
  const duplicates = [
    ...new Set(navFiles.filter((file, index) => navFiles.indexOf(file) !== index)),
  ].sort();
  const todoFiles = (
    await Promise.all(
      actual.map(async (file) => {
        const content = await readFile(path.join(docsDir, file), "utf8");
        return !EXCLUDED_FILES.has(file) && !TODO_IGNORED_FILES.has(file) && /TODO/i.test(content)
          ? file
          : undefined;
      }),
    )
  ).filter((file): file is string => file !== undefined);
  const emptyFiles = (
    await Promise.all(
      actual.map(async (file) => {
        const content = await readFile(path.join(docsDir, file), "utf8");
        return !EXCLUDED_FILES.has(file) && content.trim().length === 0 ? file : undefined;
      }),
    )
  ).filter((file): file is string => file !== undefined);

  console.log(
    `Found ${referenced.size} files referenced in mkdocs.yml and ${actual.length} markdown files.`,
  );
  const failures = [
    ["Missing", missing],
    ["Orphaned", orphaned],
    ["Duplicate nav", duplicates],
    ["TODO", todoFiles],
    ["Empty", emptyFiles],
  ] as const;
  for (const [label, files] of failures) {
    if (files.length > 0) {
      console.error(`${label} files:\n${files.map((file) => `  - ${file}`).join("\n")}`);
    }
  }
  if (failures.some(([, files]) => files.length > 0)) {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
