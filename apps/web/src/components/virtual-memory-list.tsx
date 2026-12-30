import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MemoryObject } from "@mory/memory-core";

/** Initial estimate; replaced by measured heights once rows mount. */
const DEFAULT_ROW_HEIGHT = 112;
const OVERSCAN = 6;

/** Exported for unit tests: binary-search the prefix-sum for a scroll offset. */
export function findStartIndex(offsets: number[], scrollTop: number): number {
  if (offsets.length <= 1) return 0;
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (offsets[mid] <= scrollTop) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * Variable-height virtual list.
 * Each row reports its real height via ResizeObserver; a prefix-sum offset
 * cache drives windowing so long previews are not clipped to a fixed box.
 */
export function VirtualMemoryList({
  memories,
  renderCard,
  maxHeight = 560,
  overscan = OVERSCAN,
}: {
  memories: MemoryObject[];
  renderCard: (memory: MemoryObject) => ReactNode;
  maxHeight?: number;
  overscan?: number;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const heightsRef = useRef(new Map<string, number>());
  const observersRef = useRef(new Map<string, ResizeObserver>());
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(maxHeight);
  const [measureVersion, setMeasureVersion] = useState(0);

  useEffect(() => {
    const alive = new Set(memories.map((memory) => memory.id));
    let changed = false;
    for (const id of heightsRef.current.keys()) {
      if (!alive.has(id)) {
        heightsRef.current.delete(id);
        changed = true;
      }
    }
    for (const [id, observer] of observersRef.current) {
      if (!alive.has(id)) {
        observer.disconnect();
        observersRef.current.delete(id);
      }
    }
    if (changed) setMeasureVersion((v) => v + 1);
  }, [memories]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const measure = () => setViewportHeight(node.clientHeight || maxHeight);
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [maxHeight]);

  useEffect(
    () => () => {
      for (const observer of observersRef.current.values()) observer.disconnect();
      observersRef.current.clear();
    },
    [],
  );

  const setRowHeight = useCallback((id: string, height: number) => {
    if (!Number.isFinite(height) || height <= 0) return;
    const rounded = Math.ceil(height);
    if (heightsRef.current.get(id) === rounded) return;
    heightsRef.current.set(id, rounded);
    setMeasureVersion((v) => v + 1);
  }, []);

  const observeRow = useCallback(
    (id: string, node: HTMLElement | null) => {
      const previous = observersRef.current.get(id);
      if (previous) {
        previous.disconnect();
        observersRef.current.delete(id);
      }
      if (!node) return;
      setRowHeight(id, node.getBoundingClientRect().height);
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
          setRowHeight(id, height);
        }
      });
      observer.observe(node);
      observersRef.current.set(id, observer);
    },
    [setRowHeight],
  );

  const offsets = useMemo(() => {
    const arr: number[] = Array.from({ length: memories.length + 1 }, () => 0);
    for (let i = 0; i < memories.length; i += 1) {
      const h = heightsRef.current.get(memories[i].id) ?? DEFAULT_ROW_HEIGHT;
      arr[i + 1] = arr[i] + h;
    }
    return arr;
  }, [memories, measureVersion]);

  const totalHeight = offsets[memories.length] ?? 0;
  const startIndex = Math.min(memories.length, findStartIndex(offsets, scrollTop));
  const visibleStart = Math.max(0, startIndex - overscan);

  const endIndex = useMemo(() => {
    const target = scrollTop + viewportHeight;
    let end = startIndex;
    while (end < memories.length && offsets[end] < target) end += 1;
    return Math.min(memories.length, end + overscan);
  }, [offsets, startIndex, scrollTop, viewportHeight, memories.length, overscan]);

  const padTop = offsets[visibleStart] ?? 0;
  const windowed = memories.slice(visibleStart, endIndex);

  return (
    <div
      ref={containerRef}
      className="memory-grid memory-grid-virtual"
      style={{ maxHeight, overflowY: "auto", position: "relative" }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      data-virtual-start={visibleStart}
      data-virtual-end={endIndex}
      data-virtual-total={memories.length}
      data-virtual-total-height={totalHeight}
      aria-rowcount={memories.length}
    >
      <div style={{ height: totalHeight, position: "relative" }}>
        <div style={{ transform: `translateY(${padTop}px)` }}>
          {windowed.map((memory) => (
            <div
              key={memory.id}
              ref={(node) => observeRow(memory.id, node)}
              data-row-id={memory.id}
              style={{ boxSizing: "border-box" }}
            >
              {renderCard(memory)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
