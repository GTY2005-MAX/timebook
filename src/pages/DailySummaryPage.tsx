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

interface PlanEntry {
  item: PlanItem;
  records: TimeRecord[];
}

interface SummaryGroup {
  dateKey: string;
  dateLabel: string;
  records: TimeRecord[];
  plans: PlanEntry[];
  unmatchedRecords: TimeRecord[];
}

function recordTimestamp(record: TimeRecord): number {
  return parseDateTimeLocal(record.startTime)?.getTime() ?? 0;
}

function recordDateKey(record: TimeRecord): string {
  const date = parseDateTimeLocal(record.startTime);
  return date ? toDateStamp(date) : 'invalid';
}

function recordMinutes(record: TimeRecord): number {
  const date = parseDateTimeLocal(record.startTime);
  return date ? date.getHours() * 60 + date.getMinutes() : 0;
}

function planMinutes(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

function buildSummaryGroups(
  records: TimeRecord[],
  plans: DailyPlan[],
): SummaryGroup[] {
  const recordsByDate = new Map<string, TimeRecord[]>();
  for (const record of records) {
    const dateKey = recordDateKey(record);
    const group = recordsByDate.get(dateKey);
    if (group) group.push(record);
    else recordsByDate.set(dateKey, [record]);
  }

  const plansByDate = new Map(
    plans.map((plan) => [plan.date, plan] as const),
  );
  const dateKeys = new Set([...recordsByDate.keys(), ...plansByDate.keys()]);

  return [...dateKeys]
    .map((dateKey) => {
      const groupRecords = [...(recordsByDate.get(dateKey) ?? [])].sort(
        (first, second) => {
          const timeDifference =
            recordTimestamp(first) - recordTimestamp(second);
          if (timeDifference !== 0) return timeDifference;
          return first.createdAt.localeCompare(second.createdAt);
        },
      );
      const plan = plansByDate.get(dateKey);
      const planItems = [...(plan?.items ?? [])]
        .map((item, index) => ({ item, index }))
        .sort(
          (first, second) =>
            first.item.startTime.localeCompare(second.item.startTime) ||
            first.index - second.index,
        )
        .map(({ item }) => item);
      const matchedRecords = new Set<string>();
      const planEntries = planItems.map((item) => {
        const start = planMinutes(item.startTime);
        const matching = groupRecords.filter((record) => {
          const matches = recordMinutes(record) >= start;
          if (matches) matchedRecords.add(record.id);
          return matches;
        });
        return { item, records: matching };
      });

      return {
        dateKey,
        dateLabel:
          dateKey === 'invalid'
            ? '日期无效'
            : plan
              ? formatDateValue(dateKey)
              : formatRecordDate(groupRecords[0].startTime),
        records: groupRecords,
        plans: planEntries,
        unmatchedRecords: groupRecords.filter(
          (record) => !matchedRecords.has(record.id),
        ),
      };
    })
    .sort((first, second) => {
      if (first.dateKey === 'invalid') return 1;
      if (second.dateKey === 'invalid') return -1;
      return second.dateKey.localeCompare(first.dateKey);
    });
}

function recordDetail(record: TimeRecord): string {
  return record.detail.trim() || '（未填写）';
}

function summaryMeta(group: SummaryGroup): string {
  const parts: string[] = [];
  if (group.plans.length > 0) parts.push(`${group.plans.length}项计划`);
  if (group.records.length > 0) parts.push(`${group.records.length}条记录`);
  return parts.join(' · ');
}

function planDetail(item: PlanItem): string {
  return item.detail.trim() || '（未填写）';
}

function planDuration(item: PlanItem): number {
  return (
    calculateClockDurationMinutes(item.startTime, item.endTime) ?? 0
  );
}

export default function DailySummaryPage() {
  const { records, plans } = useTimebook();
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const dailyGroups = useMemo(
    () => buildSummaryGroups(records, plans),
    [plans, records],
  );

  useEffect(() => {
    if (
      expandedDate &&
      !dailyGroups.some((group) => group.dateKey === expandedDate)
    ) {
      setExpandedDate(null);
    }
  }, [dailyGroups, expandedDate]);

  return (
    <section
      className="page-content summary-page"
      aria-labelledby="summary-title"
    >
      <h1 id="summary-title" className="sr-only">
        每日总结
      </h1>

      <div className="scroll-box summary-scroll-box">
        {dailyGroups.length === 0 ? (
          <div className="empty-state empty-state--roomy">
            <p>还没有计划或记录</p>
            <span>保存每日计划或完成一次计时后，每日总结会出现在这里。</span>
          </div>
        ) : (
          <div className="daily-list">
            {dailyGroups.map((group) => {
              const isExpanded = expandedDate === group.dateKey;
              const panelId = `daily-panel-${group.dateKey}`;

              return (
                <section
                  className={`daily-group${isExpanded ? ' is-expanded' : ''}`}
                  key={group.dateKey}
                >
                  <button
                    className="daily-toggle"
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={panelId}
                    onClick={() =>
                      setExpandedDate(isExpanded ? null : group.dateKey)
                    }
                  >
                    <span className="daily-toggle__date">
                      {group.dateLabel}
                    </span>
                    <span className="daily-toggle__meta">
                      {summaryMeta(group)}
                    </span>
                    <span
                      className="daily-toggle__chevron"
                      aria-hidden="true"
                    />
                  </button>

                  {isExpanded && (
                    <div className="daily-panel" id={panelId}>
                      <h2 className="daily-panel__date">
                        {group.dateLabel}
                      </h2>
                      <div className="daily-table-wrap">
                        <table className="daily-table">
                          <thead>
                            <tr>
                              <th scope="col">时间</th>
                              <th scope="col">事项与具体做法</th>
                            </tr>
                          </thead>
                          {group.plans.map((entry) => (
                            <tbody
                              className="daily-table__plan-group"
                              key={`${group.dateKey}-${entry.item.id}`}
                            >
                              <tr className="daily-table__plan-row">
                                <td className="daily-table__time">
                                  <span className="daily-table__time-range">
                                    {entry.item.startTime}-
                                    {entry.item.endTime}
                                  </span>
                                  <span className="daily-table__duration daily-table__duration--plan">
                                    计划 {formatDuration(planDuration(entry.item))}
                                  </span>
                                </td>
                                <td className="daily-table__content">
                                  <p className="daily-table__activity">
                                    {entry.item.activity}
                                  </p>
                                  <p className="daily-table__detail">
                                    {planDetail(entry.item)}
                                  </p>
                                </td>
                              </tr>
                              {entry.records.map((record) => (
                                <tr
                                  className="daily-table__record-row"
                                  key={`${entry.item.id}-${record.id}`}
                                >
                                  <td className="daily-table__time">
                                    <span className="daily-table__time-range">
                                      {formatRecordTimeRange(
                                        record.startTime,
                                        record.endTime,
                                      )}
                                    </span>
                                    <span className="daily-table__duration daily-table__duration--record">
                                      实际 {formatDuration(record.durationMinutes)}
                                    </span>
                                  </td>
                                  <td className="daily-table__content">
                                    <p className="daily-table__activity">
                                      {record.activity}
                                    </p>
                                    <p
                                      className={`daily-table__detail${
                                        record.detail.trim()
                                          ? ''
                                          : ' is-empty'
                                      }`}
                                    >
                                      {recordDetail(record)}
                                    </p>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          ))}
                          {group.unmatchedRecords.length > 0 && (
                            <tbody className="daily-table__unmatched-group">
                              <tr className="daily-table__group-label">
                                <td colSpan={2}>未匹配记录</td>
                              </tr>
                              {group.unmatchedRecords.map((record) => (
                                <tr
                                  className="daily-table__record-row"
                                  key={`unmatched-${record.id}`}
                                >
                                  <td className="daily-table__time">
                                    <span className="daily-table__time-range">
                                      {formatRecordTimeRange(
                                        record.startTime,
                                        record.endTime,
                                      )}
                                    </span>
                                    <span className="daily-table__duration daily-table__duration--record">
                                      实际 {formatDuration(record.durationMinutes)}
                                    </span>
                                  </td>
                                  <td className="daily-table__content">
                                    <p className="daily-table__activity">
                                      {record.activity}
                                    </p>
                                    <p
                                      className={`daily-table__detail${
                                        record.detail.trim()
                                          ? ''
                                          : ' is-empty'
                                      }`}
                                    >
                                      {recordDetail(record)}
                                    </p>
                                  </td>
                                </tr>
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
