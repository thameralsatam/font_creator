import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface Props<T> {
  items: T[];
  columns: number;
  /** ارتفاع الصف بالبكسل مع الفراغ بعده. */
  rowHeight: number;
  /** العنصر المطلوب إظهاره عند الفتح. */
  focusIndex?: number;
  className?: string;
  children: (item: T) => React.ReactNode;
}

const EXTRA = 3;

/** شبكة لا ترسم إلا الصفوف الظاهرة، فلا يثقل الاستوديو مع آلاف المحارف. */
export function VirtualGrid<T>({ items, columns, rowHeight, focusIndex = -1, className = '', children }: Props<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const measure = () => {
    const el = ref.current;
    if (el) setView({ top: el.scrollTop, height: el.clientHeight });
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || focusIndex < 0) return;
    const top = Math.floor(focusIndex / columns) * rowHeight;
    if (top < el.scrollTop || top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top - rowHeight);
    measure();
  }, [focusIndex, columns, rowHeight]);

  const rows = Math.ceil(items.length / columns);
  const first = Math.max(0, Math.floor(view.top / rowHeight) - EXTRA);
  const last = Math.min(rows, Math.ceil((view.top + view.height) / rowHeight) + EXTRA);

  return (
    <div ref={ref} onScroll={measure} className={`overflow-y-auto ${className}`}>
      <div style={{ height: rows * rowHeight, position: 'relative' }}>
        <div
          className="absolute inset-x-0 grid gap-1.5"
          style={{ top: first * rowHeight, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: rowHeight - 6 }}
        >
          {items.slice(first * columns, last * columns).map(children)}
        </div>
      </div>
    </div>
  );
}
