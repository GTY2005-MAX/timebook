import type { DailyPlan, TimeRecord } from '../types';
import { parseDateTimeLocal, toDateStamp } from './time';

export interface SummaryDay {
  date: string;
  plan: DailyPlan | null;
  records: TimeRecord[];
}

const recordTime = (record: TimeRecord) =>
  parseDateTimeLocal(record.startTime)?.getTime() ?? 0;

export function buildSummaryDays(
  records: TimeRecord[],
  plans: DailyPlan[],
): SummaryDay[] {
  const recordsByDate = new Map<string, TimeRecord[]>();
  records.forEach((record) => {
    const parsed = parseDateTimeLocal(record.startTime);
    const date = parsed ? toDateStamp(parsed) : 'invalid';
    recordsByDate.set(date, [...(recordsByDate.get(date) ?? []), record]);
  });
  const plansByDate = new Map(plans.map((plan) => [plan.date, plan]));
  const dates = new Set([...recordsByDate.keys(), ...plansByDate.keys()]);

  return [...dates]
    .map((date) => {
      const plan = plansByDate.get(date) ?? null;
      return {
        date,
        plan: plan
          ? {
              ...plan,
              items: [...plan.items].sort((first, second) =>
                first.startTime.localeCompare(second.startTime)),
            }
          : null,
        records: [...(recordsByDate.get(date) ?? [])].sort(
          (first, second) =>
            recordTime(first) - recordTime(second) ||
            first.createdAt.localeCompare(second.createdAt),
        ),
      };
    })
    .sort((first, second) => {
      if (first.date === 'invalid') return 1;
      if (second.date === 'invalid') return -1;
      return second.date.localeCompare(first.date);
    });
}
