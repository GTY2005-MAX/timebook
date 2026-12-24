import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import Toast from '../components/Toast';
import { useTimebook } from '../context';
import { createId } from '../lib/storage';
import {
  calculateClockDurationMinutes,
  combineDateAndTime,
  formatDuration,
  toTimeValue,
} from '../lib/time';
import type { TimeRecord } from '../types';

export default function TimerPage() {
  const { habits, setRecords } = useTimebook();
  const [initialTime] = useState(() => toTimeValue(new Date()));
  const [startTime, setStartTime] = useState(initialTime);
  const [endTime, setEndTime] = useState(initialTime);
  const [activity, setActivity] = useState('');
  const [detail, setDetail] = useState('');
  const [formError, setFormError] = useState('');
  const [showSuccess, setShowSuccess] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const activityRef = useRef<HTMLTextAreaElement>(null);

  const durationMinutes = calculateClockDurationMinutes(startTime, endTime);
  const isEarlier = durationMinutes !== null && durationMinutes < 0;
  const missingTime = durationMinutes === null;
  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) {
        window.clearTimeout(toastTimer.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    const field = activityRef.current;
    if (!field) return;

    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, 120)}px`;
  }, [activity]);

  function selectHabit(name: string) {
    setActivity(name);
    setFormError('');

    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(10);
    }
  }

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

    const cleanedActivity = activity.trim();
    if (!cleanedActivity) {
      setFormError('请填写做了什么事情');
      return;
    }

    const savedAt = new Date();
    const datedStartTime = combineDateAndTime(savedAt, startTime);
    const datedEndTime = combineDateAndTime(savedAt, endTime);
    if (!datedStartTime || !datedEndTime) {
      setFormError('请选择完整的开始时间和结束时间');
      return;
    }

    const record: TimeRecord = {
      id: createId(),
      startTime: datedStartTime,
      endTime: datedEndTime,
      activity: cleanedActivity,
      detail: detail.trim(),
      durationMinutes: durationMinutes ?? 0,
      createdAt: savedAt.toISOString(),
    };

    setRecords((current) => [...current, record]);

    const resetTime = toTimeValue(savedAt);
    setStartTime(resetTime);
    setEndTime(resetTime);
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
    <section className="page-content timer-page" aria-labelledby="timer-title">
      <h1 id="timer-title" className="sr-only">
        时间记录
      </h1>

      <form className="card form-stack" onSubmit={handleSubmit} noValidate>
        <div className="time-grid">
          <div className="field">
            <label htmlFor="start-time">开始时间</label>
            <input
              id="start-time"
              type="time"
              step={60}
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
              type="time"
              step={60}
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

        <div className="activity-group">
          <div className="field">
            <label className="sr-only" htmlFor="activity">
              做了什么事情
            </label>
            <textarea
              id="activity"
              className="activity-input"
              ref={activityRef}
              value={activity}
              rows={1}
              maxLength={80}
              autoComplete="off"
              placeholder={
                habits.length === 0 ? '输入做了什么事情' : '选择或输入事项'
              }
              onChange={(event) => {
                setActivity(event.target.value);
                setFormError('');
              }}
            />
          </div>
          {habits.length > 0 && (
            <div
              className="habit-picks"
              aria-label="已添加的常做事项快捷按钮"
            >
              {habits.map((habit) => (
                <button
                  key={habit.id}
                  className="habit-pick"
                  type="button"
                  aria-pressed={activity === habit.name}
                  onClick={() => selectHabit(habit.name)}
                >
                  {habit.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="field">
          <label className="sr-only" htmlFor="detail">
            具体怎么做
          </label>
          <textarea
            id="detail"
            value={detail}
            rows={5}
            placeholder="例如：先列出提纲，再完成第一版内容……"
            onChange={(event) => setDetail(event.target.value)}
          />
        </div>

        <div
          className={`duration-panel${isEarlier ? ' duration-panel--error' : ''}`}
          aria-live="polite"
          aria-label="总时长"
        >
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
        </div>
      </form>

      {showSuccess && <Toast>已记录</Toast>}
    </section>
  );
}
