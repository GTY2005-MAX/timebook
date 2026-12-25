import type { DailyPlan, Habit, PlanItem, TimeRecord } from '../types';
import { parseDateValue } from './time';

export const RECORDS_KEY = 'timebook.records.v1';
export const HABITS_KEY = 'timebook.habits.v1';
export const PLANS_KEY = 'timebook.plans.v1';
export const PLAN_HABITS_KEY = 'timebook.planHabits.v1';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTimeRecord(value: unknown): value is TimeRecord {
  if (!isObject(value)) return false;

  return (
    typeof value.id === 'string' &&
    typeof value.startTime === 'string' &&
    typeof value.endTime === 'string' &&
    typeof value.activity === 'string' &&
    typeof value.detail === 'string' &&
    typeof value.durationMinutes === 'number' &&
    Number.isFinite(value.durationMinutes) &&
    typeof value.createdAt === 'string'
  );
}

function normalizeHabit(value: unknown): Habit | null {
  if (!isObject(value)) return null;

  if (
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.createdAt !== 'string'
  ) {
    return null;
  }

  return {
    id: value.id,
    name: value.name,
    detail: typeof value.detail === 'string' ? value.detail : '',
    createdAt: value.createdAt,
  };
}

function normalizePlanItem(value: unknown): PlanItem | null {
  if (!isObject(value)) return null;

  const { id, startTime, endTime, activity, detail } = value;
  if (
    typeof id !== 'string' ||
    !id ||
    typeof startTime !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) ||
    typeof endTime !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) ||
    typeof activity !== 'string' ||
    !activity.trim() ||
    typeof detail !== 'string'
  ) {
    return null;
  }

  const startMinutes =
    Number(startTime.slice(0, 2)) * 60 +
    Number(startTime.slice(3, 5));
  const endMinutes =
    Number(endTime.slice(0, 2)) * 60 +
    Number(endTime.slice(3, 5));
  if (endMinutes < startMinutes) return null;

  return { id, startTime, endTime, activity, detail };
}

function normalizePlan(value: unknown): DailyPlan | null {
  if (!isObject(value)) return null;

  const { date, items, updatedAt } = value;
  if (
    typeof date !== 'string' ||
    !parseDateValue(date) ||
    !Array.isArray(items) ||
    typeof updatedAt !== 'string'
  ) {
    return null;
  }

  const normalizedItems = items
    .map(normalizePlanItem)
    .filter((item): item is PlanItem => item !== null);
  if (normalizedItems.length === 0) return null;

  return { date, items: normalizedItems, updatedAt };
}

function readCollection<T>(
  key: string,
  predicate: (value: unknown) => value is T,
): T[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];

    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(predicate) : [];
  } catch {
    return [];
  }
}

function writeCollection<T>(key: string, value: T[]): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    // The app remains usable when storage is blocked or full.
    return false;
  }
}

export function readRecords(): TimeRecord[] {
  return readCollection(RECORDS_KEY, isTimeRecord);
}

export function writeRecords(records: TimeRecord[]): boolean {
  return writeCollection(RECORDS_KEY, records);
}

export function readHabits(): Habit[] {
  try {
    const raw = window.localStorage.getItem(HABITS_KEY);
    if (!raw) return [];

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeHabit)
      .filter((habit): habit is Habit => habit !== null);
  } catch {
    return [];
  }
}

export function writeHabits(habits: Habit[]): void {
  writeCollection(HABITS_KEY, habits);
}

export function readPlanHabits(): Habit[] {
  try {
    const raw = window.localStorage.getItem(PLAN_HABITS_KEY);
    if (!raw) return [];

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeHabit)
      .filter((habit): habit is Habit => habit !== null);
  } catch {
    return [];
  }
}

export function writePlanHabits(habits: Habit[]): void {
  writeCollection(PLAN_HABITS_KEY, habits);
}

export function readPlans(): DailyPlan[] {
  try {
    const raw = window.localStorage.getItem(PLANS_KEY);
    if (!raw) return [];

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const plans = new Map<string, DailyPlan>();
    for (const value of parsed) {
      const plan = normalizePlan(value);
      if (plan) plans.set(plan.date, plan);
    }
    return [...plans.values()];
  } catch {
    return [];
  }
}

export function writePlans(plans: DailyPlan[]): void {
  writeCollection(PLANS_KEY, plans);
}

export function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
