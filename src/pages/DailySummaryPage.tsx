import { useEffect, useMemo, useState } from 'react';
import { useTimebook } from '../context';
import {
  calculateClockDurationMinutes,
  formatDateValue,
  formatDuration,
  formatRecordDate,
  formatRecordTimeRange,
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

const asDate = (value: string) => parseDateTimeLocal(value);
const timestamp = (record: TimeRecord) =>
  asDate(record.startTime)?.getTime() ?? 0;
const minuteOfDay = (value: string) => {
  const date = asDate(value);
  return date ? date.getHours() * 60 + date.getMinutes() : 0;
};
const planMinute = (value: string) =>
  Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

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

function RecordRow({ record }: { record: TimeRecord }) {
  return (
    <tr className="daily-table__record-row">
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
  const { records, plans } = useTimebook();
  const [expanded, setExpanded] = useState<string | null>(null);
  const days = useMemo(() => groups(records, plans), [plans, records]);
  useEffect(() => {
    if (expanded && !days.some((day) => day.key === expanded)) setExpanded(null);
  }, [days, expanded]);

  return (
    <section className="page-content summary-page" aria-labelledby="summary-title">
      <h1 id="summary-title" className="sr-only">每日总结</h1>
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
                    onClick={() => setExpanded(open ? null : day.key)}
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
                          {day.plans.map(({ item, records: matches }) => (
                            <tbody className="daily-table__plan-group" key={`${day.key}-${item.id}`}>
                              <tr className="daily-table__plan-row">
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
                                <RecordRow record={record} key={`${item.id}-${record.id}`} />
                              ))}
                            </tbody>
                          ))}
                          {day.unmatched.length > 0 && (
                            <tbody className="daily-table__unmatched-group">
                              {day.unmatched.map((record) => (
                                <RecordRow record={record} key={`unmatched-${record.id}`} />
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
    </section>
  );
}
