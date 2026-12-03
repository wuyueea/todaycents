import { useId } from 'react';

export function StatementStateIcon({ empty, className, plain = false }: {
  empty: boolean; className: string; plain?: boolean;
}) {
  const outline = useId();
  return (
    <svg className={className} viewBox="0 0 70 64" aria-hidden="true">
      <defs>
        <linearGradient id={outline} x2="0" y2="1">
          <stop stopColor="#f9d9c9" />
          <stop offset="1" stopColor="#c79c85" />
        </linearGradient>
      </defs>
      <path d={plain ? 'M16 3h31a8 8 0 0 1 8 8v37a8 8 0 0 1-8 8H16a8 8 0 0 1-8-8V11a8 8 0 0 1 8-8Z'
        : 'M43 56H16a8 8 0 0 1-8-8V11a8 8 0 0 1 8-8h31a8 8 0 0 1 8 8v18'}
        fill="none" stroke={`url(#${outline})`} strokeWidth="2.4" strokeLinecap="round" />
      <path d="M19 16h25M19 28h15M19 40h8"
        fill="none" stroke="#f4d8ca" strokeWidth="3" strokeLinecap="round" />
      {!plain && <>
        <circle cx="55" cy="45" r="13" fill={empty ? '#ffc9a3' : '#e95b39'} />
        <path d={empty ? 'M55 39v12m-6-6h12' : 'M55 40v6m0 4v.25'}
          fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
      </>}
    </svg>
  );
}
