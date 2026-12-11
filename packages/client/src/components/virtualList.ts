import {
  useWindowVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

interface WindowVirtualizerOptions {
  count: number;
  /** Best guess per row; rows are measured after render, so this only
   *  needs to be close enough to keep the scrollbar steady. */
  estimateSize: (index: number) => number;
  getItemKey: (index: number) => string;
  overscan?: number;
}

/** Windowed rendering for a list that sits somewhere in the page, below
 *  other content. The document scrolls (so react-router's
 *  `<ScrollRestoration />` can restore it), so the window is the scroll
 *  element. Attach `listRef` to the list's outer element (sized to
 *  `virtualizer.getTotalSize()`), render only
 *  `virtualizer.getVirtualItems()`, and offset each by
 *  `item.start - scrollMargin`. Rows are measured via
 *  `virtualizer.measureElement` + `data-index`, so heights may vary. */
export function useWindowListVirtualizer({
  count,
  estimateSize,
  getItemKey,
  overscan = 10,
}: WindowVirtualizerOptions): {
  virtualizer: Virtualizer<Window, Element>;
  listRef: RefObject<HTMLDivElement | null>;
  scrollMargin: number;
} {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const hasRows = count > 0;

  // The list's offset within the document: content above it (headers,
  // wrapping filter chips) can change height, so re-measure when it does.
  // Callers may render an empty state instead of the list, so re-run once
  // rows (and with them the list element) appear.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const margin = list.getBoundingClientRect().top + window.scrollY;
      setScrollMargin((prev) => (Math.abs(prev - margin) < 1 ? prev : margin));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    if (list.parentElement) observer.observe(list.parentElement);
    return () => observer.disconnect();
  }, [hasRows]);

  const virtualizer = useWindowVirtualizer({
    count,
    estimateSize,
    getItemKey,
    overscan,
    scrollMargin,
  });

  return { virtualizer, listRef, scrollMargin };
}
