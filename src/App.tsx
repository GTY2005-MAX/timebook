import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { TimebookProvider } from './context';
import { useSwipePages } from './hooks/useSwipePages';
import DailySummaryPage from './pages/DailySummaryPage';
import HabitsPage from './pages/HabitsPage';
import RecordsPage from './pages/RecordsPage';
import TimerPage from './pages/TimerPage';
import {
  readHabits,
  readRecords,
  writeHabits,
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
  const [records, setRecords] = useState(readRecords);
  const [habits, setHabits] = useState(readHabits);
  const { activeIndex, pageRef, trackRef, trackStyle } = useSwipePages();

  useEffect(() => {
    writeRecords(records);
  }, [records]);

  useEffect(() => {
    writeHabits(habits);
  }, [habits]);

  return (
    <TimebookProvider
      value={{ records, setRecords, habits, setHabits }}
    >
      <div className="app">
        <header className="site-header">
          <div className="site-header__inner">
            <NavLink className="brand" to="/" aria-label="计时本首页">
              计时本
            </NavLink>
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
              >
                计时
              </NavLink>
              <NavLink
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to="/habits"
              >
                常做事项
              </NavLink>
              <NavLink
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to="/records"
              >
                记录
              </NavLink>
              <NavLink
                className={({ isActive }) =>
                  `site-nav__link${isActive ? ' is-active' : ''}`
                }
                to="/summary"
              >
                每日总结
              </NavLink>
          </div>
        </nav>

        <main className="page" ref={pageRef}>
          <div className="page-track" ref={trackRef} style={trackStyle}>
            <PagePanel active={activeIndex === 0}>
              <TimerPage />
            </PagePanel>
            <PagePanel active={activeIndex === 1}>
              <HabitsPage />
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
    </TimebookProvider>
  );
}
