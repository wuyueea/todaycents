import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ReportPie, sliceShade } from '../../src/components/ReportPie';
import type { ReportCategory } from '../../src/db/repos/reports';

const ROWS: ReportCategory[] = [
  { categoryId: 'daily', name: '医疗设备维修与家庭日常开支基金', cents: 5000, percent: 50 },
  { categoryId: 'food', name: '饮食', cents: 2000, percent: 20 },
  { categoryId: 'transport', name: '交通', cents: 1000, percent: 10 },
  { categoryId: 'rent', name: '居住', cents: 900, percent: 9 },
  { categoryId: 'medical', name: '医疗', cents: 600, percent: 6 },
  { categoryId: 'other', name: '未分类', cents: 500, percent: 5 },
];

describe('ReportPie', () => {
  it('uses every category for the ring and exposes the four leading category names', () => {
    const html = renderToString(<ReportPie categories={ROWS} totalCents={10000} />);
    const legend = html.match(/<ul[^>]*>([\s\S]*?)<\/ul>/)?.[1];
    expect(html.match(/data-slice="/g)).toHaveLength(6);
    expect(html).toContain('data-slice="other"');
    expect(html).toContain('stroke-dasharray="180 180"');
    expect(legend?.match(/<li>/g)).toHaveLength(4);
    expect(legend).toContain(ROWS[0].name);
    expect(legend).not.toMatch(/50\.00|50%/);
    expect(legend).not.toContain('未分类');
    expect(html).toContain('100.00');
  });

  it('draws a complete ring for a single category', () => {
    const one = [{ ...ROWS[0], percent: 100 }];
    const html = renderToString(<ReportPie categories={one} totalCents={5000} />);
    expect(html.match(/data-slice="/g)).toHaveLength(1);
    expect(html).toContain('stroke-dasharray="360 0"');
    expect(html.match(/<li>/g)).toHaveLength(1);
  });

  it('cycles the six swatches in the same order used in the ranking', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(sliceShade)).toEqual([1, 2, 3, 4, 5, 6, 1]);
  });
});
