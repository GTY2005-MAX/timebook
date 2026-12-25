import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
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
  readHabits,
  readPlanHabits,
  readPlans,
  readRecords,
  writeHabits,
  writePlanHabits,
  writePlans,
  writeRecords,
} from './lib/storage';

interface PagePanelProps {
  active: boolean;
  children: ReactNode;
}

function PagePanel({ active, children }: PagePanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (panelRef.current) {
      panelRef.current.inert = !active;
    }
  }, [active]);

  return (
    <div
      className="page-panel"
      ref={panelRef}
      data-active={active ? 'true' : 'false'}
      aria-hidden={!active}
    >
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

  const requestNavigation = useCallback(
    (targetPath: string) => {
      if (
        location.pathname === '/plans' &&
        targetPath !== '/plans' &&
        planIsDirty
      ) {
        setPendingPath(targetPath);
        return false;
      }
      return true;
    },
    [location.pathname, planIsDirty],
  );
  const { activeIndex, pageRef, trackRef, trackStyle } =
    useSwipePages(requestNavigation);

  useEffect(() => {
    writeRecords(records);
  }, [records]);

  useEffect(() => {
    writeHabits(habits);
  }, [habits]);

  useEffect(() => {
    writePlans(plans);
  }, [plans]);

  useEffect(() => {
    writePlanHabits(planHabits);
  }, [planHabits]);

  function handleNavClick(
    event: ReactMouseEvent<HTMLAnchorElement>,
    targetPath: string,
  ) {
    if (!requestNavigation(targetPath)) {
      event.preventDefault();
    }
  }

  function confirmLeavePlan() {
    if (!pendingPath) return;
    const target = pendingPath;
    setPendingPath(null);
    setPlanIsDirty(false);
    setDiscardPlanRequest((current) => current + 1);
    navigate(target);
  }

  return (
    <TimebookProvider
      value={{
        records,
        setRecords,
        habits,
        setHabits,
        plans,
        setPlans,
        planHabits,
        setPlanHabits,
        planIsDirty,
        setPlanIsDirty,
        discardPlanRequest,
      }}
    >
      <div className="app">
        <header className="site-header">
          <div className="site-header__inner">
            <NavLink
              className="brand"
              to="/"
              aria-label="计时本首页"
              onClick={(event) => handleNavClick(event, '/')}
            >
              计时本
            </NavLink>
            <RecordTransferControl />
          </div>
        </header>

        <nav className="site-nav" aria-label="主导航">
          <div className="site-nav__inner">
              <NavLink
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to="/"
                end
                onClick={(event) => handleNavClick(event, '/')}
              >
                事项
              </NavLink>
              <NavLink
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to="/plans"
                onClick={(event) => handleNavClick(event, '/plans')}
              >
                计划
              </NavLink>
              <NavLink
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to="/records"
                onClick={(event) => handleNavClick(event, '/records')}
              >
                记录
              </NavLink>
              <NavLink
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to="/summary"
                onClick={(event) => handleNavClick(event, '/summary')}
              >
                总结
              </NavLink>
          </div>
        </nav>

        <main className="page" ref={pageRef}>
          <div className="page-track" ref={trackRef} style={trackStyle}>
            <PagePanel active={activeIndex === 0}>
              <TimerPage />
            </PagePanel>
            <PagePanel active={activeIndex === 1}>
              <PlanPage />
            </PagePanel>
            <PagePanel active={activeIndex === 2}>
              <RecordsPage />
            </PagePanel>
            <PagePanel active={activeIndex === 3}>
              <DailySummaryPage />
            </PagePanel>
          </div>
        </main>
      </div>
      {pendingPath && (
        <ConfirmDialog
          message="计划尚未保存，确定放弃这些修改吗？"
          cancelLabel="继续编辑"
          confirmLabel="放弃修改"
          onCancel={() => setPendingPath(null)}
          onConfirm={confirmLeavePlan}
        />
      )}
    </TimebookProvider>
  );
}
