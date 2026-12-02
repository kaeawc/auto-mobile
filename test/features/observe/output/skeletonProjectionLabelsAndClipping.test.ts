import { describe, expect, test } from "bun:test";
import { DefaultObserveElementCollector } from "../../../../src/features/observe/ObserveElementCollector";
import { projectSkeleton } from "../../../../src/features/observe/output/SkeletonProjection";
import type { SkeletonElement } from "../../../../src/models/ObserveResult";
import type {
  ViewHierarchyNode,
  ViewHierarchyResult,
} from "../../../../src/models/ViewHierarchyResult";
import { skeletonElementSchema } from "../../../../src/server/toolOutputSchemas";

type Box = [number, number, number, number];

function node(
  attributes: Record<string, unknown> & { bounds?: Box },
  children: ViewHierarchyNode[] = [],
): ViewHierarchyNode {
  const { bounds, ...rest } = attributes;
  const $ = bounds
    ? { ...rest, bounds: { left: bounds[0], top: bounds[1], right: bounds[2], bottom: bounds[3] } }
    : rest;
  return children.length > 0 ? { $, node: children } : { $ };
}

function capture(root: ViewHierarchyNode, windows: ViewHierarchyResult["windows"] = []) {
  return { hierarchy: { node: root }, windows } as ViewHierarchyResult;
}

function project(
  hierarchy: ViewHierarchyResult,
  viewport: { width: number; height: number } = { width: 1080, height: 2400 },
) {
  const elements = new DefaultObserveElementCollector().collect(hierarchy, "android")!;
  return projectSkeleton(elements, viewport, hierarchy);
}

function row(rows: SkeletonElement[], id: string): SkeletonElement | undefined {
  return rows.find((entry) => entry.elementId === `com.app:id/${id}`);
}

const SCREEN: Box = [0, 0, 1080, 2400];

describe("#19469 unlabelled actionable rows", () => {
  test("a row takes its first labelled descendant's text when that text has its own long-press", () => {
    // The child text is long-clickable, so the #5869 hoist leaves it as its own row.
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          node(
            {
              "resource-id": "com.app:id/add_email",
              clickable: true,
              bounds: [126, 620, 954, 720],
            },
            [
              node({ class: "android.widget.ImageView", bounds: [140, 640, 200, 700] }),
              node({ text: "Add email", "long-clickable": true, bounds: [220, 640, 600, 700] }),
            ],
          ),
        ]),
      ),
    );
    const addEmail = row(skeleton, "add_email");
    expect(addEmail?.label).toBe("Add email");
    expect(addEmail).not.toHaveProperty("unlabeled");
  });

  test("a row takes a descendant field's hint when no descendant has text", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          node(
            { "resource-id": "com.app:id/phone_row", clickable: true, bounds: [0, 300, 1080, 400] },
            [
              node({
                class: "android.widget.EditText",
                focusable: false,
                "hint-text": "Phone",
                bounds: [100, 310, 900, 390],
              }),
            ],
          ),
        ]),
      ),
    );
    expect(row(skeleton, "phone_row")?.label).toBe("Phone");
  });

  test("a row with no labelled descendant is marked unlabeled instead of silently omitting the label", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          node(
            { "resource-id": "com.app:id/photo", clickable: true, bounds: [383, 247, 698, 282] },
            [node({ class: "android.widget.ImageView", bounds: [383, 247, 698, 282] })],
          ),
          node({
            "resource-id": "com.app:id/save",
            clickable: true,
            text: "Save",
            bounds: [0, 0, 200, 100],
          }),
        ]),
      ),
    );
    const photo = row(skeleton, "photo");
    expect(photo).not.toHaveProperty("label");
    expect(photo?.unlabeled).toBe(true);
    expect(row(skeleton, "save")).not.toHaveProperty("unlabeled");
  });

  test("a scroll container neither borrows its first item's text nor is marked unlabeled", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          node(
            { "resource-id": "com.app:id/list", scrollable: true, bounds: [0, 200, 1080, 1000] },
            [node({ text: "First item", bounds: [0, 200, 1080, 300] })],
          ),
        ]),
      ),
    );
    const list = row(skeleton, "list");
    expect(list?.affordances).toEqual(["scroll"]);
    expect(list).not.toHaveProperty("label");
    expect(list).not.toHaveProperty("unlabeled");
  });

  test("bare twin rows at one frame still collapse into one row (#17465)", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          node(
            { "resource-id": "com.app:id/panel", clickable: true, bounds: [0, 500, 1080, 900] },
            [
              node({ clickable: true, bounds: [0, 500, 1080, 900] }, [
                node({ text: "Body", "long-clickable": true, bounds: [20, 520, 400, 560] }),
              ]),
            ],
          ),
        ]),
      ),
    );
    const rows = skeleton.filter((entry) => entry.bounds.join() === "0,500,1080,900");
    expect(rows).toHaveLength(1);
    // The dropped twin fills the same frame, so its content still labels the kept row.
    expect(rows[0].label).toBe("Body");
  });

  test("a row does not take the label of a separate tap target inside it", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          node({ "resource-id": "com.app:id/card", clickable: true, bounds: [0, 500, 1080, 900] }, [
            node({
              "resource-id": "com.app:id/delete",
              clickable: true,
              "content-desc": "Delete",
              bounds: [900, 520, 1060, 600],
            }),
          ]),
        ]),
      ),
    );
    expect(row(skeleton, "card")).toMatchObject({ unlabeled: true });
    expect(row(skeleton, "card")).not.toHaveProperty("label");
    expect(row(skeleton, "delete")?.label).toBe("Delete");
  });
});

describe("#19469 clipped actionable rows", () => {
  const list = (children: ViewHierarchyNode[], bounds: Box = [0, 200, 1080, 1000]) =>
    node({ "resource-id": "com.app:id/list", scrollable: true, bounds }, children);

  test("a row less than half inside its scroll container is clipped; a mostly visible one is not", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          list([
            node({
              "resource-id": "com.app:id/mostly_out",
              clickable: true,
              text: "Out",
              bounds: [0, 900, 1080, 1200],
            }),
            node({
              "resource-id": "com.app:id/mostly_in",
              clickable: true,
              text: "In",
              bounds: [0, 800, 1080, 1050],
            }),
            node({
              "resource-id": "com.app:id/inside",
              clickable: true,
              text: "Inside",
              bounds: [0, 300, 1080, 400],
            }),
          ]),
        ]),
      ),
    );
    expect(row(skeleton, "mostly_out")).toMatchObject({ clipped: true, affordances: ["tap"] });
    expect(row(skeleton, "mostly_in")).not.toHaveProperty("clipped");
    expect(row(skeleton, "inside")).not.toHaveProperty("clipped");
    expect(row(skeleton, "list")).not.toHaveProperty("clipped");
  });

  test("nested scroll containers clip together", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          list([
            node(
              {
                "resource-id": "com.app:id/carousel",
                scrollable: true,
                bounds: [0, 300, 2000, 500],
              },
              [
                node({
                  "resource-id": "com.app:id/card",
                  clickable: true,
                  text: "Card",
                  bounds: [900, 300, 1300, 500],
                }),
              ],
            ),
          ]),
        ]),
      ),
    );
    // 180 of 400 px wide inside the outer list: 45% visible.
    expect(row(skeleton, "card")?.clipped).toBe(true);
    // The carousel itself is 54% inside the list.
    expect(row(skeleton, "carousel")).not.toHaveProperty("clipped");
  });

  test("a zero-area scroll ancestor is ignored", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          list(
            [
              node({
                "resource-id": "com.app:id/item",
                clickable: true,
                text: "Item",
                bounds: [0, 300, 500, 400],
              }),
            ],
            [0, 0, 0, 0],
          ),
        ]),
      ),
    );
    expect(row(skeleton, "item")).not.toHaveProperty("clipped");
  });

  test("an iOS row less than half on screen is clipped; Android leaves the screen edge to the device", () => {
    const hierarchy = capture(
      node({ bounds: SCREEN }, [
        node({
          "resource-id": "com.app:id/footer",
          clickable: true,
          text: "Footer",
          bounds: [0, 2300, 1080, 2600],
        }),
      ]),
    );
    const viewport = { width: 1080, height: 2400 };
    const iosElements = new DefaultObserveElementCollector().collect(hierarchy, "ios")!;
    const ios = projectSkeleton(iosElements, viewport, undefined, {
      ios: true,
      iosHierarchy: hierarchy,
    });
    expect(row(ios.skeleton, "footer")).toMatchObject({ clipped: true, affordances: ["tap"] });
    // Android bounds are already cut to the screen, and an XR screenSize is not capture space.
    expect(row(project(hierarchy, viewport).skeleton, "footer")).not.toHaveProperty("clipped");
  });

  // The Contacts editor photo button scrolled under the toolbar (#19469).
  const toolbar = (children: ViewHierarchyNode[] = []) =>
    node(
      {
        class: "androidx.appcompat.widget.Toolbar",
        "resource-id": "com.app:id/editor_toolbar",
        bounds: [0, 150, 1080, 290],
      },
      children,
    );
  const photo = (bounds: Box) =>
    node({ "resource-id": "com.app:id/photo", clickable: true, "content-desc": "Photo", bounds });

  test("an Android row mostly under an app bar drawn over its list is clipped", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          list(
            [
              photo([383, 200, 698, 300]),
              node({
                "resource-id": "com.app:id/first_name",
                clickable: true,
                text: "First name",
                bounds: [0, 400, 1080, 500],
              }),
            ],
            [0, 150, 1080, 2400],
          ),
          toolbar([
            node({
              "resource-id": "com.app:id/save",
              clickable: true,
              text: "Save",
              bounds: [900, 160, 1060, 280],
            }),
          ]),
        ]),
      ),
    );
    expect(row(skeleton, "photo")).toMatchObject({ clipped: true, affordances: ["tap"] });
    expect(row(skeleton, "first_name")).not.toHaveProperty("clipped");
    // The app bar's own controls are on top of it, not under it.
    expect(row(skeleton, "save")).not.toHaveProperty("clipped");
  });

  test("an Android row below an app bar, or only grazed by one, is not clipped", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          list([photo([383, 260, 698, 400])], [0, 150, 1080, 2400]),
          node({ "resource-id": "com.app:id/top_app_bar", bounds: [0, 150, 1080, 290] }),
        ]),
      ),
    );
    // 30 of 140 px under the bar: mostly visible.
    expect(row(skeleton, "photo")).not.toHaveProperty("clipped");
  });

  test("an app bar in another window, in its own coordinates, does not clip", () => {
    const panel = {
      hierarchy: { node: [toolbar()] },
    } as NonNullable<ViewHierarchyResult["windows"]>[number];
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [list([photo([383, 200, 698, 300])], [0, 150, 1080, 2400])]),
        [panel],
      ),
    );
    expect(row(skeleton, "photo")).not.toHaveProperty("clipped");
  });

  test("a navigation drawer drawn after the app bar is not clipped by it", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          toolbar(),
          node({ "resource-id": "com.app:id/drawer", bounds: [0, 0, 800, 2400] }, [
            node({
              "resource-id": "com.app:id/menu_inbox",
              clickable: true,
              text: "Inbox",
              bounds: [0, 160, 800, 280],
            }),
          ]),
        ]),
      ),
    );
    expect(row(skeleton, "menu_inbox")).not.toHaveProperty("clipped");
  });

  test("a view whose id only starts with toolbar does not clip", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          list([photo([383, 200, 698, 300])], [0, 150, 1080, 2400]),
          node({ "resource-id": "com.app:id/toolbar_shadow_view", bounds: [0, 150, 1080, 290] }),
        ]),
      ),
    );
    expect(row(skeleton, "photo")).not.toHaveProperty("clipped");
  });

  test("a mostly hidden scroll container is not marked clipped", () => {
    const { skeleton } = project(
      capture(
        node({ bounds: SCREEN }, [
          list([
            node({
              "resource-id": "com.app:id/feed",
              scrollable: true,
              bounds: [0, 900, 1080, 3000],
            }),
          ]),
        ]),
      ),
    );
    expect(row(skeleton, "feed")?.affordances).toEqual(["scroll"]);
    expect(row(skeleton, "feed")).not.toHaveProperty("clipped");
  });

  test("a row mostly under the keyboard is clipped but stays tappable; a fully covered one is occluded", () => {
    const ime = {
      hierarchy: {
        node: [
          node({ extras: { "automobile:imePackage": "com.google.android.inputmethod.latin" } }, [
            node({
              text: "Q",
              clickable: true,
              "resource-id": "com.google.android.inputmethod.latin:id/key_pos_q",
              bounds: [0, 1650, 1080, 2400],
            }),
          ]),
        ],
      },
    } as NonNullable<ViewHierarchyResult["windows"]>[number];
    const { skeleton, context } = project(
      capture(
        node({ bounds: SCREEN }, [
          node({
            "resource-id": "com.app:id/add_email",
            clickable: true,
            text: "Add email",
            bounds: [126, 1620, 954, 1720],
          }),
          node({
            "resource-id": "com.app:id/phone",
            clickable: true,
            text: "Phone",
            bounds: [126, 1500, 954, 1700],
          }),
          node({
            "resource-id": "com.app:id/hidden",
            clickable: true,
            text: "Hidden",
            bounds: [126, 1800, 954, 1900],
          }),
        ]),
        [ime],
      ),
    );
    expect(row(skeleton, "add_email")).toMatchObject({ clipped: true, affordances: ["tap"] });
    expect(row(skeleton, "phone")).not.toHaveProperty("clipped");
    const hidden = context.find((entry) => entry.elementId === "com.app:id/hidden");
    expect(hidden).toMatchObject({ occluded: true });
    expect(hidden).not.toHaveProperty("clipped");
  });
});

describe("#19469 skeleton row schema", () => {
  test("declares unlabeled, clipped and the index ranking", () => {
    const shape = skeletonElementSchema.shape;
    expect(shape.unlabeled.safeParse(true).success).toBe(true);
    expect(shape.unlabeled.safeParse(false).success).toBe(false);
    expect(shape.clipped.safeParse(true).success).toBe(true);
    expect(shape.index.description).toContain("not screen order");
  });
});
