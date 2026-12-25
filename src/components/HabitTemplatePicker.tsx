import {
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type {
  Dispatch,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import { createId } from '../lib/storage';
import type { Habit } from '../types';

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 10;

function cleanHabitName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function habitNameKey(value: string): string {
  return cleanHabitName(value).toLocaleLowerCase('zh-CN');
}

export interface HabitTemplateLabels {
  addAction: string;
  addTitle: string;
  addSheetTitle: string;
  editSheetTitle: string;
  deleteSheetTitle: string;
  deleteCopy: (name: string) => string;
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
  labels: HabitTemplateLabels;
  onAdd: (name: string, detail: string) => void;
  onUpdate: (habitId: string, name: string, detail: string) => void;
  onDelete: (habitId: string) => void;
  onClose: () => void;
}

function HabitSheet({
  state,
  habits,
  labels,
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

  const isFormView = view === 'add' || view === 'edit';
  const title =
    view === 'add'
      ? labels.addSheetTitle
      : view === 'edit'
        ? labels.editSheetTitle
        : view === 'delete'
          ? labels.deleteSheetTitle
          : habit?.name;

  function submitDetails(event: FormEvent<HTMLFormElement>) {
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

        {isFormView && (
          <form className="habit-sheet__form" onSubmit={submitDetails} noValidate>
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
              {labels.deleteCopy(habit.name)}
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

interface HabitTemplatePickerProps {
  items: Habit[];
  setItems: Dispatch<SetStateAction<Habit[]>>;
  selectedValue: string;
  onApply: (habit: Habit) => void;
  labels: HabitTemplateLabels;
}

export default function HabitTemplatePicker({
  items,
  setItems,
  selectedValue,
  onApply,
  labels,
}: HabitTemplatePickerProps) {
  const [sheet, setSheet] = useState<HabitSheetState | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const sheetTriggerRef = useRef<HTMLButtonElement | null>(null);

  function openSheet(
    state: HabitSheetState,
    trigger: HTMLButtonElement,
  ) {
    sheetTriggerRef.current = trigger;
    setSheet(state);
  }

  function closeSheet() {
    const trigger = sheetTriggerRef.current;
    sheetTriggerRef.current = null;
    setSheet(null);
    window.setTimeout(() => {
      if (trigger?.isConnected) {
        trigger.focus();
      } else {
        addButtonRef.current?.focus();
      }
    }, 0);
  }

  function addItem(name: string, detail: string) {
    const item: Habit = {
      id: createId(),
      name,
      detail,
      createdAt: new Date().toISOString(),
    };
    setItems((current) => [...current, item]);
  }

  function updateItem(
    habitId: string,
    name: string,
    detail: string,
  ) {
    setItems((current) =>
      current.map((item) =>
        item.id === habitId ? { ...item, name, detail } : item,
      ),
    );
  }

  function deleteItem(habitId: string) {
    setItems((current) =>
      current.filter((item) => item.id !== habitId),
    );
  }

  return (
    <>
      <div className="habit-picks" aria-label={labels.addTitle}>
        {items.map((habit) => (
          <HabitPickButton
            key={habit.id}
            habit={habit}
            selected={selectedValue === habit.name}
            onSelect={() => onApply(habit)}
            onManage={(trigger) =>
              openSheet({ type: 'manage', habitId: habit.id }, trigger)
            }
          />
        ))}
        <button
          ref={addButtonRef}
          className="habit-add"
          type="button"
          aria-label={labels.addAction}
          title={labels.addTitle}
          onClick={(event) =>
            openSheet({ type: 'add' }, event.currentTarget)
          }
        >
          <span aria-hidden="true">+</span>
        </button>
      </div>

      {sheet && (
        <HabitSheet
          state={sheet}
          habits={items}
          labels={labels}
          onAdd={addItem}
          onUpdate={updateItem}
          onDelete={deleteItem}
          onClose={closeSheet}
        />
      )}
    </>
  );
}
