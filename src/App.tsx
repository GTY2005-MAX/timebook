import { useEffect, useState } from 'react';
import {
  Navigate,
  NavLink,
  Route,
  Routes,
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

export default function App() {
  const [records, setRecords] = useState(readRecords);
  const [habits, setHabits] = useState(readHabits);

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
          </div>
        </nav>

        <main className="page">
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
