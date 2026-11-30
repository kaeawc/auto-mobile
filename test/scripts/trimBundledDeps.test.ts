import { describe, expect, test } from "bun:test";
import { useScratchRoot } from "../helpers/scratchRoot";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import path from "node:path";
import {
  classifyRemovable,
  collectBundledPackages,
  listCandidates,
  PRUNE_CLASSES,
  runTrim,
  restoreBackup,
  shouldTrimBundledDeps,
  type TrimOptions,
} from "../../scripts/release/trim-bundled-deps";

const scratch = useScratchRoot("trimBundledDeps-");
function fixture() {
  const root = scratch.next();
  const put = (filename: string, value: unknown) => {
    const full = path.join(root, filename);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, typeof value === "string" ? value : JSON.stringify(value));
  };
  put("package.json", { bundledDependencies: ["pkg"] });
  put("node_modules/pkg/package.json", {
    name: "pkg",
    main: "lib",
    module: "runtime.ts",
    bin: { command: "cmd/tool.ts" },
    exports: {
      ".": { types: "./index.d.ts", "@zod/source": "./src/index.ts", default: "./lib/index.js" },
      "./locales/*": "./locales/*",
    },
    dependencies: { dep: "1" },
    optionalDependencies: { absent: "1" },
  });
  const retained = [
    "lib/index.js",
    "runtime.ts",
    "cmd/tool.ts",
    "locales/keep.js",
    "LICENSE",
    "LICENSE.md",
    "test/NOTICE.md",
    "docs/COPYING",
    "package.json",
  ];
  for (const filename of retained.filter((name) => name !== "package.json")) {
    put(`node_modules/pkg/${filename}`, `content ${filename}`);
  }
  for (const filename of [
    "index.d.ts",
    "index.d.cts",
    "index.d.mts",
    "index.js.map",
    "src/index.ts",
    "src/other.mts",
    "src/other.cts",
    "test/photo.jpg",
    "tests/test.js",
    "__tests__/sample.snap",
    "dist/docs/page.html",
    "examples/example.js",
    ".github/ci.yml",
    "CHANGELOG.md",
    "README.md",
    "locales/keep.d.ts",
    "Makefile",
  ]) {
    put(`node_modules/pkg/${filename}`, `remove ${filename}`);
  }
  put("node_modules/pkg/node_modules/dep/package.json", {
    name: "dep",
    main: "index",
    dependencies: { pngjs: "1" },
  });
  put("node_modules/pkg/node_modules/dep/index.js", "module.exports = {};");
  const png = "node_modules/pkg/node_modules/dep/node_modules/pngjs";
  put(`${png}/package.json`, { name: "pngjs", main: "lib/png.js" });
  put(`${png}/lib/png.js`, "module.exports = {};");
  put(`${png}/browser.js`, "remove browser");
  put("node_modules/unrelated/package.json", { name: "unrelated" });
  put("node_modules/unrelated/test/image.jpg", "untouched");
  const stdout: string[] = [],
    stderr: string[] = [];
  const options: TrimOptions = {
    root,
    env: { CI: "true" },
    stdout: (message) => stdout.push(message),
    stderr: (message) => stderr.push(message),
  };
  return { root, put, options, stdout, stderr };
}
function tree(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  function walk(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(filename);
      } else {
        result[path.relative(root, filename)] = readFileSync(filename).toString("base64");
      }
    }
  }
  walk(root);
  return result;
}

describe("reversible bundled dependency pack trim", () => {
  test("gate truth table", () => {
    for (const CI of [undefined, "true", "1", "false", ""]) {
      for (const override of [undefined, "true", "false", "unexpected"]) {
        expect(shouldTrimBundledDeps({ CI, AUTOMOBILE_TRIM_BUNDLED_DEPS: override })).toBe(
          override === "true" || (override !== "false" && (CI === "true" || CI === "1")),
        );
      }
    }
  });
  test("list is read-only and reports exactly the closure's unprotected candidates", () => {
    const { root, options, stdout } = fixture();
    const before = tree(root);
    expect(collectBundledPackages(root)).toHaveLength(3);
    const candidates = listCandidates(root);
    expect(candidates).toHaveLength(18);
    expect(candidates.find((item) => item.path.endsWith("pngjs/browser.js"))?.class).toBe(
      "browser-builds",
    );
    expect(candidates.find((item) => item.path.endsWith("locales/keep.d.ts"))?.class).toBe(
      "type-declarations",
    );
    expect(candidates.find((item) => item.path.endsWith("pkg/README.md"))?.class).toBe("docs");
    expect(
      candidates.some((item) =>
        /unrelated|runtime.ts|cmd\/tool.ts|keep.js|NOTICE|LICENSE|COPYING/.test(item.path),
      ),
    ).toBe(false);
    runTrim("list", { ...options, env: {} });
    expect(stdout).toEqual([
      ...candidates.map((item) => `${item.path}\t${item.size}\t${item.class}`),
      `Total: 18 files, ${candidates.reduce((sum, item) => sum + item.size, 0)} bytes`,
    ]);
    expect(tree(root)).toEqual(before);
  });
  test("prepack removes exact candidates, postpack restores every byte, stdout is empty", () => {
    const { root, options, stdout } = fixture();
    const before = tree(root),
      candidates = listCandidates(root);
    runTrim("prepack", options);
    for (const item of candidates) {
      expect(existsSync(path.join(root, item.path))).toBe(false);
    }
    expect(existsSync(path.join(root, "node_modules/pkg/runtime.ts"))).toBe(true);
    expect(existsSync(path.join(root, "node_modules/unrelated/test/image.jpg"))).toBe(true);
    runTrim("postpack", options);
    runTrim("postpack", options);
    expect(tree(root)).toEqual(before);
    expect(stdout).toEqual([]);
    expect(existsSync(path.join(root, ".pack-trim-backup"))).toBe(false);
  });
  test("disabled gate never touches the fixture", () => {
    const { root, options, stdout } = fixture();
    const before = tree(root);
    runTrim("prepack", { ...options, env: { CI: "true", AUTOMOBILE_TRIM_BUNDLED_DEPS: "false" } });
    expect(tree(root)).toEqual(before);
    expect(stdout).toEqual([]);
  });
  test("second prepack restores stale backup before computing a fresh plan", () => {
    const { root, options } = fixture();
    const before = tree(root);
    runTrim("prepack", options);
    runTrim("prepack", {
      ...options,
      candidates: (directory, packages) => {
        expect(tree(directory)).toEqual(before);
        return listCandidates(directory, packages);
      },
    });
    runTrim("postpack", options);
    expect(tree(root)).toEqual(before);
  });
  test("broken protection fails the independent entry assertion and restores", () => {
    const { root, options } = fixture();
    const before = tree(root);
    expect(() =>
      runTrim("prepack", {
        ...options,
        candidates: (directory, packages) => [
          ...listCandidates(directory, packages),
          { path: "node_modules/pkg/runtime.ts", size: 1 },
        ],
      }),
    ).toThrow("Trim removed runtime entry");
    expect(tree(root)).toEqual(before);
  });
  test("remaining JS literal references retain explicit browser files", () => {
    const { root, put } = fixture();
    put(
      "node_modules/pkg/node_modules/dep/node_modules/pngjs/lib/png.js",
      'require("../browser");',
    );
    expect(listCandidates(root).some((item) => item.path.endsWith("browser.js"))).toBe(false);
  });
  test("partial wildcard prefixes are retained; tinycolor UMD and test builds are not", () => {
    const { root, put } = fixture();
    put("node_modules/pkg/node_modules/dep/package.json", {
      name: "tinycolor2",
      main: "index.js",
      exports: { ".": "./cjs/tinycolor.js", "./prefix*": "./src/prefix*" },
    });
    put("node_modules/pkg/node_modules/dep/src/prefix.ts", "keep wildcard");
    for (const file of ["tinycolor.js", "cjs/tinycolor.js", "esm/test.js", "cjs/test.js"]) {
      put(`node_modules/pkg/node_modules/dep/${file}`, 'require("./tinycolor.js");');
    }
    const dep = listCandidates(root)
      .filter((item) => item.path.includes("/dep/"))
      .map((item) => `${item.path.slice(item.path.indexOf("/dep/") + 5)} ${item.class}`);
    expect(dep).toEqual(["cjs/test.js tests", "esm/test.js tests", "tinycolor.js browser-builds"]);
  });
  test("browser field and browser-condition targets are pruned unless still referenced", () => {
    const { root, put } = fixture();
    put("node_modules/pkg/node_modules/dep/package.json", {
      name: "dep",
      main: "lib/index.js",
      browser: { "./lib/node.js": "./lib/web.js", "./lib/off.js": false },
      exports: {
        ".": { browser: "./dist/browser/index.js", default: "./lib/index.js" },
        "./both": { browser: "./lib/shared.js", default: "./lib/shared.js" },
      },
      dependencies: { pngjs: "1" },
    });
    put("node_modules/pkg/node_modules/dep/lib/index.js", 'require("./node.js")');
    for (const file of ["lib/node.js", "lib/web.js", "lib/shared.js", "dist/browser/index.js"]) {
      put(`node_modules/pkg/node_modules/dep/${file}`, "module.exports = {};");
    }
    put("node_modules/pkg/node_modules/dep/src/index.js", "source of dist");
    const dep = listCandidates(root)
      .filter((item) => item.path.includes("/dep/") && !item.path.includes("pngjs"))
      .map((item) => `${item.path.slice(item.path.indexOf("/dep/") + 5)} ${item.class}`);
    expect(dep).toEqual([
      "dist/browser/index.js browser-builds",
      "lib/web.js browser-builds",
      "src/index.js sources-with-dist",
    ]);
  });
  test("zod's require condition, legacy main and v3/mini subpaths are pruned; ESM entries stay", () => {
    const { root, put } = fixture();
    const zod = "node_modules/pkg/node_modules/dep";
    const both = (base: string) => ({ import: `${base}.js`, require: `${base}.cjs` });
    put(`${zod}/package.json`, {
      name: "zod",
      main: "./index.cjs",
      module: "./index.js",
      exports: {
        ".": both("./index"),
        "./v3": both("./v3/index"),
        "./mini": both("./mini/index"),
        "./v4/mini": both("./v4/mini/index"),
        "./v4-mini": both("./v4-mini/index"),
        "./v4/locales/*": { import: "./v4/locales/*", require: "./v4/locales/*" },
      },
      dependencies: { pngjs: "1" },
    });
    put(`${zod}/index.js`, 'export * from "./v4/classic/external.js";');
    put(`${zod}/v4/classic/external.js`, 'export * as locales from "../locales/en.js";');
    put(`${zod}/v4/locales/en.js`, "export default {};");
    for (const file of [
      "index.cjs",
      "v4/classic/external.cjs",
      "v4/locales/en.cjs",
      "v3/index.js",
      "v3/index.cjs",
      "mini/index.js",
      "v4/mini/index.js",
      "v4-mini/index.js",
    ]) {
      put(`${zod}/${file}`, "module.exports = {};");
    }
    put(`${zod}/v3/package.json`, { main: "./index.cjs" });
    const dep = listCandidates(root)
      .filter((item) => item.path.includes("/dep/") && !item.path.includes("pngjs"))
      .map((item) => `${item.path.slice(item.path.indexOf("/dep/") + 5)} ${item.class}`);
    expect(dep).toEqual([
      "index.cjs unloaded-entrypoints",
      "mini/index.js unloaded-entrypoints",
      "v3/index.cjs unloaded-entrypoints",
      "v3/index.js unloaded-entrypoints",
      "v4-mini/index.js unloaded-entrypoints",
      "v4/classic/external.cjs unloaded-entrypoints",
      "v4/locales/en.cjs unloaded-entrypoints",
      "v4/mini/index.js unloaded-entrypoints",
    ]);
  });
  test("fflate's CJS twin under lib/ is pruned; its ESM entries stay", () => {
    const { root, put } = fixture();
    const fflate = "node_modules/pkg/node_modules/dep";
    put(`${fflate}/package.json`, {
      name: "fflate",
      main: "./lib/index.cjs",
      module: "./esm/browser.js",
      exports: {
        ".": {
          node: { import: "./esm/index.mjs", require: "./lib/node.cjs" },
          import: "./esm/browser.js",
          require: "./lib/browser.cjs",
        },
      },
      dependencies: { pngjs: "1" },
    });
    for (const file of ["esm/index.mjs", "esm/browser.js"]) {
      put(`${fflate}/${file}`, "export {};");
    }
    for (const file of ["lib/index.cjs", "lib/node.cjs", "lib/browser.cjs"]) {
      put(`${fflate}/${file}`, "module.exports = {};");
    }
    const dep = listCandidates(root)
      .filter((item) => item.path.includes("/dep/") && !item.path.includes("pngjs"))
      .map((item) => `${item.path.slice(item.path.indexOf("/dep/") + 5)} ${item.class}`);
    expect(dep).toEqual([
      "lib/browser.cjs unloaded-entrypoints",
      "lib/index.cjs unloaded-entrypoints",
      "lib/node.cjs unloaded-entrypoints",
    ]);
  });
  test("an ambiguous zod entry keeps the whole package, unloaded entry points included", () => {
    const { root, put } = fixture();
    const zod = "node_modules/pkg/node_modules/dep";
    put(`${zod}/package.json`, {
      name: "zod",
      module: "./absent.js",
      exports: { ".": { import: "./index.js" } },
      dependencies: { pngjs: "1" },
    });
    put(`${zod}/index.js`, "export {};");
    put(`${zod}/index.cjs`, "module.exports = {};");
    expect(listCandidates(root).some((item) => item.path.endsWith("dep/index.cjs"))).toBe(false);
  });
  test("extensionless main and directory bin resolve; ambiguous main keeps entire package", () => {
    const { root, put } = fixture();
    put("node_modules/pkg/node_modules/dep/package.json", {
      name: "dep",
      main: "absent",
      dependencies: { pngjs: "1" },
    });
    put("node_modules/pkg/node_modules/dep/test/test.ts", "keep ambiguous");
    expect(listCandidates(root).some((item) => item.path.endsWith("dep/test/test.ts"))).toBe(false);
  });
});

for (const condition of ["bun", "require", "default"]) {
  test(`post-move check re-reads ${condition} entry outside the protected snapshot`, () => {
    const { root, put, options } = fixture();
    const before = tree(root);
    expect(() =>
      runTrim("prepack", {
        ...options,
        candidates: (directory, packages) => {
          const candidates = listCandidates(directory, packages);
          // Introduce an entry after collection: cached metadata did not protect it.
          put("node_modules/pkg/package.json", {
            name: "pkg",
            exports: {
              ".": [
                { types: "./absent.d.ts", "@source": "./absent.ts" },
                { [condition]: "./src/index.ts" },
              ],
            },
          });
          return candidates;
        },
      }),
    ).toThrow("Trim removed runtime entry");
    expect(readFileSync(path.join(root, "node_modules/pkg/src/index.ts"), "utf8")).toBe(
      "remove src/index.ts",
    );
    expect(existsSync(path.join(root, ".pack-trim-backup"))).toBe(false);
    // Restore the intentionally edited metadata to compare all original bytes.
    writeFileSync(
      path.join(root, "node_modules/pkg/package.json"),
      Buffer.from(before[path.join("node_modules", "pkg", "package.json")]!, "base64"),
    );
    expect(tree(root)).toEqual(before);
  });
}
for (const manifest of [undefined, "broken json"]) {
  test(`backup recovery by path with ${manifest === undefined ? "absent" : "corrupt"} manifest`, () => {
    const { root, put } = fixture();
    const before = tree(root);
    const relative = "node_modules/pkg/src/index.ts";
    put(`.pack-trim-backup/${relative}`, "remove src/index.ts");
    rmSync(path.join(root, relative));
    if (manifest) {
      put(".pack-trim-backup/manifest.json", manifest);
    }
    expect(restoreBackup(root)).toBe(1);
    expect(tree(root)).toEqual(before);
  });
}
test("empty interrupted backup is removed", () => {
  const { root, put } = fixture();
  put(".pack-trim-backup/manifest.json.tmp", "partial");
  expect(restoreBackup(root)).toBe(0);
  expect(existsSync(path.join(root, ".pack-trim-backup"))).toBe(false);
});
test("path recovery conflicts name both copies and explain remedy", () => {
  const { root, put } = fixture();
  put(".pack-trim-backup/node_modules/pkg/src/index.ts", "saved");
  expect(() => restoreBackup(root)).toThrow(
    `${path.join("node_modules", "pkg", "src", "index.ts")}. Compare`,
  );
  expect(() => restoreBackup(root)).toThrow("move one copy aside, then rerun postpack");
  expect(existsSync(path.join(root, ".pack-trim-backup/node_modules/pkg/src/index.ts"))).toBe(true);
});
test("valid manifest conflict retains backups and explains remedy", () => {
  const { root, options, put } = fixture();
  runTrim("prepack", options);
  put("node_modules/pkg/src/index.ts", "changed");
  expect(() => restoreBackup(root)).toThrow("move one copy aside, then rerun postpack");
});
test("unsafe recovered paths fail with manual recovery instructions", () => {
  const { root, put } = fixture();
  put(".pack-trim-backup/outside.txt", "saved");
  expect(() => restoreBackup(root)).toThrow("outside.txt. Move the backup aside");
});
test("legal notices and package.json survive every class, even in test/doc/src dirs", () => {
  for (const basename of [
    "LICENSE",
    "LICENSE.md",
    "license.txt",
    "LICENCE-MIT",
    "NOTICE",
    "NOTICE.md",
    "COPYING",
    "PATENTS.md",
    "package.json",
  ]) {
    for (const directories of [[], ["test"], ["docs"], ["src"], ["dist", "browser"]]) {
      expect(
        classifyRemovable({
          packageName: "tinycolor2",
          relative: [...directories, basename].join("/"),
          directories,
          basename,
          hasDist: true,
          browserTargets: new Set([[...directories, basename].join("/")]),
        }),
      ).toBeUndefined();
    }
  }
  expect(PRUNE_CLASSES.map((pruneClass) => pruneClass.id)).toEqual([
    "type-declarations",
    "source-maps",
    "tests",
    "docs",
    "typescript-sources",
    "sources-with-dist",
    "browser-builds",
    "unloaded-entrypoints",
    "tooling-config",
  ]);
});
