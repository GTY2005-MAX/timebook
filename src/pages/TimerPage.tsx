import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type {
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import Toast from '../components/Toast';
import { useTimebook } from '../context';
import { createId } from '../lib/storage';
import {
  calculateClockDurationMinutes,
  combineDateAndTime,
  formatDateValue,
  formatDuration,
  parseDateValue,
  toDateStamp,
  toTimeValue,
} from '../lib/time';
import type { Habit, TimeRecord } from '../types';

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 10;

function cleanHabitName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function habitNameKey(value: string): string {
  return cleanHabitName(value).toLocaleLowerCase('zh-CN');
}

interface HabitPickButtonProps {
  habit: Habit;
  selected: boolean;
  onSelect: () => void;
  onManage: (trigger: HTMLButtonElement) => void;
}

function HabitPickButton({
  habit,
  selected,
  onSelect,
  onManage,
}: HabitPickButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const pressTimer = useRef<number | null>(null);
  const pressOrigin = useRef({ x: 0, y: 0 });
  const suppressClick = useRef(false);
  const keyboardActivation = useRef(false);
  const keyboardPress = useRef(false);

  function clearPressTimer() {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  }

  function openManagement(suppressActivation: boolean) {
    if (!buttonRef.current) return;
    if (suppressActivation) {
      suppressClick.current = true;
      let released = false;
      const release = (event?: Event) => {
        if (
          event instanceof KeyboardEvent &&
          event.key !== ' ' &&
          event.key !== 'Enter'
        ) {
          return;
        }
        if (released) return;
        released = true;
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', release, true);
        window.removeEventListener('keyup', release, true);
        window.setTimeout(() => {
          suppressClick.current = false;
        }, 0);
      };
      window.addEventListener('pointerup', release, {
        capture: true,
        once: true,
      });
      window.addEventListener('pointercancel', release, {
        capture: true,
        once: true,
      });
      window.addEventListener('keyup', release, {
        capture: true,
        once: true,
      });
    }
    onManage(buttonRef.current);
  }

  function startPress(x: number, y: number) {
    clearPressTimer();
    pressOrigin.current = { x, y };
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      openManagement(true);
    }, LONG_PRESS_MS);
  }

  useEffect(() => {
    return clearPressTimer;
  }, []);

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    suppressClick.current = false;
    keyboardActivation.current = false;
    startPress(event.clientX, event.clientY);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (pressTimer.current === null) return;
    const distance = Math.hypot(
      event.clientX - pressOrigin.current.x,
      event.clientY - pressOrigin.current.y,
    );
    if (distance > LONG_PRESS_MOVE_TOLERANCE) {
      clearPressTimer();
    }
  }

  function handlePointerEnd() {
    clearPressTimer();
  }

  function handlePointerCancel() {
    clearPressTimer();
    suppressClick.current = false;
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      openManagement(false);
      return;
    }

    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (event.repeat || pressTimer.current !== null) return;

    keyboardActivation.current = true;
    keyboardPress.current = true;
    startPress(0, 0);
  }

  function handleKeyUp(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (
      (event.key !== ' ' && event.key !== 'Enter') ||
      !keyboardPress.current
    ) {
      return;
    }

    event.preventDefault();
    keyboardPress.current = false;
    const wasPending = pressTimer.current !== null;
    clearPressTimer();
    if (wasPending) {
      onSelect();
    }
    window.setTimeout(() => {
      keyboardActivation.current = false;
      suppressClick.current = false;
    }, 0);
  }

  return (
    <button
      ref={buttonRef}
      className="habit-pick"
      type="button"
      aria-pressed={selected}
      title="长按可编辑或删除"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerLeave={handlePointerEnd}
      onPointerCancel={handlePointerCancel}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onContextMenu={(event) => {
        event.preventDefault();
        openManagement(false);
      }}
      onClick={(event) => {
        if (suppressClick.current || keyboardActivation.current) {
          event.preventDefault();
          suppressClick.current = false;
          keyboardActivation.current = false;
          return;
        }
        onSelect();
      }}
    >
      {habit.name}
    </button>
  );
}

type HabitSheetState =
  | { type: 'add' }
  | { type: 'manage'; habitId: string };

interface HabitSheetProps {
  state: HabitSheetState;
  habits: Habit[];
  onAdd: (name: string, detail: string) => void;
  onUpdate: (habitId: string, name: string, detail: string) => void;
  onDelete: (habitId: string) => void;
  onClose: () => void;
}

function HabitSheet({
  state,
  habits,
  onAdd,
  onUpdate,
  onDelete,
  onClose,
}: HabitSheetProps) {
  const sheetTitleId = useId();
  const nameInputId = useId();
  const detailInputId = useId();
  const errorId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const safeButtonRef = useRef<HTMLButtonElement>(null);
  const habit =
    state.type === 'manage'
      ? habits.find((item) => item.id === state.habitId)
      : undefined;
  const [view, setView] = useState<'add' | 'manage' | 'edit' | 'delete'>(
    state.type === 'add' ? 'add' : 'manage',
  );
  const [name, setName] = useState(habit?.name ?? '');
  const [habitDetail, setHabitDetail] = useState(
    habit?.detail ?? '',
  );
  const [error, setError] = useState('');

  useEffect(() => {
    const appRoot = document.getElementById('root');
    if (!appRoot) return;
    appRoot.inert = true;
    return () => {
      appRoot.inert = false;
    };
  }, []);

  useEffect(() => {
    if (view === 'add' || view === 'edit') {
      inputRef.current?.focus();
      if (view === 'edit') inputRef.current?.select();
      return;
    }
    if (view === 'manage') {
      editButtonRef.current?.focus();
      return;
    }
    safeButtonRef.current?.focus();
  }, [view]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;

      const focusable = [...panelRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )];
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!panelRef.current.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  if (state.type === 'manage' && !habit) return null;

  const isNameForm = view === 'add' || view === 'edit';
  const title =
    view === 'add'
      ? '添加常做事项'
      : view === 'edit'
        ? '编辑常做事项'
        : view === 'delete'
          ? '删除常做事项？'
          : habit?.name;

  function submitName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = cleanHabitName(name);
    if (!cleaned) {
      setError('名称不能为空');
      return;
    }

    const duplicate = habits.some(
      (item) =>
        item.id !== (view === 'edit' ? habit?.id : undefined) &&
        habitNameKey(item.name) === habitNameKey(cleaned),
    );
    if (duplicate) {
      setError('已有同名事项');
      return;
    }

    if (view === 'add') {
      onAdd(cleaned, habitDetail.trim());
    } else if (habit) {
      onUpdate(habit.id, cleaned, habitDetail.trim());
    }
    onClose();
  }

  return createPortal(
    <div className="habit-sheet-layer">
      <div
        className="habit-sheet-backdrop"
        aria-hidden="true"
        onClick={onClose}
      />
      <section
        ref={panelRef}
        className="habit-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={sheetTitleId}
      >
        <div className="habit-sheet__header">
          <h2 id={sheetTitleId}>{title}</h2>
          <button
            className="habit-sheet__close"
            type="button"
            aria-label="关闭"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        {isNameForm && (
          <form className="habit-sheet__form" onSubmit={submitName} noValidate>
            <div className="field">
              <label htmlFor={nameInputId}>名称</label>
              <input
                id={nameInputId}
                ref={inputRef}
                type="text"
                value={name}
                maxLength={80}
                placeholder="例如：写周报、阅读、锻炼"
                autoComplete="off"
                onChange={(event) => {
                  setName(event.target.value);
                  setError('');
                }}
                aria-invalid={error !== ''}
                aria-describedby={error ? errorId : undefined}
              />
              {error && (
                <p id={errorId} className="form-error" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="field">
              <label htmlFor={detailInputId}>具体做法</label>
              <textarea
                id={detailInputId}
                className="habit-sheet__detail"
                value={habitDetail}
                rows={3}
                onChange={(event) =>
                  setHabitDetail(event.target.value)
                }
              />
            </div>
            <div className="habit-sheet__actions">
              <button
                className="button button--primary"
                type="submit"
              >
                {view === 'add' ? '添加' : '保存'}
              </button>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => {
                  if (view === 'edit') {
                    setView('manage');
                    setError('');
                  } else {
                    onClose();
                  }
                }}
              >
                取消
              </button>
            </div>
          </form>
        )}

        {view === 'manage' && habit && (
          <div className="habit-sheet__actions">
            <button
              ref={editButtonRef}
              className="button button--primary"
              type="button"
              onClick={() => {
                setName(habit.name);
                setHabitDetail(habit.detail ?? '');
                setError('');
                setView('edit');
              }}
            >
              编辑
            </button>
            <button
              className="button button--danger"
              type="button"
              onClick={() => setView('delete')}
            >
              删除
            </button>
            <button
              className="button button--ghost"
              type="button"
              onClick={onClose}
            >
              取消
            </button>
          </div>
        )}

        {view === 'delete' && habit && (
          <>
            <p className="habit-sheet__copy">
              确定删除“{habit.name}”吗？已有记录不会受影响。
            </p>
            <div className="habit-sheet__actions">
              <button
                className="button button--danger habit-sheet__danger-confirm"
                type="button"
                onClick={() => {
                  onDelete(habit.id);
                  onClose();
                }}
              >
                确认删除
              </button>
              <button
                ref={safeButtonRef}
                className="button button--ghost"
                type="button"
                onClick={() => setView('manage')}
              >
                取消
              </button>
            </div>
          </>
        )}
      </section>
    </div>,
    document.body,
  );
}

export default function TimerPage() {
  const { habits, setHabits, setRecords } = useTimebook();
  const [initialNow] = useState(() => new Date());
  const [selectedDate, setSelectedDate] = useState(() =>
    toDateStamp(initialNow),
  );
  const [startTime, setStartTime] = useState(() =>
    toTimeValue(initialNow),
  );
  const [endTime, setEndTime] = useState(() =>
    toTimeValue(initialNow),
  );
  const [activity, setActivity] = useState('');
  const [detail, setDetail] = useState('');
  const [formError, setFormError] = useState('');
  const [showSuccess, setShowSuccess] = useState(false);
  const [habitSheet, setHabitSheet] = useState<HabitSheetState | null>(null);
  const toastTimer = useRef<number | null>(null);
  const activityRef = useRef<HTMLTextAreaElement>(null);
  const addHabitButtonRef = useRef<HTMLButtonElement>(null);
  const sheetTriggerRef = useRef<HTMLButtonElement | null>(null);

  const durationMinutes = calculateClockDurationMinutes(startTime, endTime);
  const isEarlier = durationMinutes !== null && durationMinutes < 0;
  const missingTime = durationMinutes === null;
  const selectedDateLabel = formatDateValue(selectedDate);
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

  function selectHabit(habit: Habit) {
    setActivity(habit.name);
    setDetail(habit.detail ?? '');
    setFormError('');

    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(10);
    }
  }

  function openHabitSheet(
    state: HabitSheetState,
    trigger: HTMLButtonElement,
  ) {
    sheetTriggerRef.current = trigger;
    setHabitSheet(state);
  }

  function closeHabitSheet() {
    const trigger = sheetTriggerRef.current;
    sheetTriggerRef.current = null;
    setHabitSheet(null);
    window.setTimeout(() => {
      if (trigger?.isConnected) {
        trigger.focus();
      } else {
        addHabitButtonRef.current?.focus();
      }
    }, 0);
  }

  function addHabit(name: string, detail: string) {
    const habit: Habit = {
      id: createId(),
      name,
      detail,
      createdAt: new Date().toISOString(),
    };
    setHabits((current) => [...current, habit]);
  }

  function updateHabit(
    habitId: string,
    name: string,
    detail: string,
  ) {
    setHabits((current) =>
      current.map((habit) =>
        habit.id === habitId
          ? { ...habit, name, detail }
          : habit,
      ),
    );
  }

  function deleteHabit(habitId: string) {
    setHabits((current) =>
      current.filter((habit) => habit.id !== habitId),
    );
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

    const recordDate = parseDateValue(selectedDate);
    if (!recordDate) {
      setFormError('请选择当前日期');
      return;
    }

    const cleanedActivity = activity.trim();
    if (!cleanedActivity) {
      setFormError('请填写做了什么事情');
      return;
    }

    const savedAt = new Date();
    const datedStartTime = combineDateAndTime(recordDate, startTime);
    const datedEndTime = combineDateAndTime(recordDate, endTime);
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
    setSelectedDate(toDateStamp(savedAt));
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
          <div className="current-date-picker">
            <label className="current-date-control">
              <span className="current-date-control__prefix">
                当前日期：
              </span>
              <span className="current-date-control__value">
                {selectedDateLabel}
              </span>
              <input
                id="record-date"
                className="current-date-control__input"
                type="date"
                value={selectedDate}
                aria-invalid={!selectedDate}
                onChange={(event) => {
                  setSelectedDate(event.target.value);
                  setFormError('');
                }}
              />
            </label>
          </div>

          <div className="field">
            <label className="sr-only" htmlFor="start-time">
              开始时间
            </label>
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
            <label className="sr-only" htmlFor="end-time">
              结束时间
            </label>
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
          <div
            className="habit-picks"
            aria-label="常做事项快捷按钮"
          >
            {habits.map((habit) => (
              <HabitPickButton
                key={habit.id}
                habit={habit}
                selected={activity === habit.name}
                onSelect={() => selectHabit(habit)}
                onManage={(trigger) =>
                  openHabitSheet({ type: 'manage', habitId: habit.id }, trigger)
                }
              />
            ))}
            <button
              ref={addHabitButtonRef}
              className="habit-add"
              type="button"
              aria-label="添加常做事项"
              title="添加常做事项"
              onClick={(event) =>
                openHabitSheet({ type: 'add' }, event.currentTarget)
              }
            >
              <span aria-hidden="true">+</span>
            </button>
          </div>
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
      {habitSheet && (
        <HabitSheet
          state={habitSheet}
          habits={habits}
          onAdd={addHabit}
          onUpdate={updateHabit}
          onDelete={deleteHabit}
          onClose={closeHabitSheet}
        />
      )}
    </section>
  );
}
