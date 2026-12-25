import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import ConfirmDialog from './components/ConfirmDialog';
import RecordTransferControl from './components/RecordTransferControl';
import { TimebookProvider } from './context';
import { useSwipePages } from './hooks/useSwipePages';
import DailySummaryPage from './pages/DailySummaryPage';
import PlanPage from './pages/PlanPage';
import RecordsPage from './pages/RecordsPage';
import TimerPage from './pages/TimerPage';
import {
  readHabits, readPlanHabits, readPlans, readRecords,
  writeHabits, writePlanHabits, writePlans, writeRecords,
} from './lib/storage';

const NAV = [
  ['/', '事项', TimerPage],
  ['/plans', '计划', PlanPage],
  ['/records', '记录', RecordsPage],
  ['/summary', '总结', DailySummaryPage],
] as const;

function Panel({ active, children }: { active: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.inert = !active;
  }, [active]);
  return (
    <div className="page-panel" ref={ref} data-active={String(active)} aria-hidden={!active}>
      {children}
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [records, setRecords] = useState(readRecords);
  const [habits, setHabits] = useState(readHabits);
  const [plans, setPlans] = useState(readPlans);
  const [planHabits, setPlanHabits] = useState(readPlanHabits);
  const [planIsDirty, setPlanIsDirty] = useState(false);
  const [discardPlanRequest, setDiscardPlanRequest] = useState(0);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const leave = useCallback((path: string) => {
    if (location.pathname === '/plans' && path !== '/plans' && planIsDirty) {
      setPendingPath(path);
      return false;
    }
    return true;
  }, [location.pathname, planIsDirty]);
  const { activeIndex, pageRef, trackRef, trackStyle } = useSwipePages(leave);

  useEffect(() => void writeRecords(records), [records]);
  useEffect(() => void writeHabits(habits), [habits]);
  useEffect(() => void writePlans(plans), [plans]);
  useEffect(() => void writePlanHabits(planHabits), [planHabits]);

  function click(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (!leave(path)) event.preventDefault();
  }

  function confirmLeave() {
    if (!pendingPath) return;
    const target = pendingPath;
    setPendingPath(null);
    setPlanIsDirty(false);
    setDiscardPlanRequest((value) => value + 1);
    navigate(target);
  }

  return (
    <TimebookProvider value={{
      records, setRecords, habits, setHabits, plans, setPlans,
      planHabits, setPlanHabits, planIsDirty, setPlanIsDirty,
      discardPlanRequest,
    }}>
      <div className="app">
        <header className="site-header">
          <div className="site-header__inner">
            <NavLink
              className="brand"
              to="/"
              aria-label="计时本首页"
              onClick={(event) => click(event, '/')}
            >
              计时本
            </NavLink>
            <RecordTransferControl />
          </div>
        </header>
        <nav className="site-nav" aria-label="主导航">
          <div className="site-nav__inner">
            {NAV.map(([path, label]) => (
              <NavLink
                key={path}
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to={path}
                end={path === '/'}
                onClick={(event) => click(event, path)}
              >
                {label}
              </NavLink>
            ))}
          </div>
        </nav>
        <main className="page" ref={pageRef}>
          <div className="page-track" ref={trackRef} style={trackStyle}>
            {NAV.map(([path, , Page], index) => (
              <Panel key={path} active={activeIndex === index}>
                <Page />
              </Panel>
            ))}
          </div>
        </main>
      </div>
      {pendingPath && (
        <ConfirmDialog
          message="计划尚未保存，确定放弃这些修改吗？"
          cancelLabel="继续编辑"
          confirmLabel="放弃修改"
          onCancel={() => setPendingPath(null)}
          onConfirm={confirmLeave}
        />
      )}
    </TimebookProvider>
  );
}
