import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useLocation } from 'react-router-dom';
import { Button } from '../components/Button';
import ConfirmDialog from '../components/ConfirmDialog';
import HabitTemplatePicker from '../components/HabitTemplatePicker';
import type { HabitTemplateLabels } from '../components/HabitTemplatePicker';
import Toast from '../components/Toast';
import { useTimebook } from '../context';
import { createId } from '../lib/storage';
import {
  calculateClockDurationMinutes, formatDateValue, parseDateValue, toDateStamp,
} from '../lib/time';
import type { DailyPlan, Habit, PlanItem } from '../types';

const labels: HabitTemplateLabels = {
  addAction: '添加常用事项',
  addTitle: '添加常用事项',
  addSheetTitle: '添加常用事项',
  editSheetTitle: '编辑常用事项',
  deleteSheetTitle: '删除常用事项？',
  deleteCopy: (name) => `确定删除“${name}”吗？已有计划不会受影响。`,
};

interface Row extends PlanItem {
  inherited?: boolean;
}

const blank = (id = createId()): Row =>
  ({ id, startTime: '', endTime: '', activity: '', detail: '' });

function following(end: string, id: string): Row {
  return end ? { ...blank(id), startTime: end, endTime: end, inherited: true } : blank(id);
}

const fromPlan = (plan?: DailyPlan): Row[] =>
  plan?.items.length ? plan.items.map((item) => ({ ...item })) : [blank()];

function inherits(rows: Row[]) {
  return rows.map((row, index) => row.inherited
    ? {
        ...row,
        startTime: rows[index - 1]?.endTime ?? '',
        endTime: rows[index - 1]?.endTime ?? '',
        inherited: Boolean(rows[index - 1]),
      }
    : row);
}

const isEmpty = (row: Row | PlanItem) =>
  ('inherited' in row && row.inherited) ||
  (!row.startTime && !row.endTime && !row.activity.trim() && !row.detail.trim());

const signature = (items: PlanItem[]) => JSON.stringify(
  items.filter((item) => !isEmpty(item)).map((item) =>
    [item.startTime, item.endTime, item.activity.trim(), item.detail.trim()]),
);

export default function PlanPage() {
  const location = useLocation();
  const {
    plans, setPlans, planHabits, setPlanHabits, setPlanIsDirty, discardPlanRequest,
  } = useTimebook();
  const [initial] = useState(() => {
    const date = toDateStamp(new Date());
    return { date, rows: fromPlan(plans.find((plan) => plan.date === date)) };
  });
  const [date, setDate] = useState(initial.date);
  const [rows, setRows] = useState(initial.rows);
  const [activeId, setActiveId] = useState(initial.rows[initial.rows.length - 1]?.id ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pendingDate, setPendingDate] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [entering, setEntering] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{
    id: string;
    shift: number;
  } | null>(null);
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef<number | null>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  const lastDiscard = useRef(discardPlanRequest);
  const removalRef = useRef<string | null>(null);
  const isPlan = location.pathname === '/plans';
  const saved = useMemo(() => plans.find((plan) => plan.date === date), [date, plans]);
  const dirty = useMemo(() => signature(rows), [rows]) !==
    useMemo(() => signature(saved?.items ?? []), [saved]);

  useEffect(() => setPlanIsDirty(isPlan && dirty), [dirty, isPlan, setPlanIsDirty]);
  useEffect(() => () => setPlanIsDirty(false), [setPlanIsDirty]);
  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
  }, []);
  useEffect(() => {
    if (!isPlan || !dirty) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    addEventListener('beforeunload', prevent);
    return () => removeEventListener('beforeunload', prevent);
  }, [dirty, isPlan]);
  useEffect(() => {
    if (discardPlanRequest === lastDiscard.current) return;
    lastDiscard.current = discardPlanRequest;
    const next = fromPlan(plans.find((plan) => plan.date === date));
    reset(next);
  }, [date, discardPlanRequest, plans]);
  useEffect(() => {
    if (!isPlan || !entering) return;
    const frame = window.requestAnimationFrame(() => {
      const group = document.getElementById(`plan-row-group-${entering}`);
      const add = group?.querySelector<HTMLElement>('.plan-row__add');
      add?.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [entering, isPlan]);

  function reset(next: Row[]) {
    removalRef.current = null;
    document.querySelector('.plan-rows')?.classList.remove('is-removing');
    document.querySelectorAll('.plan-row.is-removing').forEach((card) => {
      card.classList.remove('is-removing');
    });
    setRows(next);
    setActiveId(next[next.length - 1]?.id ?? '');
    setErrors({});
    setEntering(null);
    setRemoving(null);
  }

  function toast(message: string) {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => {
      setNotice('');
      noticeTimer.current = null;
    }, 2_400);
  }

  function switchDate(next: string) {
    reset(fromPlan(plans.find((plan) => plan.date === next)));
    setDate(next);
    setPendingDate(null);
    setPlanIsDirty(false);
  }

  function chooseDate(next: string) {
    if (!parseDateValue(next) || next === date) return;
    dirty ? setPendingDate(next) : switchDate(next);
  }

  function update(id: string, patch: Partial<PlanItem>) {
    setRows((current) => {
      const target = current.findIndex((row) => row.id === id);
      if (target < 0) return current;
      const changedEnd = 'endTime' in patch;
      return current.map((row, index) => {
        if (index === target) return { ...row, ...patch, inherited: false };
        if (index === target + 1 && row.inherited && changedEnd) {
          return { ...row, startTime: patch.endTime ?? '', endTime: patch.endTime ?? '' };
        }
        return row;
      });
    });
    setErrors((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function remove(id: string) {
    if (removalRef.current) return;
    const group = document.getElementById(`plan-row-group-${id}`);
    const rowsElement = group?.closest('.plan-rows');
    const card = group?.querySelector<HTMLElement>('.plan-row');
    if (!group || !rowsElement || !card) return;
    const groupElement = group;
    const rowsContainer = rowsElement;
    const cardElement = card;
    removalRef.current = id;
    rowsContainer.classList.add('is-removing');
    cardElement.classList.add('is-removing');
    if (entering === id) setEntering(null);

    function exitDone(event: AnimationEvent) {
      if (event.target !== cardElement || event.animationName !== 'plan-row-collapse') return;
      cardElement.removeEventListener('animationend', exitDone);
      if (removalRef.current !== id) return;
      if (rows.length === 1) {
        finishRemove(id);
        return;
      }
      const targetIndex = rows.findIndex((row) => row.id === id);
      const hasFollowing = targetIndex >= 0 && targetIndex < rows.length - 1;
      const gap = Number.parseFloat(getComputedStyle(rowsContainer).rowGap) || 0;
      const measuredElement = hasFollowing ? groupElement : cardElement;
      const height = measuredElement.getBoundingClientRect().height;
      setRemoving({ id, shift: -(height + gap) });
    }

    cardElement.addEventListener('animationend', exitDone);
  }

  function finishRemove(id: string) {
    if (removalRef.current !== id) return;
    removalRef.current = null;
    document.querySelector('.plan-rows')?.classList.remove('is-removing');
    const index = rows.findIndex((row) => row.id === id);
    const remaining = rows.filter((row) => row.id !== id);
    const next = inherits(remaining.length ? remaining : [blank()]);
    setRows(next);
    if (activeId === id) setActiveId(next[Math.min(Math.max(index, 0), next.length - 1)].id);
    setErrors((current) => {
      const copy = { ...current };
      delete copy[id];
      return copy;
    });
    setRemoving(null);
    if (rows.length === 1) setEntering(next[0].id);
  }

  function addAfter(id: string) {
    const nextId = createId();
    setRows((current) => {
      const index = current.findIndex((row) => row.id === id);
      return index < 0 ? current : [
        ...current.slice(0, index + 1),
        following(current[index].endTime, nextId),
        ...current.slice(index + 1),
      ];
    });
    setActiveId(nextId);
    setEntering(nextId);
    setErrors({});
  }

  function apply(habit: Habit) {
    const target = rows.find((row) => row.id === activeId) ?? rows[rows.length - 1];
    if (target) update(target.id, { activity: habit.name, detail: habit.detail });
  }

  function clear() {
    reset([blank()]);
  }

  function closeClear() {
    setClearOpen(false);
    window.setTimeout(() => clearRef.current?.focus(), 0);
  }

  function save() {
    if (removalRef.current) return;
    const found: Record<string, string> = {};
    const items: PlanItem[] = [];
    rows.forEach((row) => {
      if (isEmpty(row)) return;
      const duration = calculateClockDurationMinutes(row.startTime, row.endTime);
      const name = row.activity.trim();
      found[row.id] = duration === null
        ? '请选择完整的开始时间和结束时间'
        : duration < 0
          ? '结束时间不能早于开始时间'
          : !name
            ? '请填写做了什么事情'
            : '';
      if (!found[row.id]) {
        delete found[row.id];
        items.push({
          id: row.id, startTime: row.startTime, endTime: row.endTime,
          activity: name, detail: row.detail.trim(),
        });
      }
    });
    if (Object.keys(found).length) return setErrors(found);
    setPlans((current) => {
      const rest = current.filter((plan) => plan.date !== date);
      return items.length
        ? [...rest, { date, items, updatedAt: new Date().toISOString() }]
        : rest;
    });
    reset(items.length ? items : [blank()]);
    setPlanIsDirty(false);
    toast(items.length ? '计划已保存' : '计划已清空');
  }

  const active = rows.find((row) => row.id === activeId) ?? rows[rows.length - 1];
  const removingIndex = removing
    ? rows.findIndex((row) => row.id === removing.id)
    : -1;

  return (
    <section className="page-content plan-page" aria-labelledby="plan-title">
      <h1 id="plan-title" className="sr-only">每日计划</h1>
      <div className="plan-date-bar card">
        <label className="current-date-control">
          <span className="current-date-control__prefix">当前日期：</span>
          <span className="current-date-control__value">{formatDateValue(date)}</span>
          <input
            className="current-date-control__input"
            type="date"
            value={date}
            aria-label="选择计划日期"
            onChange={(event) => chooseDate(event.target.value)}
          />
        </label>
      </div>
      <div className="plan-template-bar card">
        <h2 className="sr-only">常用事项</h2>
        <HabitTemplatePicker
          items={planHabits}
          setItems={setPlanHabits}
          selectedValue={active?.activity ?? ''}
          onApply={apply}
          labels={labels}
        />
      </div>
      <div className="scroll-box plan-editor-scroll">
        <div className={`plan-rows${removing ? ' is-removing' : ''}`}>
          {rows.map((row, index) => {
            const error = errors[row.id];
            const isRemoving = removing?.id === row.id;
            const shiftsUp =
              Boolean(removing) &&
              rows.length > 1 &&
              (index > removingIndex ||
                (isRemoving && removingIndex === rows.length - 1));
            return (
              <div
                id={`plan-row-group-${row.id}`}
                className={`plan-row-group${
                  shiftsUp ? ' is-shifting-up' : ''
                }`}
                key={row.id}
                style={shiftsUp && removing
                  ? ({
                      '--plan-row-shift': `${removing.shift}px`,
                    } as CSSProperties)
                  : undefined}
                onFocus={() => setActiveId(row.id)}
                onAnimationEnd={(event) => {
                  if (event.target !== event.currentTarget || !removing) return;
                  const immediateFollower = index === removingIndex + 1;
                  const finalFollower =
                    isRemoving && removingIndex === rows.length - 1;
                  if (
                    shiftsUp &&
                    (immediateFollower || finalFollower)
                  ) finishRemove(removing.id);
                }}
              >
                <article
                  className={`plan-row card${active?.id === row.id ? ' is-active' : ''}${
                    entering === row.id ? ' is-entering' : ''
                  }${
                    isRemoving ? ' is-removing' : ''
                  }`}
                  onAnimationEnd={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (entering === row.id) {
                      const input = document.getElementById(`${row.id}-activity`);
                      if (input instanceof HTMLInputElement) {
                        input.focus({ preventScroll: true });
                      }
                      setEntering(null);
                    }
                  }}
                >
                  <div className="plan-row__fields">
                    {([
                      ['start', '开始时间', row.startTime],
                      ['end', '结束时间', row.endTime],
                    ] as const).map(([part, text, value]) => (
                      <Fragment key={part}>
                        <label className="sr-only" htmlFor={`${row.id}-${part}`}>
                          第 {index + 1} 行{text}
                        </label>
                        <input
                          className="plan-row__time"
                          id={`${row.id}-${part}`}
                          type="time"
                          step={60}
                          value={value}
                          aria-invalid={Boolean(error)}
                          onChange={(event) => update(row.id, {
                            [part === 'start' ? 'startTime' : 'endTime']: event.target.value,
                          })}
                        />
                      </Fragment>
                    ))}
                    <label className="sr-only" htmlFor={`${row.id}-activity`}>
                      第 {index + 1} 行做了什么事情
                    </label>
                    <input
                      className="plan-row__activity"
                      id={`${row.id}-activity`}
                      type="text"
                      value={row.activity}
                      maxLength={80}
                      placeholder="做了什么事情"
                      onChange={(event) => update(row.id, { activity: event.target.value })}
                    />
                  </div>
                  <div className="plan-row__detail-row">
                    <label className="sr-only" htmlFor={`${row.id}-detail`}>
                      第 {index + 1} 行具体怎么做
                    </label>
                    <textarea
                      id={`${row.id}-detail`}
                      className="plan-row__detail"
                      value={row.detail}
                      rows={1}
                      placeholder="具体怎么做"
                      onChange={(event) => update(row.id, { detail: event.target.value })}
                    />
                    <Button
                      tone="danger"
                      small
                      className="plan-row__delete"
                      aria-label={`删除第 ${index + 1} 行计划`}
                      onClick={() => remove(row.id)}
                    >
                      删除
                    </Button>
                  </div>
                  {error && <p className="form-error plan-row__error" role="alert">{error}</p>}
                </article>
                {index === rows.length - 1 && (
                  <Button
                    tone="secondary"
                    small
                    className="plan-row__add"
                    aria-label={`在第 ${index + 1} 行后添加计划`}
                    title="在下方添加计划"
                    onClick={() => addAfter(row.id)}
                  >
                    <span aria-hidden="true">＋</span>
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="plan-save-bar">
        <Button
          ref={clearRef}
          className="plan-clear-button"
          onClick={() => setClearOpen(true)}
        >
          清空
        </Button>
        <Button tone="primary" className="plan-save-button" onClick={save}>
          保存
        </Button>
      </div>
      {pendingDate && (
        <ConfirmDialog
          message="计划尚未保存，确定放弃这些修改吗？"
          cancelLabel="继续编辑"
          confirmLabel="放弃修改"
          onCancel={() => setPendingDate(null)}
          onConfirm={() => switchDate(pendingDate)}
        />
      )}
      {clearOpen && (
        <ConfirmDialog
          message="确定清空当前编辑的全部计划事项吗？"
          cancelLabel="取消"
          confirmLabel="确认清空"
          onCancel={closeClear}
          onConfirm={() => {
            clear();
            closeClear();
          }}
        />
      )}
      {notice && <Toast>{notice}</Toast>}
    </section>
  );
}
