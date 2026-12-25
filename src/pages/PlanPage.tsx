import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation } from 'react-router-dom';
import ConfirmDialog from '../components/ConfirmDialog';
import HabitTemplatePicker from '../components/HabitTemplatePicker';
import type { HabitTemplateLabels } from '../components/HabitTemplatePicker';
import Toast from '../components/Toast';
import { useTimebook } from '../context';
import { createId } from '../lib/storage';
import {
  calculateClockDurationMinutes,
  formatDateValue,
  parseDateValue,
  toDateStamp,
} from '../lib/time';
import type { DailyPlan, Habit, PlanItem } from '../types';

const PLAN_TEMPLATE_LABELS: HabitTemplateLabels = {
  addAction: '添加常用事项',
  addTitle: '添加常用事项',
  addSheetTitle: '添加常用事项',
  editSheetTitle: '编辑常用事项',
  deleteSheetTitle: '删除常用事项？',
  deleteCopy: (name) => `确定删除“${name}”吗？已有计划不会受影响。`,
};

interface PlanRow extends PlanItem {
  autoFilled?: boolean;
}

function emptyRow(id = createId()): PlanRow {
  return {
    id,
    startTime: '',
    endTime: '',
    activity: '',
    detail: '',
  };
}

function followingRow(endTime: string, id?: string): PlanRow {
  if (!endTime) return emptyRow(id);
  return {
    ...emptyRow(id),
    startTime: endTime,
    endTime,
    autoFilled: true,
  };
}

function rowsFromPlan(plan?: DailyPlan): PlanRow[] {
  const items = plan?.items.map((item) => ({ ...item })) ?? [];
  return items.length > 0 ? items : [emptyRow()];
}

function syncInheritedRows(rows: PlanRow[]): PlanRow[] {
  return rows.map((row, index) => {
    if (!row.autoFilled) return row;
    const previousRow = rows[index - 1];
    if (!previousRow) {
      return {
        ...row,
        startTime: '',
        endTime: '',
        autoFilled: false,
      };
    }
    return {
      ...row,
      startTime: previousRow.endTime,
      endTime: previousRow.endTime,
    };
  });
}

function rowIsEmpty(row: PlanItem | PlanRow): boolean {
  return (
    ('autoFilled' in row && row.autoFilled === true) ||
    (
      !row.startTime &&
      !row.endTime &&
      !row.activity.trim() &&
      !row.detail.trim()
    )
  );
}

function planSignature(items: PlanItem[]): string {
  return JSON.stringify(
    items
      .filter((item) => !rowIsEmpty(item))
      .map((item) => [
        item.startTime,
        item.endTime,
        item.activity.trim(),
        item.detail.trim(),
      ]),
  );
}

export default function PlanPage() {
  const location = useLocation();
  const {
    plans,
    setPlans,
    planHabits,
    setPlanHabits,
    setPlanIsDirty,
    discardPlanRequest,
  } = useTimebook();
  const [initialState] = useState(() => {
    const date = toDateStamp(new Date());
    const rows = rowsFromPlan(plans.find((plan) => plan.date === date));
    return { date, rows };
  });
  const [selectedDate, setSelectedDate] = useState(initialState.date);
  const [rows, setRows] = useState<PlanRow[]>(initialState.rows);
  const [activeRowId, setActiveRowId] = useState(
    initialState.rows[initialState.rows.length - 1]?.id ?? '',
  );
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [pendingDate, setPendingDate] = useState<string | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [enteringRowId, setEnteringRowId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const noticeTimerRef = useRef<number | null>(null);
  const clearButtonRef = useRef<HTMLButtonElement>(null);
  const lastDiscardRequest = useRef(discardPlanRequest);
  const isPlanRoute = location.pathname === '/plans';

  const savedPlan = useMemo(
    () => plans.find((plan) => plan.date === selectedDate),
    [plans, selectedDate],
  );
  const draftSignature = useMemo(() => planSignature(rows), [rows]);
  const savedSignature = useMemo(
    () => planSignature(savedPlan?.items ?? []),
    [savedPlan],
  );
  const hasUnsavedChanges = draftSignature !== savedSignature;

  useEffect(() => {
    setPlanIsDirty(isPlanRoute && hasUnsavedChanges);
  }, [hasUnsavedChanges, isPlanRoute, setPlanIsDirty]);

  useEffect(() => {
    return () => setPlanIsDirty(false);
  }, [setPlanIsDirty]);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isPlanRoute || !hasUnsavedChanges) return;

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedChanges, isPlanRoute]);

  useEffect(() => {
    if (discardPlanRequest === lastDiscardRequest.current) return;
    lastDiscardRequest.current = discardPlanRequest;
    const nextRows = rowsFromPlan(
      plans.find((plan) => plan.date === selectedDate),
    );
    setRows(nextRows);
    setActiveRowId(nextRows[nextRows.length - 1]?.id ?? '');
    setRowErrors({});
    setEnteringRowId(null);
  }, [discardPlanRequest, plans, selectedDate]);

  function showNotice(message: string) {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNotice(message);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice('');
      noticeTimerRef.current = null;
    }, 2_400);
  }

  function switchDate(date: string) {
    const nextRows = rowsFromPlan(
      plans.find((plan) => plan.date === date),
    );
    setSelectedDate(date);
    setRows(nextRows);
    setActiveRowId(nextRows[nextRows.length - 1]?.id ?? '');
    setRowErrors({});
    setPendingDate(null);
    setEnteringRowId(null);
    setPlanIsDirty(false);
  }

  function requestDateChange(date: string) {
    if (!parseDateValue(date) || date === selectedDate) return;
    if (hasUnsavedChanges) {
      setPendingDate(date);
    } else {
      switchDate(date);
    }
  }

  function updateRow(rowId: string, patch: Partial<PlanItem>) {
    setRows((current) => {
      const targetIndex = current.findIndex((row) => row.id === rowId);
      if (targetIndex < 0) return current;
      const updatesNextEnd = Object.prototype.hasOwnProperty.call(
        patch,
        'endTime',
      );
      return current.map((row, index) => {
        if (index === targetIndex) {
          return { ...row, ...patch, autoFilled: false };
        }
        if (index === targetIndex + 1 && row.autoFilled && updatesNextEnd) {
          const nextEndTime = patch.endTime ?? '';
          return {
            ...row,
            startTime: nextEndTime,
            endTime: nextEndTime,
          };
        }
        return row;
      });
    });
    setRowErrors((current) => {
      if (!current[rowId]) return current;
      const next = { ...current };
      delete next[rowId];
      return next;
    });
  }

  function removeRow(rowId: string) {
    const index = rows.findIndex((row) => row.id === rowId);
    const remaining = rows.filter((row) => row.id !== rowId);
    const nextRows =
      remaining.length > 0
        ? syncInheritedRows(remaining)
        : [emptyRow()];
    setRows(nextRows);
    if (activeRowId === rowId) {
      const fallback =
        nextRows[Math.min(Math.max(index, 0), nextRows.length - 1)];
      setActiveRowId(fallback.id);
    }
    setRowErrors((current) => {
      const next = { ...current };
      delete next[rowId];
      return next;
    });
    setEnteringRowId((current) => (current === rowId ? null : current));
  }

  function addRowAfter(rowId: string) {
    const nextRowId = createId();
    setRows((current) => {
      const targetIndex = current.findIndex((row) => row.id === rowId);
      if (targetIndex < 0) return current;
      const nextRow = followingRow(
        current[targetIndex].endTime,
        nextRowId,
      );
      return [
        ...current.slice(0, targetIndex + 1),
        nextRow,
        ...current.slice(targetIndex + 1),
      ];
    });
    setActiveRowId(nextRowId);
    setEnteringRowId(nextRowId);
    setRowErrors({});
  }

  function applyTemplate(habit: Habit) {
    const target =
      rows.find((row) => row.id === activeRowId) ??
      rows[rows.length - 1];
    if (!target) return;
    updateRow(target.id, {
      activity: habit.name,
      detail: habit.detail ?? '',
    });
  }

  function clearPlanRows() {
    const nextRows = [emptyRow()];
    setRows(nextRows);
    setActiveRowId(nextRows[0].id);
    setRowErrors({});
    setEnteringRowId(null);
  }

  function closeClearConfirm() {
    setClearConfirmOpen(false);
    window.setTimeout(() => clearButtonRef.current?.focus(), 0);
  }

  function confirmClearPlanRows() {
    clearPlanRows();
    closeClearConfirm();
  }

  function savePlan() {
    const errors: Record<string, string> = {};
    const items: PlanItem[] = [];

    for (const row of rows) {
      if (rowIsEmpty(row)) continue;

      const duration = calculateClockDurationMinutes(
        row.startTime,
        row.endTime,
      );
      if (duration === null) {
        errors[row.id] = '请选择完整的开始时间和结束时间';
        continue;
      }
      if (duration < 0) {
        errors[row.id] = '结束时间不能早于开始时间';
        continue;
      }
      const activity = row.activity.trim();
      if (!activity) {
        errors[row.id] = '请填写做了什么事情';
        continue;
      }

      items.push({
        id: row.id,
        startTime: row.startTime,
        endTime: row.endTime,
        activity,
        detail: row.detail.trim(),
      });
    }

    if (Object.keys(errors).length > 0) {
      setRowErrors(errors);
      return;
    }

    setPlans((current) => {
      const withoutDate = current.filter(
        (plan) => plan.date !== selectedDate,
      );
      if (items.length === 0) return withoutDate;
      return [
        ...withoutDate,
        {
          date: selectedDate,
          items,
          updatedAt: new Date().toISOString(),
        },
      ];
    });

    const nextRows = items.length > 0 ? items : [emptyRow()];
    setRows(nextRows);
    setActiveRowId(nextRows[nextRows.length - 1]?.id ?? '');
    setRowErrors({});
    setEnteringRowId(null);
    setPlanIsDirty(false);
    showNotice(items.length > 0 ? '计划已保存' : '计划已清空');
  }

  const activeRow =
    rows.find((row) => row.id === activeRowId) ??
    rows[rows.length - 1];

  return (
    <section className="page-content plan-page" aria-labelledby="plan-title">
      <h1 id="plan-title" className="sr-only">
        每日计划
      </h1>

      <div className="plan-date-bar card">
        <label className="current-date-control">
          <span className="current-date-control__prefix">当前日期：</span>
          <span className="current-date-control__value">
            {formatDateValue(selectedDate)}
          </span>
          <input
            className="current-date-control__input"
            type="date"
            value={selectedDate}
            aria-label="选择计划日期"
            onChange={(event) => requestDateChange(event.target.value)}
          />
        </label>
      </div>

      <div className="plan-template-bar card">
        <h2 className="sr-only">常用事项</h2>
        <HabitTemplatePicker
          items={planHabits}
          setItems={setPlanHabits}
          selectedValue={activeRow?.activity ?? ''}
          onApply={applyTemplate}
          labels={PLAN_TEMPLATE_LABELS}
        />
      </div>

      <div className="scroll-box plan-editor-scroll">
        <div className="plan-rows">
          {rows.map((row, index) => {
            const error = rowErrors[row.id];
            const isActive = activeRow?.id === row.id;
            return (
              <article
                className={`plan-row card${isActive ? ' is-active' : ''}${
                  enteringRowId === row.id ? ' is-entering' : ''
                }`}
                key={row.id}
                onFocus={() => setActiveRowId(row.id)}
                onAnimationEnd={(event) => {
                  if (
                    event.target === event.currentTarget &&
                    enteringRowId === row.id
                  ) {
                    const input = document.getElementById(
                      `${row.id}-activity`,
                    );
                    if (input instanceof HTMLInputElement) {
                      input
                        .closest('.plan-row')
                        ?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
                      input.focus({ preventScroll: true });
                    }
                    setEnteringRowId(null);
                  }
                }}
              >
                <div className="plan-row__fields">
                  <label className="sr-only" htmlFor={`${row.id}-start`}>
                    第 {index + 1} 行开始时间
                  </label>
                  <input
                    className="plan-row__time"
                    id={`${row.id}-start`}
                    type="time"
                    step={60}
                    value={row.startTime}
                    aria-invalid={Boolean(error)}
                    onChange={(event) =>
                      updateRow(row.id, {
                        startTime: event.target.value,
                      })
                    }
                  />
                  <label className="sr-only" htmlFor={`${row.id}-end`}>
                    第 {index + 1} 行结束时间
                  </label>
                  <input
                    className="plan-row__time"
                    id={`${row.id}-end`}
                    type="time"
                    step={60}
                    value={row.endTime}
                    aria-invalid={Boolean(error)}
                    onChange={(event) =>
                      updateRow(row.id, {
                        endTime: event.target.value,
                      })
                    }
                  />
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
                    onChange={(event) =>
                      updateRow(row.id, {
                        activity: event.target.value,
                      })
                    }
                  />
                </div>
                <div className="plan-row__detail-row">
                  <button
                    className="button button--secondary button--small plan-row__add"
                    type="button"
                    aria-label={`在第 ${index + 1} 行后添加计划`}
                    title="在下方添加计划"
                    onClick={() => addRowAfter(row.id)}
                  >
                    <span aria-hidden="true">＋</span>
                  </button>
                  <label className="sr-only" htmlFor={`${row.id}-detail`}>
                    第 {index + 1} 行具体怎么做
                  </label>
                  <textarea
                    id={`${row.id}-detail`}
                    className="plan-row__detail"
                    value={row.detail}
                    rows={1}
                    placeholder="具体怎么做"
                    onChange={(event) =>
                      updateRow(row.id, {
                        detail: event.target.value,
                      })
                    }
                  />
                  <button
                    className="button button--danger button--small plan-row__delete"
                    type="button"
                    aria-label={`删除第 ${index + 1} 行计划`}
                    onClick={() => removeRow(row.id)}
                  >
                    删除
                  </button>
                </div>
                {error && (
                  <p className="form-error plan-row__error" role="alert">
                    {error}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </div>

      <div className="plan-save-bar">
        <button
          ref={clearButtonRef}
          className="button plan-clear-button"
          type="button"
          onClick={() => setClearConfirmOpen(true)}
        >
          清空
        </button>
        <button
          className="button button--primary plan-save-button"
          type="button"
          onClick={savePlan}
        >
          保存
        </button>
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

      {clearConfirmOpen && (
        <ConfirmDialog
          message="确定清空当前编辑的全部计划事项吗？"
          cancelLabel="取消"
          confirmLabel="确认清空"
          onCancel={closeClearConfirm}
          onConfirm={confirmClearPlanRows}
        />
      )}

      {notice && <Toast>{notice}</Toast>}
    </section>
  );
}
