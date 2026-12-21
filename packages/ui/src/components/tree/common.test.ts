import { describe, expect, test } from "vite-plus/test";
import type { TreeNode } from "./common";
import { collapseNodeAndDescendants } from "./common";

function node<T extends { id: string }>(
  item: T,
  children?: TreeNode<T>[],
  parent: TreeNode<T> | null = null,
): TreeNode<T> {
  const n: TreeNode<T> = { item, children, parent, depth: 0 };
  for (const c of children ?? []) c.parent = n;
  return n;
}

describe("collapseNodeAndDescendants", () => {
  test("marks the node and all descendant folders collapsed in one map", () => {
    const leafB1 = node({ id: "b1" });
    const leafB2 = node({ id: "b2" });
    const folderB = node({ id: "b" }, [leafB1, leafB2]);
    const folderC = node({ id: "c" }, [node({ id: "c1" })]);
    const root = node({ id: "a" }, [folderB, folderC]);

    const next = collapseNodeAndDescendants({}, root);
    expect(next).toEqual({ a: true, b: true, c: true });
    // Leaves are never expandable, so they are not written to the map
    expect(next.b1).toBeUndefined();
    expect(next.c1).toBeUndefined();
  });

  test("preserves unrelated entries and does not mutate the input map", () => {
    const folderB = node({ id: "b" }, [node({ id: "b1" })]);
    const root = node({ id: "a" }, [folderB]);
    const prev = { x: true, b: false };

    const next = collapseNodeAndDescendants(prev, root);
    expect(prev).toEqual({ x: true, b: false });
    expect(next).toEqual({ x: true, a: true, b: true });
  });

  test("handles a leaf node as a no-op besides itself never being marked", () => {
    const leaf = node({ id: "l" });
    const next = collapseNodeAndDescendants({}, leaf);
    expect(next).toEqual({});
  });

  test("marks empty folders collapsed", () => {
    const empty = node({ id: "e" }, []);
    const next = collapseNodeAndDescendants({}, empty);
    expect(next).toEqual({ e: true });
  });
});
