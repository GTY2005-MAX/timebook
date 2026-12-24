import { useEffect, useRef, useState } from 'react';
import {
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { TimebookProvider } from './context';
import HabitsPage from './pages/HabitsPage';
import RecordsPage from './pages/RecordsPage';
import TimerPage from './pages/TimerPage';
import {
  readHabits,
  readRecords,
  writeHabits,
  writeRecords,
} from './lib/storage';

const SWIPE_ROUTES = ['/', '/habits', '/records'] as const;
const SWIPE_MIN_DISTANCE = 56;
const SWIPE_MAX_DURATION = 900;

export default function App() {
  const [records, setRecords] = useState(readRecords);
  const [habits, setHabits] = useState(readHabits);
  const location = useLocation();
  const navigate = useNavigate();
  const pageRef = useRef<HTMLElement>(null);
  const swipeStartRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    startedAt: number;
  } | null>(null);

  useEffect(() => {
    writeRecords(records);
  }, [records]);

  useEffect(() => {
    writeHabits(habits);
  }, [habits]);

  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;

    const currentIndex = SWIPE_ROUTES.indexOf(
      location.pathname as (typeof SWIPE_ROUTES)[number],
    );
    if (currentIndex === -1) return;

    function handlePointerDown(event: PointerEvent) {
      swipeStartRef.current = null;
      if (event.pointerType !== 'touch' || !event.isPrimary) return;

      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, button, a, label, [role="button"]')
      ) {
        return;
      }

      swipeStartRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        startedAt: performance.now(),
      };
    }

    function handlePointerUp(event: PointerEvent) {
      const start = swipeStartRef.current;
      swipeStartRef.current = null;
      if (!start || start.pointerId !== event.pointerId) return;

      const elapsed = performance.now() - start.startedAt;
      if (elapsed > SWIPE_MAX_DURATION) return;

      const deltaX = event.clientX - start.x;
      const deltaY = event.clientY - start.y;
      const horizontalDistance = Math.abs(deltaX);
      if (
        horizontalDistance < SWIPE_MIN_DISTANCE ||
        horizontalDistance <= Math.abs(deltaY) * 1.35
      ) {
        return;
      }

      const nextIndex = currentIndex + (deltaX < 0 ? 1 : -1);
      if (nextIndex >= 0 && nextIndex < SWIPE_ROUTES.length) {
        navigate(SWIPE_ROUTES[nextIndex]);
      }
    }

    function handlePointerCancel() {
      swipeStartRef.current = null;
    }

    page.addEventListener('pointerdown', handlePointerDown);
    page.addEventListener('pointerup', handlePointerUp);
    page.addEventListener('pointercancel', handlePointerCancel);

    return () => {
      page.removeEventListener('pointerdown', handlePointerDown);
      page.removeEventListener('pointerup', handlePointerUp);
      page.removeEventListener('pointercancel', handlePointerCancel);
    };
  }, [location.pathname, navigate]);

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
          </div>
        </nav>

        <main className="page" ref={pageRef}>
          <Routes>
            <Route path="/" element={<TimerPage />} />
            <Route path="/habits" element={<HabitsPage />} />
            <Route path="/records" element={<RecordsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>

        <footer className="site-footer">
          <p>数据仅保存在此浏览器 · 无需登录</p>
        </footer>
      </div>
    </TimebookProvider>
  );
}
