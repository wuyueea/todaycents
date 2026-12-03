import { useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { EXIT_WINDOW_MS, installBackHandler } from './components/backButton';
import AppDock from './components/AppDock';
import GlobalPurgeUndo from './components/GlobalPurgeUndo';
import { Toast } from './components/Toast';
import { TxnDeleteProvider } from './components/TxnDelete';
import { projectTransactionsParent, useTxnEditReturn } from './components/TxnEditNavigation';
import TodayScreen from './screens/TodayScreen';
import QuickEntryScreen from './screens/QuickEntryScreen';
import type { QuickEntrySessionDraft } from './screens/QuickEntryScreen';
import LedgerScreen from './screens/LedgerScreen';
import TxnEditScreen from './screens/TxnEditScreen';
import AccountsScreen from './screens/AccountsScreen';
import SettingsScreen from './screens/SettingsScreen';
import BackupScreen from './screens/BackupScreen';
import TagsScreen from './screens/TagsScreen';
import CategoriesScreen from './screens/CategoriesScreen';
import ProjectsScreen from './screens/ProjectsScreen';
import ProjectDetailScreen from './screens/ProjectDetailScreen';
import ProjectTransactionsScreen from './screens/ProjectTransactionsScreen';
import FixedCostsScreen from './screens/FixedCostsScreen';
import ReportsScreen from './screens/ReportsScreen';
import StorageScreen from './screens/StorageScreen';
import { useDb } from './store/useDb';

/**
 * Where the retired /transfer page sends anyone who still points at it.
 *
 * 转账 now lives inside 随手记, so /transfer is only a compatibility redirect:
 * an old bookmark or a stale link lands on the entry form instead of a blank
 * route. Exported so the test can pin the destination without a DOM.
 */
export const LEGACY_TRANSFER_TARGET = '/add';

/**
 * App shell: the floating dock frame the router renders screens into.
 *
 * The database is opened here, not inside the screens, so a browser without
 * the native layer still gets a usable frame: the status line says the data
 * layer is not ready and the placeholder screens keep rendering. Network is
 * never involved; the only data path is the local SQLite singleton.
 */
export default function App() {
  const { db, error, bump } = useDb();
  const location = useLocation();
  const navigate = useNavigate();
  const txnEditReturn = useTxnEditReturn(location);
  // Android's back key: the newest sheet closes itself first, then the page
  // steps up one structural level, and only a tab can ask the shell to close.
  // The handler is installed once; it reads the current route from this ref so
  // a press after any navigation is judged against the screen on top.
  const locationRef = useRef(location);
  locationRef.current = location;
  const [exitHint, setExitHint] = useState(0);
  const [quickEntryDraft, setQuickEntryDraft] = useState<QuickEntrySessionDraft | null>(null);
  const entryReturnFocus = useRef<string | null>(null);
  useEffect(() => {
    if (entryReturnFocus.current === null || entryReturnFocus.current !== location.key) return;
    entryReturnFocus.current = null;
    document.querySelector<HTMLElement>('.dock__plus')?.focus({ preventScroll: true });
  }, [location.key]);
  // GlobalPurgeUndo owns the stored undo record, but the exit warning lives in
  // this shell. Lifting whether the bar is visible lets the warning stack above
  // it instead of covering the 撤销 action for two seconds.
  const [undoVisible, setUndoVisible] = useState(false);
  useEffect(
    () =>
      installBackHandler({
        navigate,
        historyBack: () => navigate(-1),
        current: () => locationRef.current,
        onExitPrompt: () => setExitHint((count) => count + 1),
      }),
    [navigate]
  );
  // The warning is shallow: it clears itself, and a route change clears it too,
  // so a stale “再按一次” cannot survive the next screen.
  useEffect(() => {
    if (exitHint === 0) return;
    const timer = window.setTimeout(() => setExitHint(0), EXIT_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [exitHint]);
  useEffect(() => setExitHint(0), [location.pathname]);
  const isEntryOpen = location.pathname === '/add';
  const locationState = location.state as {
    backgroundLocation?: typeof location;
    /** 账户 was opened from 随手记 to add or restore an account. */
    quickEntryOpen?: boolean;
  } | null;
  // Opening 随手记 keeps the page underneath mounted: the + navigates to /add
  // with the current location in state, and the base Routes render that saved
  // location. A direct /add (a stale link) has no saved page, so 今天 stands in.
  const backgroundLocation = locationState?.backgroundLocation;
  // 账户 can be opened from 随手记 when accounts are missing. Keep the sheet
  // mounted underneath (hidden) so the typed draft survives the detour; the
  // account screen returns by stepping back, which reveals the same instance.
  const quickEntryOpen =
    isEntryOpen || (location.pathname === '/accounts' && locationState?.quickEntryOpen === true);
  const baseLocation = isEntryOpen
    ? (backgroundLocation ?? { ...location, pathname: '/', search: '', hash: '' })
    : location;
  // 设置 is the fourth label; everything under it — and 账户, which moved
  // there when 设置 took its place — is a pushed page, so the dock steps out of
  // the way and the page owns the whole viewport. The centre + lives in the
  // dock on every tab.
  const isFullScreen = /^\/(add|transfer|accounts|txn\/[^/]+|settings\/.+)\/?$/.test(
    location.pathname
  );
  const isToday = baseLocation.pathname === '/';
  const isTabPage = /^\/(ledger\/?|reports\/?|settings\/?)?$/.test(baseLocation.pathname);
  const isV1Main =
    isTabPage ||
    baseLocation.pathname === '/accounts' ||
    baseLocation.pathname.startsWith('/txn/') ||
    baseLocation.pathname === '/settings/categories' ||
    baseLocation.pathname === '/settings/tags' ||
    baseLocation.pathname === '/settings/projects' ||
    baseLocation.pathname.startsWith('/settings/projects/') ||
    baseLocation.pathname === '/settings/fixed' ||
    baseLocation.pathname === '/settings/backup' ||
    baseLocation.pathname === '/settings/storage';
  const pageOwnsDbStatus = isToday || /^\/(ledger|reports|settings(?:\/storage)?)\/?$/.test(baseLocation.pathname);
  const status = db || pageOwnsDbStatus ? null : error ? '数据层未就绪' : '正在加载数据…';
  const onTxnList = /^(\/|\/ledger\/?|\/settings\/projects\/[^/]+\/?)$/.test(location.pathname)
    || projectTransactionsParent(location.pathname) !== null;

  return (
    <div
      className={['app-shell', isTabPage && 'app-shell--tabs', isFullScreen && 'app-shell--full']
        .filter(Boolean).join(' ')}
      data-testid="app-root"
    >
      {/* The Android status bar floats over the WebView; without this the
          scrolling page slides underneath it. A fixed translucent strip keeps
          the app's content below the bar while the bar stays legible. */}
      <div className="status-veil" aria-hidden="true" />

      <main className={isV1Main ? 'app-main app-main--v1' : 'app-main'} inert={isEntryOpen}>
        {status !== null && (
          <p className="app-db-status" role="status">
            {status}
          </p>
        )}

        <TxnDeleteProvider
          db={db}
          bump={bump}
          routeKey={location.key}
          routePath={location.pathname}
          onListPage={onTxnList}
          dock={!isFullScreen}
          stacked={undoVisible}
        >
          <Routes location={baseLocation}>
            <Route path="/" element={<TodayScreen editReturn={txnEditReturn} />} />
            <Route path="/ledger" element={<LedgerScreen editReturn={txnEditReturn} />} />
            <Route path="/reports" element={<ReportsScreen />} />
            <Route path="/accounts" element={<AccountsScreen />} />
            {/* The old transfer page is gone; its links land on 随手记. */}
            <Route path="/transfer" element={<Navigate to={LEGACY_TRANSFER_TARGET} replace />} />
            <Route path="/txn/:id" element={<TxnEditScreen />} />
            <Route path="/settings" element={<SettingsScreen />} />
            <Route path="/settings/backup" element={<BackupScreen />} />
            <Route path="/settings/storage" element={<StorageScreen onLedgerReset={() => setQuickEntryDraft(null)} />} />
            <Route path="/settings/tags" element={<TagsScreen />} />
            <Route path="/settings/categories" element={<CategoriesScreen />} />
            <Route path="/settings/projects" element={<ProjectsScreen />} />
            <Route path="/settings/projects/:id" element={<ProjectDetailScreen editReturn={txnEditReturn} />} />
            <Route path="/settings/projects/:id/transactions" element={<ProjectTransactionsScreen editReturn={txnEditReturn} />} />
            <Route path="/settings/fixed" element={<FixedCostsScreen editReturn={txnEditReturn} />} />
            {/* Unknown paths go back to 今天 rather than rendering a blank page. */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </TxnDeleteProvider>
      </main>

      {/* The category/tag purge's ten-second undo survives a restart in SQLite.
          Only the four dock tabs read it here: pushed pages and 随手记 own the
          bottom of their screen, and the management pages show their own copy. */}
      {!isFullScreen && <GlobalPurgeUndo onActiveChange={setUndoVisible} />}

      {quickEntryOpen && (
        <div hidden={!isEntryOpen}>
          <QuickEntryScreen
            active={isEntryOpen}
            keptDraft={quickEntryDraft}
            onDraftChange={setQuickEntryDraft}
            onClose={() => {
              if (backgroundLocation) {
                entryReturnFocus.current = backgroundLocation.key;
                navigate(-1);
              } else navigate('/', { replace: true });
            }}
          />
        </div>
      )}

      {!isFullScreen && <AppDock />}

      {exitHint > 0 && (
        <Toast
          text="再按一次退出应用"
          className={undoVisible ? 'toast--above-dock-stacked' : 'toast--above-dock'}
        />
      )}
    </div>
  );
}
