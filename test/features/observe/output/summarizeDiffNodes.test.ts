import { describe, expect, test } from "bun:test";
import {
  skeletonLabelLookup,
  summarizeDiffNodes,
} from "../../../../src/features/observe/output/resultOutput/diff";
import type { SkeletonElement } from "../../../../src/models/ObserveResult";
import {
  MAX_DIFF_SUMMARY_LABELS,
  MAX_DIFF_SUMMARY_LABEL_LENGTH,
} from "../../../../src/features/observe/output/resultOutput/diffTypes";

const node = (text: string) => ({ key: text, attributes: { text } });

describe("summarizeDiffNodes", () => {
  test("returns undefined for an empty list", () => {
    expect(summarizeDiffNodes([])).toBeUndefined();
  });

  test("keeps a short label as is", () => {
    expect(summarizeDiffNodes([node("Wi-Fi")])).toEqual({ count: 1, labels: ["Wi-Fi"] });
  });

  // #19145: an unprojected label is the raw text, which can be a whole paragraph.
  test("cuts a long label to the cap with an ellipsis (#19145)", () => {
    const paragraph = "Lorem ipsum dolor sit amet ".repeat(20);
    const summary = summarizeDiffNodes([node(paragraph)]);
    const label = summary?.labels?.[0] ?? "";
    expect(label).toHaveLength(MAX_DIFF_SUMMARY_LABEL_LENGTH);
    expect(label.endsWith("…")).toBe(true);
    expect(paragraph.startsWith(label.slice(0, -1))).toBe(true);
  });

  test("keeps a label exactly at the cap uncut", () => {
    const exact = "x".repeat(MAX_DIFF_SUMMARY_LABEL_LENGTH);
    expect(summarizeDiffNodes([node(exact)])?.labels).toEqual([exact]);
  });

  test("never leaves a lone surrogate at the cut", () => {
    const text = `${"a".repeat(MAX_DIFF_SUMMARY_LABEL_LENGTH - 2)}😀😀😀`;
    const label = summarizeDiffNodes([node(text)])?.labels?.[0] ?? "";
    expect(label).toBe(`${"a".repeat(MAX_DIFF_SUMMARY_LABEL_LENGTH - 2)}…`);
  });

  test("keeps at most the label cap of distinct labels after cutting", () => {
    const shared = "y".repeat(MAX_DIFF_SUMMARY_LABEL_LENGTH * 2);
    const nodes = [
      node(`${shared}1`),
      node(`${shared}2`),
      ...Array.from({ length: 10 }, (_, index) => node(`row${index}`)),
    ];
    const summary = summarizeDiffNodes(nodes);
    expect(summary?.count).toBe(12);
    expect(summary?.labels).toHaveLength(MAX_DIFF_SUMMARY_LABELS);
    expect(summary?.labels?.[0]).toBe(`${"y".repeat(MAX_DIFF_SUMMARY_LABEL_LENGTH - 1)}…`);
    expect(summary?.labels?.[1]).toBe("row0");
  });

  // #19467: a row the skeleton labels from its child text has no label of its own.
  describe("with the delivered skeleton", () => {
    const rows: SkeletonElement[] = [
      {
        elementId: "s2-8605dd360584496f",
        label: "Add network",
        bounds: [0, 60, 100, 100],
        affordances: ["tap"],
      },
      { elementId: "s2-dup", label: "First", bounds: [0, 0, 100, 20], affordances: ["tap"] },
      { elementId: "s2-dup", label: "Second", bounds: [0, 20, 100, 40], affordances: ["tap"] },
      { elementId: "s2-bare", bounds: [0, 40, 100, 60], affordances: ["tap"] },
      {
        elementId: "s2-mixed",
        label: "Settings",
        bounds: [0, 100, 100, 120],
        affordances: ["tap"],
      },
      { elementId: "s2-mixed", bounds: [0, 120, 100, 140], affordances: ["tap"] },
    ];
    const lookup = skeletonLabelLookup(rows);
    const projected = (elementId: string, bounds: number[]) => ({
      key: elementId,
      attributes: { elementId, bounds, affordances: ["tap"] },
    });

    test("names a label-less node by its skeleton row", () => {
      expect(
        summarizeDiffNodes([projected("s2-8605dd360584496f", [0, 60, 100, 100])], lookup),
      ).toEqual({ count: 1, labels: ["Add network"] });
    });

    test("matches by elementId alone when the row moved", () => {
      expect(
        summarizeDiffNodes([projected("s2-8605dd360584496f", [0, 99, 100, 139])], lookup)?.labels,
      ).toEqual(["Add network"]);
    });

    test("picks the row at the same bounds among duplicate ids", () => {
      expect(summarizeDiffNodes([projected("s2-dup", [0, 20, 100, 40])], lookup)?.labels).toEqual([
        "Second",
      ]);
    });

    test("picks the duplicate-id row whose bounds contain a merged child's", () => {
      expect(summarizeDiffNodes([projected("s2-dup", [10, 22, 50, 38])], lookup)?.labels).toEqual([
        "Second",
      ]);
    });

    test("keeps the id when duplicate rows disagree and none is at its bounds", () => {
      expect(summarizeDiffNodes([projected("s2-dup", [0, 90, 100, 99])], lookup)?.labels).toEqual([
        "s2-dup",
      ]);
    });

    test("does not lend a labelled row's name to an unlabelled row sharing its id", () => {
      expect(
        summarizeDiffNodes([projected("s2-mixed", [0, 120, 100, 140])], lookup)?.labels,
      ).toEqual(["s2-mixed"]);
      expect(
        summarizeDiffNodes([projected("s2-mixed", [0, 300, 100, 320])], lookup)?.labels,
      ).toEqual(["s2-mixed"]);
    });

    test("keeps the id when the skeleton row has no label either", () => {
      expect(summarizeDiffNodes([projected("s2-bare", [0, 40, 100, 60])], lookup)?.labels).toEqual([
        "s2-bare",
      ]);
    });

    test("a node's own label wins over the skeleton row's", () => {
      expect(
        summarizeDiffNodes(
          [{ key: "k", attributes: { elementId: "s2-8605dd360584496f", label: "Own" } }],
          lookup,
        )?.labels,
      ).toEqual(["Own"]);
    });

    test("reads raw attributes by resource-id in a full diff", () => {
      expect(
        summarizeDiffNodes(
          [
            {
              key: "k",
              attributes: { "resource-id": "s2-8605dd360584496f", bounds: [0, 60, 100, 100] },
            },
          ],
          lookup,
        )?.labels,
      ).toEqual(["Add network"]);
    });
  });
});
