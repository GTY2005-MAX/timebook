import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { useHabitTemplatePicker } from '../components/HabitTemplatePicker';
import type { HabitTemplateLabels } from '../components/HabitTemplatePicker';
import Toast from '../components/Toast';
import { useTimebook } from '../context';
import { createId } from '../lib/storage';
import {
  addDaysToDateValue,
  calculateDurationMinutes,
  calculateClockDurationMinutes,
  combineDateAndTime,
  formatDateValue,
  formatDuration,
  parseDateValue,
  toDateStamp,
  toTimeValue,
} from '../lib/time';
import type { Habit, TimeRecord } from '../types';

const labels: HabitTemplateLabels = {
  addAction: '添加常做事项',
  addTitle: '添加常做事项',
  pickerLabel: '常做事项快捷按钮',
  addSheetTitle: '添加常做事项',
  editSheetTitle: '编辑常做事项',
  deleteSheetTitle: '删除常做事项？',
  deleteCopy: (name) => `确定删除“${name}”吗？已有记录不会受影响。`,
};

export default function TimerPage() {
  const { habits, setHabits, setRecords } = useTimebook();
  const [now] = useState(() => new Date());
  const [startDate, setStartDate] = useState(() => toDateStamp(now));
  const [endDate, setEndDate] = useState(() => toDateStamp(now));
  const [start, setStart] = useState(() => toTimeValue(now));
  const [end, setEnd] = useState(() => toTimeValue(now));
  const [activity, setActivity] = useState('');
  const [detail, setDetail] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const activityRef = useRef<HTMLTextAreaElement>(null);
  const picker = useHabitTemplatePicker({
    items: habits,
    setItems: setHabits,
    selectedValue: activity,
    onApply: applyHabit,
    labels,
  });
  const parsedStartDate = parseDateValue(startDate);
  const parsedEndDate = parseDateValue(endDate);
  const datedStart = parsedStartDate ? combineDateAndTime(parsedStartDate, start) : null;
  const datedEnd = parsedEndDate ? combineDateAndTime(parsedEndDate, end) : null;
  const duration = datedStart && datedEnd
    ? calculateDurationMinutes(datedStart, datedEnd)
    : null;
  const earlier = duration !== null && duration < 0;
  const missing = duration === null;

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  useLayoutEffect(() => {
    const field = activityRef.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, 120)}px`;
  }, [activity]);

  function applyHabit(habit: Habit) {
    setActivity(habit.name);
    setDetail(habit.detail);
    setError('');
    navigator.vibrate?.(10);
  }

  function changeStartTime(value: string) {
    setStart(value);
    if (
      startDate && startDate === endDate &&
      calculateClockDurationMinutes(value, end) !== null &&
      (calculateClockDurationMinutes(value, end) ?? 0) < 0
    ) {
      setEndDate(addDaysToDateValue(startDate, 1));
    }
    setError('');
  }

  function changeEndTime(value: string) {
    setEnd(value);
    if (
      startDate && startDate === endDate &&
      calculateClockDurationMinutes(start, value) !== null &&
      (calculateClockDurationMinutes(start, value) ?? 0) < 0
    ) {
      setEndDate(addDaysToDateValue(startDate, 1));
    }
    setError('');
  }

  function submit() {
    setError('');
    if (missing) return setError('请选择完整的开始和结束日期与时间');
    if (earlier) return setError('结束时间不能早于开始时间');
    const name = activity.trim();
    if (!name) return setError('请填写做了什么事情');

    const savedAt = new Date();
    const record: TimeRecord = {
      id: createId(),
      startTime: datedStart!,
      endTime: datedEnd!,
      activity: name,
      detail: detail.trim(),
      durationMinutes: duration ?? 0,
      createdAt: savedAt.toISOString(),
    };
    setRecords((current) => [...current, record]);
    const resetTime = toTimeValue(savedAt);
    const resetDate = toDateStamp(savedAt);
    setStartDate(resetDate);
    setEndDate(resetDate);
    setStart(resetTime);
    setEnd(resetTime);
    setActivity('');
    setDetail('');
    setSaved(true);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setSaved(false);
      toastTimer.current = null;
    }, 2_400);
  }

  return (
    <section className="page-content timer-page" aria-labelledby="timer-title">
      <h1 id="timer-title" className="sr-only">时间记录</h1>
      <form
        className="card form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        noValidate
      >
        <div className="time-grid">
          {([
            ['start', '开始', startDate, setStartDate, start, changeStartTime],
            ['end', '结束', endDate, setEndDate, end, changeEndTime],
          ] as const).map(([part, label, dateValue, dateSetter, timeValue, timeSetter]) => (
            <div className="time-field" key={part}>
              <label className="current-date-control timer-date-control">
                <span className="current-date-control__value">
                  {formatDateValue(dateValue)}
                </span>
                <input
                  id={`${part}-date`}
                  className="current-date-control__input"
                  type="date"
                  value={dateValue}
                  aria-label={`${label}日期`}
                  aria-invalid={!dateValue}
                  onChange={(event) => {
                    dateSetter(event.target.value);
                    setError('');
                  }}
                />
              </label>
              <div className="field">
                <label className="sr-only" htmlFor={`${part}-time`}>{label}时间</label>
                <input
                  id={`${part}-time`}
                  type="time"
                  step={60}
                  value={timeValue}
                  onChange={(event) => {
                    timeSetter(event.target.value);
                  }}
                  aria-invalid={missing || earlier}
                  aria-describedby={earlier ? 'time-error' : undefined}
                />
              </div>
            </div>
          ))}
        </div>
        <div className="activity-group">
          <div className="field">
            <label className="sr-only" htmlFor="activity">做了什么事情</label>
            <textarea
              id="activity"
              className="activity-input"
              ref={activityRef}
              value={activity}
              rows={1}
              maxLength={80}
              autoComplete="off"
              placeholder={habits.length ? '标题' : '输入做了什么事情'}
              onChange={(event) => {
                setActivity(event.target.value);
                setError('');
              }}
            />
          </div>
          {picker.controls}
        </div>
        <div className="field">
          <label className="sr-only" htmlFor="detail">具体怎么做</label>
          <textarea
            id="detail"
            value={detail}
            rows={5}
            placeholder="内容"
            onChange={(event) => setDetail(event.target.value)}
          />
        </div>
        <div
          className={`duration-panel${earlier ? ' duration-panel--error' : ''}`}
          aria-live="polite"
          aria-label="总时长"
        >
          {earlier ? (
            <strong id="time-error" className="error-text">
              结束时间不能早于开始时间
            </strong>
          ) : missing ? (
            <strong className="duration-panel__hint">
              请选择完整的开始和结束时间
            </strong>
          ) : (
            <strong className="duration-panel__value">{formatDuration(duration)}</strong>
          )}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="form-actions">
          <Button tone="primary" wide type="submit" disabled={earlier}>
            记录
          </Button>
        </div>
      </form>
      {picker.sheet}
      {saved && <Toast>已记录</Toast>}
    </section>
  );
}
