import { Link, NavLink, useLocation } from 'react-router-dom';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  isActive ? 'dock__link is-active' : 'dock__link';

const iconProps = {
  className: 'dock__icon',
  'aria-hidden': true,
  viewBox: '0 0 24 24',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

export default function AppDock() {
  const location = useLocation();
  return (
    <nav className="dock" aria-label="主导航">
      <NavLink to="/" end replace className={linkClass}>
        <svg {...iconProps}>
          <path d="M4 10l8-6.5 8 6.5v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
          <path className="dock__icon-detail" d="M10 16.5v-4h4v4z" />
        </svg>
        <span>今天</span>
      </NavLink>
      <NavLink to="/ledger" replace className={linkClass}>
        <svg {...iconProps}>
          <path d="M5.5 3.5h13A1.5 1.5 0 0 1 20 5v12a1 1 0 0 1-1 1h-4l-3 3-3-3H5a1 1 0 0 1-1-1V5a1.5 1.5 0 0 1 1.5-1.5z" />
          <path className="dock__icon-detail" d="M8 8h8m-8 5h6" />
        </svg>
        <span>流水</span>
      </NavLink>
      <Link
        className="dock__plus"
        to="/add"
        state={{ backgroundLocation: location }}
        aria-label="记一笔"
      >
        <svg {...iconProps}>
          <path d="M12 4v16M4 12h16" stroke="currentColor" strokeWidth="2.6" />
        </svg>
      </Link>
      <NavLink to="/reports" replace className={linkClass}>
        <svg {...iconProps}>
          <rect x="3.5" y="13" width="3.6" height="7" rx=".7" />
          <rect x="10.2" y="8.5" width="3.6" height="11.5" rx=".7" />
          <rect x="16.9" y="3.5" width="3.6" height="16.5" rx=".7" />
        </svg>
        <span>报表</span>
      </NavLink>
      <NavLink to="/settings" replace className={linkClass}>
        <svg {...iconProps}>
          <path d="M12 3.2l7.6 4.4v8.8L12 20.8l-7.6-4.4V7.6z" />
          <circle className="dock__icon-detail" cx="12" cy="12" r="3" />
        </svg>
        <span>设置</span>
      </NavLink>
    </nav>
  );
}
