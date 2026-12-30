import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { findStartIndex, VirtualMemoryList } from "./virtual-memory-list";
import type { MemoryObject } from "@mory/memory-core";

function makeMemory(id: string, content = `Body ${id}`): MemoryObject {
  return {
    id,
    type: "raw",
    source: "manual",
    capturedAt: new Date().toISOString(),
    contentHash: `h-${id}`,
    payload: { title: `Title ${id}`, content },
    tags: [],
    score: 10,
    schemaVersion: 1,
  };
}

describe("findStartIndex", () => {
  it("maps scrollTop onto the prefix-sum without fixed row height", () => {
    // rows: 80, 200, 90 → offsets 0, 80, 280, 370
    const offsets = [0, 80, 280, 370];
    expect(findStartIndex(offsets, 0)).toBe(0);
    expect(findStartIndex(offsets, 79)).toBe(0);
    expect(findStartIndex(offsets, 80)).toBe(1);
    expect(findStartIndex(offsets, 279)).toBe(1);
    expect(findStartIndex(offsets, 280)).toBe(2);
  });
});

describe("VirtualMemoryList", () => {
  it("only renders a window of rows for a large list", () => {
    const memories = Array.from({ length: 200 }, (_, i) => makeMemory(`m-${i}`));
    const html = renderToStaticMarkup(
      <VirtualMemoryList
        memories={memories}
        maxHeight={560}
        renderCard={(memory) => <div data-test-id={memory.id}>{memory.payload.title}</div>}
      />,
    );
    const mounted = (html.match(/data-test-id=/g) || []).length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(40);
    expect(html).toContain('data-virtual-total="200"');
    expect(html).toContain('data-virtual-start="0"');
  });

  it("uses estimated total height before measurement on first paint", () => {
    const memories = Array.from({ length: 10 }, (_, i) => makeMemory(`m-${i}`));
    const html = renderToStaticMarkup(
      <VirtualMemoryList
        memories={memories}
        maxHeight={200}
        renderCard={(memory) => <div data-test-id={memory.id} />}
      />,
    );
    // Unmeasured rows default to 112px → total ≈ 1120
    expect(html).toContain('data-virtual-total="10"');
    expect(html).toContain('data-virtual-total-height="1120"');
  });

  it("does not force overflow hidden on row shells (variable height allowed)", () => {
    const memories = [makeMemory("a", "short"), makeMemory("b", "long ".repeat(80))];
    const html = renderToStaticMarkup(
      <VirtualMemoryList
        memories={memories}
        renderCard={(memory) => <p>{memory.payload.content}</p>}
      />,
    );
    expect(html).toContain('data-row-id="a"');
    expect(html).toContain('data-row-id="b"');
    expect(html).not.toContain('overflow: hidden');
  });
});
