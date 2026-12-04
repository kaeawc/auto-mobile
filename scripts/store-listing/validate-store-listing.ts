#!/usr/bin/env bun
/**
 * Fast Validation gate for the ProtoViewer store listing (#14152).
 *
 *   bun scripts/store-listing/validate-store-listing.ts
 *
 * Checks the fastlane metadata tree against the Play and App Store limits and required fields, and
 * that the icon source layers parse and share the adaptive-icon canvas, and that the privacy and
 * support URLs are pages the docs site builds (#14144), and that the terms of use are published,
 * named in the App Review notes and linked by both apps (#19269). Reads files only; renders
 * nothing and needs no native tooling.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ICON_SOURCE_DIR } from "./iconTargets";
import { validateIconSvg } from "./iconSourceCheck";
import { loadMkdocsConfig } from "../validate-mkdocs-nav";
import {
  checkAppTermsUrls,
  checkDocsSiteUrls,
  checkTermsOfUse,
  TERMS_OF_USE_APP_SOURCES,
  termsOfUseUrl,
  type Finding,
  type ListingFiles,
  validateListing,
} from "./storeListing";

export const METADATA_DIR = "fastlane/metadata";

/** Reads the tree: `.txt` files with their text, any other file (art) as an empty entry. */
export function readListingTree(root: string): ListingFiles {
  const files = new Map<string, string>();
  const walk = (dir: string): void => {
    readdirSync(dir)
      .sort()
      .forEach((name) => {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          walk(full);
          return;
        }
        const rel = relative(root, full).split("\\").join("/");
        files.set(rel, name.endsWith(".txt") ? readFileSync(full, "utf8") : "");
      });
  };
  if (existsSync(root)) {
    walk(root);
  }
  return files;
}

export function formatFindings(findings: readonly Finding[]): string {
  return findings
    .map((finding) => `${METADATA_DIR}/${finding.path}: ${finding.message}`)
    .join("\n");
}

export async function main(): Promise<number> {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const files = readListingTree(join(repoRoot, METADATA_DIR));
  const siteUrl = (await loadMkdocsConfig(join(repoRoot, "mkdocs.yml"))).site_url;
  if (typeof siteUrl !== "string") {
    console.error("mkdocs.yml has no site_url; the store privacy and support URLs live there.");
    return 1;
  }
  const site = {
    url: siteUrl,
    hasPage: (page: string) => existsSync(join(repoRoot, "docs", page)),
  };
  const findings = [
    ...validateListing(files),
    ...checkDocsSiteUrls(files, site),
    ...checkTermsOfUse(files, site),
  ];
  const appSources = new Map(
    TERMS_OF_USE_APP_SOURCES.map((path) => {
      const full = join(repoRoot, path);
      return [path, existsSync(full) ? readFileSync(full, "utf8") : undefined] as const;
    }),
  );
  const termsFindings = checkAppTermsUrls(termsOfUseUrl(siteUrl), appSources);
  const readLayer = (name: string): string | undefined => {
    const path = join(repoRoot, ICON_SOURCE_DIR, name);
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  };
  const iconFindings = (
    await Promise.all(
      ["background.svg", "foreground.svg"].map((name) =>
        validateIconSvg(`${ICON_SOURCE_DIR}/${name}`, readLayer(name)),
      ),
    )
  ).flat();
  const problems = [
    ...(findings.length > 0 ? [formatFindings(findings)] : []),
    ...[...iconFindings, ...termsFindings].map((finding) => `${finding.path}: ${finding.message}`),
  ];
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    return 1;
  }
  console.log(`ProtoViewer store listing is valid (${files.size} metadata files).`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main();
}
