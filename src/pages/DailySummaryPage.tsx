import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { Button } from '../components/Button';
import ConfirmDialog from '../components/ConfirmDialog';
import { useDialogFocus } from '../components/useDialogFocus';
import { useTimebook } from '../context';
import {
  calculateClockDurationMinutes,
  formatClockTime,
  formatDateValue,
  formatDuration,
  formatRecordDate,
  formatRecordTimeRange,
  parseDateValue,
  parseDateTimeLocal,
  toDateStamp,
} from '../lib/time';
import type { DailyPlan, PlanItem, TimeRecord } from '../types';

interface Group {
  key: string;
  label: string;
  records: TimeRecord[];
  plans: Array<{ item: PlanItem; records: TimeRecord[] }>;
  unmatched: TimeRecord[];
}

type EditTarget =
  | { kind: 'plan'; date: string; item: PlanItem }
  | { kind: 'record'; date: string; record: TimeRecord };

interface Draft {
  date: string;
  startTime: string;
  endTime: string;
  activity: string;
  detail: string;
}

const entryKey = (kind: 'plan' | 'record', id: string) => `${kind}:${id}`;
const asDate = (value: string) => parseDateTimeLocal(value);
const timestamp = (record: TimeRecord) =>
  asDate(record.startTime)?.getTime() ?? 0;
const minuteOfDay = (value: string) => {
  const date = asDate(value);
  return date ? date.getHours() * 60 + date.getMinutes() : 0;
};
const planMinute = (value: string) =>
  Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

function currentPlanKey(day: Group, now: Date): string | null {
  if (day.key !== toDateStamp(now)) return null;
  const currentMinute = now.getHours() * 60 + now.getMinutes();
  let selected: PlanItem | null = null;
  let latestStart = -1;
  for (const { item } of day.plans) {
    const start = planMinute(item.startTime);
    const end = planMinute(item.endTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      continue;
    }
    const active = start === end
      ? currentMinute === start
      : currentMinute >= start && currentMinute < end;
    if (active && start > latestStart) {
      selected = item;
      latestStart = start;
    }
  }
  return selected ? entryKey('plan', selected.id) : null;
}

function groups(records: TimeRecord[], plans: DailyPlan[]): Group[] {
  const byDate = new Map<string, TimeRecord[]>();
  records.forEach((record) => {
    const date = asDate(record.startTime);
    const key = date ? toDateStamp(date) : 'invalid';
    byDate.set(key, [...(byDate.get(key) ?? []), record]);
  });
  const planByDate = new Map(plans.map((plan) => [plan.date, plan]));
  const keys = new Set([...byDate.keys(), ...planByDate.keys()]);

  return [...keys].map((key) => {
    const dayRecords = [...(byDate.get(key) ?? [])].sort(
      (a, b) => timestamp(a) - timestamp(b) || a.createdAt.localeCompare(b.createdAt),
    );
    const plan = planByDate.get(key);
    const items = [...(plan?.items ?? [])]
      .map((item, index) => ({ item, index }))
      .sort((a, b) =>
        a.item.startTime.localeCompare(b.item.startTime) || a.index - b.index)
      .map(({ item }) => item);
    const matched = new Set<string>();
    const planRows = items.map((item) => {
      const start = planMinute(item.startTime);
      const matchedRecords = dayRecords.filter((record) => {
        const match = minuteOfDay(record.startTime) >= start;
        if (match) matched.add(record.id);
        return match;
      });
      return { item, records: matchedRecords };
    });
    return {
      key,
      label: key === 'invalid'
        ? '日期无效'
        : plan ? formatDateValue(key) : formatRecordDate(dayRecords[0].startTime),
      records: dayRecords,
      plans: planRows,
      unmatched: dayRecords.filter((record) => !matched.has(record.id)),
    };
  }).sort((a, b) =>
    a.key === 'invalid' ? 1 : b.key === 'invalid' ? -1 : b.key.localeCompare(a.key));
}

function SummaryEditDialog({
  target,
  onClose,
  onSave,
  onDelete,
}: {
  target: EditTarget;
  onClose: () => void;
  onSave: (draft: Draft) => void;
  onDelete: () => void;
}) {
  const id = useId();
  const panelRef = useRef<HTMLElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const closingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [closing, setClosing] = useState(false);
  const [date, setDate] = useState(target.date === 'invalid' ? '' : target.date);
  const source = target.kind === 'plan' ? target.item : target.record;
  const [startTime, setStartTime] = useState(
    target.kind === 'plan' ? source.startTime : formatClockTime(source.startTime),
  );
  const [endTime, setEndTime] = useState(
    target.kind === 'plan' ? source.endTime : formatClockTime(source.endTime),
  );
  const [activity, setActivity] = useState(source.activity);
  const [detail, setDetail] = useState(source.detail);
  const [error, setError] = useState('');
  const title = target.kind === 'plan' ? '编辑计划事项' : '编辑记录事项';
  useDialogFocus(
    panelRef,
    panelRef,
    () => closeAfterAnimation(onClose),
    !confirming,
  );

  useEffect(() => () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
  }, []);

  function closeAfterAnimation(action: () => void) {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const reduceMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    if (reduceMotion) {
      action();
      return;
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      action();
    }, 150);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const duration = calculateClockDurationMinutes(startTime, endTime);
    const message = !parseDateValue(date)
      ? '请选择有效日期'
      : duration === null
        ? '请选择完整的开始时间和结束时间'
        : duration < 0
          ? '结束时间不能早于开始时间'
          : !activity.trim()
            ? target.kind === 'plan'
              ? '请填写计划事项'
              : '请填写做了什么事情'
            : '';
    if (message) {
      setError(message);
      return;
    }
    closeAfterAnimation(() => onSave({
      date,
      startTime,
      endTime,
      activity: activity.trim(),
      detail: detail.trim(),
    }));
  }

  return createPortal(
    <div
      className={`habit-sheet-layer summary-edit-layer${
        closing ? ' is-closing' : ''
      }`}
    >
      <div
        className="habit-sheet-backdrop summary-edit-backdrop"
        aria-hidden="true"
        onClick={() => closeAfterAnimation(onClose)}
      />
      <section
        ref={panelRef}
        className="habit-sheet summary-edit-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-hidden={confirming || undefined}
        tabIndex={-1}
      >
        <div className="habit-sheet__header summary-edit-header">
          <button
            className="habit-sheet__close"
            type="button"
            aria-label="关闭"
            onClick={() => closeAfterAnimation(onClose)}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <form className="habit-sheet__form" onSubmit={submit} noValidate>
          <div className="field">
            <label className="sr-only" htmlFor={`${id}-date`}>日期</label>
            <input
              id={`${id}-date`}
              className="summary-edit-date"
              type="date"
              value={date}
              aria-invalid={Boolean(error)}
              onChange={(event) => {
                setDate(event.target.value);
                setError('');
              }}
            />
          </div>
          <div className="summary-edit-times">
            <div className="field">
              <label className="sr-only" htmlFor={`${id}-start`}>开始时间</label>
              <input
                id={`${id}-start`}
                type="time"
                step={60}
                value={startTime}
                aria-invalid={Boolean(error)}
                onChange={(event) => {
                  setStartTime(event.target.value);
                  setError('');
                }}
              />
            </div>
            <div className="field">
              <label className="sr-only" htmlFor={`${id}-end`}>结束时间</label>
              <input
                id={`${id}-end`}
                type="time"
                step={60}
                value={endTime}
                aria-invalid={Boolean(error)}
                onChange={(event) => {
                  setEndTime(event.target.value);
                  setError('');
                }}
              />
            </div>
          </div>
          <div className="field">
            <label className="sr-only" htmlFor={`${id}-activity`}>
              {target.kind === 'plan' ? '计划事项' : '做了什么事情'}
            </label>
            <input
              id={`${id}-activity`}
              type="text"
              value={activity}
              maxLength={80}
              onChange={(event) => {
                setActivity(event.target.value);
                setError('');
              }}
            />
          </div>
          <div className="field">
            <label className="sr-only" htmlFor={`${id}-detail`}>具体做法</label>
            <textarea
              id={`${id}-detail`}
              className="habit-sheet__detail"
              value={detail}
              rows={4}
              onChange={(event) => setDetail(event.target.value)}
            />
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="habit-sheet__actions">
            <Button tone="primary" type="submit">保存</Button>
            <Button
              ref={deleteRef}
              tone="danger"
              onClick={() => setConfirming(true)}
            >
              删除
            </Button>
            <Button
              tone="ghost"
              onClick={() => closeAfterAnimation(onClose)}
            >
              取消
            </Button>
          </div>
        </form>
      </section>
      {confirming && (
        <ConfirmDialog
          message={target.kind === 'plan'
            ? `确定删除“${target.item.activity}”这项计划吗？`
            : `确定删除“${target.record.activity}”这条记录吗？`}
          cancelLabel="取消"
          confirmLabel="确认删除"
          onCancel={() => {
            setConfirming(false);
            window.setTimeout(() => deleteRef.current?.focus(), 0);
          }}
          onConfirm={() => {
            setConfirming(false);
            closeAfterAnimation(onDelete);
          }}
        />
      )}
    </div>,
    document.body,
  );
}

function EntryKey(
  event: KeyboardEvent<HTMLTableRowElement>,
  action: () => void,
) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  action();
}

function RecordRow({
  record,
  date,
  onOpen,
}: {
  record: TimeRecord;
  date: string;
  onOpen: (target: EditTarget) => void;
}) {
  const open = () => onOpen({ kind: 'record', date, record });
  return (
    <tr
      className="daily-table__record-row is-interactive"
      tabIndex={0}
      data-summary-entry={entryKey('record', record.id)}
      aria-label={`编辑记录事项：${record.activity}`}
      onClick={open}
      onKeyDown={(event) => EntryKey(event, open)}
    >
      <td className="daily-table__time">
        <span className="daily-table__time-range">
          {formatRecordTimeRange(record.startTime, record.endTime)}
        </span>
        <span className="daily-table__duration daily-table__duration--record">
          {formatDuration(record.durationMinutes)}
        </span>
      </td>
      <td className="daily-table__content">
        <p className="daily-table__activity">{record.activity}</p>
        <p className={`daily-table__detail${record.detail.trim() ? '' : ' is-empty'}`}>
          {record.detail.trim() || '（未填写）'}
        </p>
      </td>
    </tr>
  );
}

export default function DailySummaryPage() {
  const { records, setRecords, plans, setPlans } = useTimebook();
  const location = useLocation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [scrollRequest, setScrollRequest] = useState<{
    key: string;
    token: number;
  } | null>(null);
  const scrollTokenRef = useRef(0);
  const days = useMemo(() => groups(records, plans), [plans, records]);

  useEffect(() => {
    if (expanded && !days.some((day) => day.key === expanded)) setExpanded(null);
  }, [days, expanded]);

  useEffect(() => {
    if (!selectedPlan) return;
    const exists = days.some((day) =>
      day.plans.some(({ item }) => entryKey('plan', item.id) === selectedPlan));
    if (!exists) setSelectedPlan(null);
  }, [days, selectedPlan]);

  useEffect(() => {
    if (location.pathname === '/summary') return;
    setSelectedPlan(null);
    setScrollRequest(null);
  }, [location.pathname]);

  useEffect(() => {
    if (!expanded || !scrollRequest) return;
    const frame = window.requestAnimationFrame(() => {
      const scrollBox = document.querySelector<HTMLElement>('.summary-scroll-box');
      const row = [...document.querySelectorAll<HTMLElement>('[data-summary-entry]')]
        .find((item) => item.dataset.summaryEntry === scrollRequest.key);
      if (scrollBox && row) {
        const boxRect = scrollBox.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        const rowTop = rowRect.top - boxRect.top - scrollBox.clientTop
          + scrollBox.scrollTop;
        const centeredTop = rowTop + rowRect.height / 2
          - scrollBox.clientHeight / 2;
        const maxScroll = Math.max(
          0,
          scrollBox.scrollHeight - scrollBox.clientHeight,
        );
        const reduceMotion = window.matchMedia(
          '(prefers-reduced-motion: reduce)',
        ).matches;
        scrollBox.scrollTo({
          top: Math.min(maxScroll, Math.max(0, centeredTop)),
          behavior: reduceMotion ? 'auto' : 'smooth',
        });
      }
      setScrollRequest((current) =>
        current?.token === scrollRequest.token ? null : current);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [expanded, scrollRequest]);

  function toggleDay(day: Group) {
    if (expanded === day.key) {
      setExpanded(null);
      setSelectedPlan(null);
      setScrollRequest(null);
      return;
    }
    const selected = currentPlanKey(day, new Date());
    setExpanded(day.key);
    setSelectedPlan(selected);
    setScrollRequest(selected
      ? { key: selected, token: ++scrollTokenRef.current }
      : null);
  }

  function focusAfterChange(key: string | null, date: string) {
    window.setTimeout(() => {
      if (key) {
        const row = [...document.querySelectorAll<HTMLElement>('[data-summary-entry]')]
          .find((item) => item.dataset.summaryEntry === key);
        if (row) {
          row.focus();
          return;
        }
      }
      const toggle = [...document.querySelectorAll<HTMLButtonElement>('[data-date-toggle]')]
        .find((item) => item.dataset.dateToggle === date);
      (toggle ?? document.getElementById('summary-title'))?.focus();
    }, 0);
  }

  function finish(key: string | null, date: string) {
    setEditing(null);
    focusAfterChange(key, date);
  }

  function savePlan(
    target: Extract<EditTarget, { kind: 'plan' }>,
    draft: Draft,
  ) {
    const updated: PlanItem = {
      ...target.item,
      startTime: draft.startTime,
      endTime: draft.endTime,
      activity: draft.activity,
      detail: draft.detail,
    };
    const now = new Date().toISOString();
    setPlans((current) => {
      if (target.date === draft.date) {
        return current.map((plan) => plan.date === target.date
          ? {
              ...plan,
              items: plan.items.map((item) =>
                item.id === target.item.id ? updated : item),
              updatedAt: now,
            }
          : plan);
      }
      const next = current.flatMap((plan) =>
        plan.date === target.date
          ? plan.items.filter((item) => item.id !== target.item.id).length
            ? [{
                ...plan,
                items: plan.items.filter((item) => item.id !== target.item.id),
                updatedAt: now,
              }]
            : []
          : [plan]);
      const targetIndex = next.findIndex((plan) => plan.date === draft.date);
      if (targetIndex >= 0) {
        next[targetIndex] = {
          ...next[targetIndex],
          items: [...next[targetIndex].items, updated],
          updatedAt: now,
        };
      } else {
        next.push({ date: draft.date, items: [updated], updatedAt: now });
      }
      return next;
    });
    setExpanded(draft.date);
    finish(entryKey('plan', target.item.id), draft.date);
  }

  function saveRecord(
    target: Extract<EditTarget, { kind: 'record' }>,
    draft: Draft,
  ) {
    const durationMinutes =
      calculateClockDurationMinutes(draft.startTime, draft.endTime) ?? 0;
    setRecords((current) => current.map((record) =>
      record.id === target.record.id
        ? {
            ...record,
            startTime: `${draft.date}T${draft.startTime}`,
            endTime: `${draft.date}T${draft.endTime}`,
            activity: draft.activity,
            detail: draft.detail,
            durationMinutes,
          }
        : record));
    setExpanded(draft.date);
    finish(entryKey('record', target.record.id), draft.date);
  }

  function deleteTarget(target: EditTarget) {
    const now = new Date().toISOString();
    if (target.kind === 'plan') {
      setPlans((current) => current.flatMap((plan) => {
        if (plan.date !== target.date) return [plan];
        const items = plan.items.filter((item) => item.id !== target.item.id);
        return items.length ? [{ ...plan, items, updatedAt: now }] : [];
      }));
    } else {
      setRecords((current) =>
        current.filter((record) => record.id !== target.record.id));
    }
    finish(null, target.date);
  }

  return (
    <section className="page-content summary-page" aria-labelledby="summary-title">
      <h1 id="summary-title" className="sr-only" tabIndex={-1}>每日总结</h1>
      <div className="scroll-box summary-scroll-box">
        {!days.length ? (
          <div className="empty-state empty-state--roomy">
            <p>还没有计划或记录</p>
            <span>保存每日计划或完成一次计时后，每日总结会出现在这里。</span>
          </div>
        ) : (
          <div className="daily-list">
            {days.map((day) => {
              const open = expanded === day.key;
              const panelId = `daily-panel-${day.key}`;
              const meta = [
                day.plans.length ? `${day.plans.length}项计划` : '',
                day.records.length ? `${day.records.length}条记录` : '',
              ].filter(Boolean).join(' · ');
              return (
                <section className={`daily-group${open ? ' is-expanded' : ''}`} key={day.key}>
                  <button
                    className="daily-toggle"
                    type="button"
                    aria-expanded={open}
                    aria-controls={panelId}
                    data-date-toggle={day.key}
                    onClick={() => toggleDay(day)}
                  >
                    <span className="daily-toggle__date">{day.label}</span>
                    <span className="daily-toggle__meta">{meta}</span>
                    <span className="daily-toggle__chevron" aria-hidden="true" />
                  </button>
                  {open && (
                    <div className="daily-panel" id={panelId}>
                      <h2 className="daily-panel__date">{day.label}</h2>
                      <div className="daily-table-wrap">
                        <table className="daily-table">
                          {day.plans.map(({ item, records: matches }) => {
                            const key = entryKey('plan', item.id);
                            const current = selectedPlan === key;
                            const edit = () => setEditing({
                              kind: 'plan',
                              date: day.key,
                              item,
                            });
                            return (
                              <tbody className="daily-table__plan-group" key={`${day.key}-${item.id}`}>
                                <tr
                                  className={`daily-table__plan-row is-interactive${
                                    current ? ' is-current-plan' : ''
                                  }`}
                                  tabIndex={0}
                                  data-summary-entry={key}
                                  aria-current={current ? 'time' : undefined}
                                  aria-label={`编辑计划事项：${item.activity}`}
                                  onClick={edit}
                                  onKeyDown={(event) => EntryKey(event, edit)}
                                >
                                  <td className="daily-table__time">
                                    <span className="daily-table__time-range">
                                      {item.startTime}-{item.endTime}
                                    </span>
                                    <span className="daily-table__duration daily-table__duration--plan">
                                      {formatDuration(calculateClockDurationMinutes(
                                        item.startTime, item.endTime,
                                      ) ?? 0)}
                                    </span>
                                  </td>
                                  <td className="daily-table__content">
                                    <p className="daily-table__activity">{item.activity}</p>
                                    <p className="daily-table__detail">
                                      {item.detail.trim() || '（未填写）'}
                                    </p>
                                  </td>
                                </tr>
                                {matches.map((record) => (
                                  <RecordRow
                                    record={record}
                                    date={day.key}
                                    onOpen={setEditing}
                                    key={`${item.id}-${record.id}`}
                                  />
                                ))}
                              </tbody>
                            );
                          })}
                          {day.unmatched.length > 0 && (
                            <tbody className="daily-table__unmatched-group">
                              {day.unmatched.map((record) => (
                                <RecordRow
                                  record={record}
                                  date={day.key}
                                  onOpen={setEditing}
                                  key={`unmatched-${record.id}`}
                                />
                              ))}
                            </tbody>
                          )}
                        </table>
                      </div>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
      {editing && (
        <SummaryEditDialog
          key={`${editing.kind}-${editing.kind === 'plan' ? editing.item.id : editing.record.id}`}
          target={editing}
          onClose={() => finish(
            entryKey(
              editing.kind,
              editing.kind === 'plan' ? editing.item.id : editing.record.id,
            ),
            editing.date,
          )}
          onSave={(draft) => editing.kind === 'plan'
            ? savePlan(editing, draft)
            : saveRecord(editing, draft)}
          onDelete={() => deleteTarget(editing)}
        />
      )}
    </section>
  );
}
