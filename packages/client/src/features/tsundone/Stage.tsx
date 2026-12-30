import { motion } from "motion/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A slide's words above, and its exhibit standing on the walnut ledge that
 *  every slide shares. `children` gets the exhibit's measured size. */
export function Stage({
  title,
  lines,
  children,
  below,
}: {
  title: ReactNode;
  lines?: ReactNode;
  children: (size: { width: number; height: number }) => ReactNode;
  /** Labels hanging under the ledge. */
  below?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () =>
      setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: "easeOut" }}
        className="flex flex-col gap-3"
      >
        <h1 className="max-w-[18ch] font-display text-4xl leading-[1.05] font-semibold tracking-tight text-balance text-ink md:text-6xl">
          {title}
        </h1>
        {lines && (
          <div className="flex max-w-prose flex-col gap-1 text-base text-muted md:text-lg">
            {lines}
          </div>
        )}
      </motion.div>
      <div ref={ref} className="relative mt-6 min-h-0 flex-1">
        {size && children(size)}
      </div>
      <div className="shelf-ledge -mx-2 shrink-0" aria-hidden />
      {below}
    </>
  );
}
