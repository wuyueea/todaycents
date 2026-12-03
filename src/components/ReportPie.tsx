import { useLayoutEffect, useRef, useState } from 'react';
import { pieSlices } from '../domain/report';
import type { ReportCategory } from '../db/repos/reports';
import { formatCentsDisplay } from './AmountText';

const RING_SIZE = 116;
const RING_RADIUS = 49.5;
const RING_STROKE = 17;
const TOTAL_CLEARANCE = 2;

export function sliceShade(index: number): number {
  return (index % 6) + 1;
}

export function ReportPie({ categories, totalCents }: {
  categories: readonly ReportCategory[];
  totalCents: number;
}) {
  const slices = pieSlices(categories, totalCents);
  const total = formatCentsDisplay(totalCents);
  const ringRef = useRef<SVGSVGElement>(null);
  const totalRef = useRef<HTMLDivElement>(null);
  const [totalInside, setTotalInside] = useState(false);

  useLayoutEffect(() => {
    const ring = ringRef.current!;
    const label = totalRef.current!;
    function placeTotal() {
      // Keep both rows and their corners clear of the inner edge of the ring.
      const holeRadius = ring.getBoundingClientRect().width * (RING_RADIUS - RING_STROKE / 2) / RING_SIZE;
      const { width, height } = label.getBoundingClientRect();
      setTotalInside(Math.hypot(width / 2, height / 2) + TOTAL_CLEARANCE <= holeRadius);
    }
    placeTotal();
    const observer = new ResizeObserver(placeTotal);
    observer.observe(ring);
    observer.observe(label);
    return () => observer.disconnect();
  }, [total]);

  return (
    <div className="reports-pie">
      <div className="reports-pie__ring" data-total-inside={totalInside || undefined}>
        <svg ref={ringRef} className="reports-pie__svg" viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} aria-hidden="true" focusable="false">
          <g transform="rotate(-90 58 58)" fill="none" strokeWidth={RING_STROKE}>
            {slices.map(({ startAngle, sweepAngle }, index) => sweepAngle > 0 && (
              <circle key={categories[index].categoryId} data-slice={categories[index].categoryId}
                className={`reports-pie__slice--${sliceShade(index)}`}
                cx="58" cy="58" r={RING_RADIUS} pathLength="360"
                strokeDasharray={`${sweepAngle} ${360 - sweepAngle}`}
                strokeDashoffset={-startAngle} />
            ))}
          </g>
        </svg>
        <div ref={totalRef} className="reports-total reports-pie__total">
          <span>总支出</span>
          <strong className="num">{total}</strong>
        </div>
      </div>
      <ul className="reports-pie__legend" aria-label="支出最高的分类">
        {categories.slice(0, 4).map((category, index) => (
          <li key={category.categoryId}>
            <span className={`reports-rank__swatch reports-rank__swatch--${sliceShade(index)}`} aria-hidden="true" />
            <span className="reports-pie__name">{category.name || '未命名分类'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
