import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useTimebook } from '../context';
import { createId } from '../lib/storage';
import {
  calculateDurationMinutes,
  formatDuration,
  toDateTimeLocalValue,
} from '../lib/time';
import type { TimeRecord } from '../types';

export default function TimerPage() {
  const { habits, setRecords } = useTimebook();
  const [initialTime] = useState(() => toDateTimeLocalValue(new Date()));
  const [startTime, setStartTime] = useState(initialTime);
  const [endTime, setEndTime] = useState(initialTime);
  const [activity, setActivity] = useState('');
  const [detail, setDetail] = useState('');
  const [formError, setFormError] = useState('');
  const [showSuccess, setShowSuccess] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const durationMinutes = calculateDurationMinutes(startTime, endTime);
  const isEarlier = durationMinutes !== null && durationMinutes < 0;
  const missingTime = durationMinutes === null;
  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) {
        window.clearTimeout(toastTimer.current);
      }
    };
  }, []);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError('');

    if (missingTime) {
      setFormError('请选择完整的开始时间和结束时间');
      return;
    }

    if (isEarlier) {
      setFormError('结束时间不能早于开始时间');
      return;
    }

    if (!activity) {
      setFormError('请选择做了什么事情');
      return;
    }

    const record: TimeRecord = {
      id: createId(),
      startTime,
      endTime,
      activity,
      detail: detail.trim(),
      durationMinutes: durationMinutes ?? 0,
      createdAt: new Date().toISOString(),
    };

    setRecords((current) => [...current, record]);

    const now = toDateTimeLocalValue(new Date());
    setStartTime(now);
    setEndTime(now);
    setActivity('');
    setDetail('');
    setShowSuccess(true);

    if (toastTimer.current !== null) {
      window.clearTimeout(toastTimer.current);
    }
    toastTimer.current = window.setTimeout(() => {
      setShowSuccess(false);
      toastTimer.current = null;
    }, 2_400);
  }

  return (
    <section aria-labelledby="timer-title">
      <div className="page-heading">
        <p className="eyebrow">快速记录</p>
        <h1 id="timer-title">这件事，花了多久？</h1>
        <p className="page-intro">
          选好起止时间，记下做了什么。所有内容只留在你的浏览器里。
        </p>
      </div>

      <form className="card form-stack" onSubmit={handleSubmit} noValidate>
        <div className="time-grid">
          <div className="field">
            <label htmlFor="start-time">开始时间</label>
            <input
              id="start-time"
              type="datetime-local"
              value={startTime}
              onChange={(event) => {
                setStartTime(event.target.value);
                setFormError('');
              }}
              aria-invalid={missingTime || isEarlier}
              aria-describedby={isEarlier ? 'time-error' : undefined}
            />
          </div>

          <div className="field">
            <label htmlFor="end-time">结束时间</label>
            <input
              id="end-time"
              type="datetime-local"
              value={endTime}
              onChange={(event) => {
                setEndTime(event.target.value);
                setFormError('');
              }}
              aria-invalid={missingTime || isEarlier}
              aria-describedby={isEarlier ? 'time-error' : undefined}
            />
          </div>
        </div>

        <div
          className={`duration-panel${isEarlier ? ' duration-panel--error' : ''}`}
          aria-live="polite"
        >
          <span className="duration-panel__label">总时长</span>
          {isEarlier ? (
            <strong id="time-error" className="error-text">
              结束时间不能早于开始时间
            </strong>
          ) : missingTime ? (
            <strong className="duration-panel__hint">
              请选择完整的开始和结束时间
            </strong>
          ) : (
            <strong className="duration-panel__value">
              {formatDuration(durationMinutes)}
            </strong>
          )}
        </div>

        <div className="field">
          <div className="field__label-row">
            <label htmlFor="activity">做了什么事情</label>
            <Link className="text-link" to="/habits">
              管理常做事项
            </Link>
          </div>
          <select
            id="activity"
            value={activity}
            onChange={(event) => {
              setActivity(event.target.value);
              setFormError('');
            }}
            disabled={habits.length === 0}
            aria-describedby={habits.length === 0 ? 'habit-empty-note' : undefined}
          >
            <option value="">
              {habits.length === 0 ? '暂无可选事项' : '请选择常做事项'}
            </option>
            {habits.map((habit) => (
              <option key={habit.id} value={habit.name}>
                {habit.name}
              </option>
            ))}
          </select>
          {habits.length === 0 && (
            <p id="habit-empty-note" className="field-help">
              还没有常做事项，请先
              <Link className="inline-link" to="/habits">
                添加常做事项
              </Link>
              。
            </p>
          )}
        </div>

        <div className="field">
          <label htmlFor="detail">具体怎么做</label>
          <textarea
            id="detail"
            value={detail}
            rows={5}
            placeholder="例如：先列出提纲，再完成第一版内容……"
            onChange={(event) => setDetail(event.target.value)}
          />
        </div>

        {formError && (
          <p className="form-error" role="alert">
            {formError}
          </p>
        )}

        <div className="form-actions">
          <button
            className="button button--primary button--wide-mobile"
            type="submit"
            disabled={isEarlier}
          >
            记录
          </button>
          <p className="form-actions__hint">结束时间可随时手动调整</p>
        </div>
      </form>

      {showSuccess && (
        <div className="toast" role="status" aria-live="polite">
          已记录
        </div>
      )}
    </section>
  );
}
