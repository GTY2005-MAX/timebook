import { useEffect, useMemo, useState } from 'react';
import { useTimebook } from '../context';
import {
  formatRecordDate,
  formatRecordTimeRange,
  parseDateTimeLocal,
  toDateStamp,
} from '../lib/time';
import type { TimeRecord } from '../types';

interface DailyGroup {
  dateKey: string;
  dateLabel: string;
  records: TimeRecord[];
}

function recordTimestamp(record: TimeRecord): number {
  return parseDateTimeLocal(record.startTime)?.getTime() ?? 0;
}

function buildDailyGroups(records: TimeRecord[]): DailyGroup[] {
  const groups = new Map<string, TimeRecord[]>();

  for (const record of records) {
    const date = parseDateTimeLocal(record.startTime);
    const dateKey = date ? toDateStamp(date) : 'invalid';
    const group = groups.get(dateKey);
    if (group) {
      group.push(record);
    } else {
      groups.set(dateKey, [record]);
    }
  }

  return [...groups.entries()]
    .map(([dateKey, groupRecords]) => ({
      dateKey,
      dateLabel:
        dateKey === 'invalid'
          ? '日期无效'
          : formatRecordDate(groupRecords[0].startTime),
      records: [...groupRecords].sort((first, second) => {
        const timeDifference =
          recordTimestamp(first) - recordTimestamp(second);
        if (timeDifference !== 0) return timeDifference;
        return first.createdAt.localeCompare(second.createdAt);
      }),
    }))
    .sort((first, second) => {
      if (first.dateKey === 'invalid') return 1;
      if (second.dateKey === 'invalid') return -1;
      return second.dateKey.localeCompare(first.dateKey);
    });
}

export default function DailySummaryPage() {
  const { records } = useTimebook();
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const dailyGroups = useMemo(
    () => buildDailyGroups(records),
    [records],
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
            <p>还没有记录</p>
            <span>完成一次计时后，每日总结会出现在这里。</span>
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
                      {group.records.length} 条记录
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
                          <tbody>
                            {group.records.map((record) => (
                              <tr key={record.id}>
                                <td className="daily-table__time">
                                  {formatRecordTimeRange(
                                    record.startTime,
                                    record.endTime,
                                  )}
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
                                    {record.detail.trim() || '（未填写）'}
                                  </p>
                                </td>
                              </tr>
                            ))}
                          </tbody>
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
