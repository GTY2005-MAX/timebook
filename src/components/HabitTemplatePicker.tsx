import { useEffect, useId, useRef, useState } from 'react';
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
import { Button } from './Button';
import { useDialogFocus } from './useDialogFocus';

const cleanName = (value: string) => value.trim().replace(/\s+/g, ' ');
const nameKey = (value: string) => cleanName(value).toLocaleLowerCase('zh-CN');

export interface HabitTemplateLabels {
  addAction: string;
  addTitle: string;
  pickerLabel?: string;
  addSheetTitle: string;
  editSheetTitle: string;
  deleteSheetTitle: string;
  deleteCopy: (name: string) => string;
}

type SheetState = { type: 'add' } | { type: 'manage'; habitId: string };
type SheetView = 'add' | 'manage' | 'edit' | 'delete';

function PickButton({
  habit,
  selected,
  onSelect,
  onManage,
}: {
  habit: Habit;
  selected: boolean;
  onSelect: () => void;
  onManage: (trigger: HTMLButtonElement) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const suppress = useRef(false);
  const keyboard = useRef(false);

  function clearTimer() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }

  function manage(holdClick: boolean) {
    if (!buttonRef.current) return;
    if (holdClick) {
      suppress.current = true;
      const controller = new AbortController();
      const release = () => {
        controller.abort();
        window.setTimeout(() => {
          suppress.current = false;
        }, 0);
      };
      ['pointerup', 'pointercancel'].forEach((type) =>
        window.addEventListener(type, release, {
          capture: true,
          once: true,
          signal: controller.signal,
        }));
    }
    onManage(buttonRef.current);
  }

  function start(x: number, y: number) {
    clearTimer();
    origin.current = { x, y };
    timer.current = window.setTimeout(() => {
      timer.current = null;
      manage(true);
    }, 500);
  }

  useEffect(() => clearTimer, []);

  function down(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    suppress.current = keyboard.current = false;
    start(event.clientX, event.clientY);
  }

  function keyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      manage(false);
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat && timer.current === null) {
        keyboard.current = true;
        start(0, 0);
      }
    }
  }

  function keyUp(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if ((event.key !== ' ' && event.key !== 'Enter') || !keyboard.current) return;
    event.preventDefault();
    const pending = timer.current !== null;
    clearTimer();
    if (pending) onSelect();
    window.setTimeout(() => {
      keyboard.current = suppress.current = false;
    }, 0);
  }

  return (
    <button
      ref={buttonRef}
      className="habit-pick"
      type="button"
      aria-pressed={selected}
      title="长按可编辑或删除"
      onPointerDown={down}
      onPointerMove={(event) =>
        timer.current !== null &&
        Math.hypot(
          event.clientX - origin.current.x,
          event.clientY - origin.current.y,
        ) > 10 &&
        clearTimer()
      }
      onPointerUp={clearTimer}
      onPointerLeave={clearTimer}
      onPointerCancel={() => {
        clearTimer();
        suppress.current = false;
      }}
      onKeyDown={keyDown}
      onKeyUp={keyUp}
      onContextMenu={(event) => {
        event.preventDefault();
        manage(false);
      }}
      onClick={(event) => {
        if (suppress.current || keyboard.current) {
          event.preventDefault();
          suppress.current = keyboard.current = false;
        } else {
          onSelect();
        }
      }}
    >
      {habit.name}
    </button>
  );
}

function Sheet({
  state,
  habits,
  labels,
  onAdd,
  onUpdate,
  onDelete,
  onClose,
}: {
  state: SheetState;
  habits: Habit[];
  labels: HabitTemplateLabels;
  onAdd: (name: string, detail: string) => void;
  onUpdate: (id: string, name: string, detail: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const ids = [useId(), useId(), useId(), useId()];
  const panelRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const safeRef = useRef<HTMLButtonElement>(null);
  const habit = state.type === 'manage'
    ? habits.find((item) => item.id === state.habitId)
    : undefined;
  const [view, setView] = useState<SheetView>(
    state.type === 'add' ? 'add' : 'manage',
  );
  const [name, setName] = useState(habit?.name ?? '');
  const [detail, setDetail] = useState(habit?.detail ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    if (view === 'add' || view === 'edit') {
      nameRef.current?.focus();
      if (view === 'edit') nameRef.current?.select();
    } else {
      (view === 'manage' ? editRef : safeRef).current?.focus();
    }
  }, [view]);
  useDialogFocus(panelRef, nameRef, onClose);

  if (state.type === 'manage' && !habit) return null;
  const isForm = view === 'add' || view === 'edit';
  const title = view === 'add'
    ? labels.addSheetTitle
    : view === 'edit'
      ? labels.editSheetTitle
      : view === 'delete'
        ? labels.deleteSheetTitle
        : habit?.name;

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = cleanName(name);
    if (!value) {
      setError('名称不能为空');
      return;
    }
    if (habits.some((item) =>
      item.id !== habit?.id && nameKey(item.name) === nameKey(value))) {
      setError('已有同名事项');
      return;
    }
    if (view === 'add') onAdd(value, detail.trim());
    else if (habit) onUpdate(habit.id, value, detail.trim());
    onClose();
  }

  return createPortal(
    <div className="habit-sheet-layer">
      <div className="habit-sheet-backdrop" aria-hidden="true" onClick={onClose} />
      <section
        ref={panelRef}
        className="habit-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={ids[0]}
      >
        <div className="habit-sheet__header">
          <h2 id={ids[0]}>{title}</h2>
          <button
            className="habit-sheet__close"
            type="button"
            aria-label="关闭"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        {isForm && (
          <form className="habit-sheet__form" onSubmit={submit} noValidate>
            <div className="field">
              <label htmlFor={ids[1]}>名称</label>
              <input
                id={ids[1]}
                ref={nameRef}
                value={name}
                maxLength={80}
                placeholder="例如：写周报、阅读、锻炼"
                autoComplete="off"
                onChange={(event) => {
                  setName(event.target.value);
                  setError('');
                }}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? ids[3] : undefined}
              />
              {error && <p id={ids[3]} className="form-error" role="alert">{error}</p>}
            </div>
            <div className="field">
              <label htmlFor={ids[2]}>具体做法</label>
              <textarea
                id={ids[2]}
                className="habit-sheet__detail"
                value={detail}
                rows={3}
                onChange={(event) => setDetail(event.target.value)}
              />
            </div>
            <div className="habit-sheet__actions">
              <Button tone="primary" type="submit">
                {view === 'add' ? '添加' : '保存'}
              </Button>
              <Button
                tone="ghost"
                onClick={() => view === 'edit' ? setView('manage') : onClose()}
              >
                取消
              </Button>
            </div>
          </form>
        )}
        {view === 'manage' && habit && (
          <div className="habit-sheet__actions">
            <Button
              ref={editRef}
              tone="primary"
              onClick={() => {
                setName(habit.name);
                setDetail(habit.detail);
                setError('');
                setView('edit');
              }}
            >
              编辑
            </Button>
            <Button tone="danger" onClick={() => setView('delete')}>
              删除
            </Button>
            <Button tone="ghost" onClick={onClose}>
              取消
            </Button>
          </div>
        )}
        {view === 'delete' && habit && (
          <>
            <p className="habit-sheet__copy">{labels.deleteCopy(habit.name)}</p>
            <div className="habit-sheet__actions">
              <Button
                tone="danger"
                className="habit-sheet__danger-confirm"
                onClick={() => {
                  onDelete(habit.id);
                  onClose();
                }}
              >
                确认删除
              </Button>
              <Button
                ref={safeRef}
                tone="ghost"
                onClick={() => setView('manage')}
              >
                取消
              </Button>
            </div>
          </>
        )}
      </section>
    </div>,
    document.body,
  );
}

export function useHabitTemplatePicker({
  items,
  setItems,
  selectedValue,
  onApply,
  labels,
}: {
  items: Habit[];
  setItems: Dispatch<SetStateAction<Habit[]>>;
  selectedValue: string;
  onApply: (habit: Habit) => void;
  labels: HabitTemplateLabels;
}) {
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  function open(state: SheetState, target: HTMLButtonElement) {
    trigger.current = target;
    setSheet(state);
  }

  function close() {
    const target = trigger.current;
    trigger.current = null;
    setSheet(null);
    window.setTimeout(() => (target?.isConnected ? target : addRef.current)?.focus());
  }

  return {
    controls: (
      <div className="habit-picks" aria-label={labels.pickerLabel ?? labels.addTitle}>
        {items.map((habit) => (
          <PickButton
            key={habit.id}
            habit={habit}
            selected={selectedValue === habit.name}
            onSelect={() => onApply(habit)}
            onManage={(target) => open({ type: 'manage', habitId: habit.id }, target)}
          />
        ))}
        <button
          ref={addRef}
          className="habit-add"
          type="button"
          aria-label={labels.addAction}
          title={labels.addTitle}
          onClick={(event) => open({ type: 'add' }, event.currentTarget)}
        >
          <span aria-hidden="true">+</span>
        </button>
      </div>
    ),
    sheet: sheet ? (
      <Sheet
        state={sheet}
        habits={items}
        labels={labels}
        onAdd={(name, detail) => setItems((current) => [
          ...current,
          { id: createId(), name, detail, createdAt: new Date().toISOString() },
        ])}
        onUpdate={(id, name, detail) => setItems((current) =>
          current.map((item) => item.id === id ? { ...item, name, detail } : item))}
        onDelete={(id) => setItems((current) => current.filter((item) => item.id !== id))}
        onClose={close}
      />
    ) : null,
  };
}

export default function HabitTemplatePicker(
  props: Parameters<typeof useHabitTemplatePicker>[0],
) {
  const picker = useHabitTemplatePicker(props);
  return <>{picker.controls}{picker.sheet}</>;
}
