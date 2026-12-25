import type { DailyPlan, Habit, PlanItem, TimeRecord } from '../types';
import { parseDateValue } from './time';

export const RECORDS_KEY = 'timebook.records.v1';
export const HABITS_KEY = 'timebook.habits.v1';
export const PLANS_KEY = 'timebook.plans.v1';
export const PLAN_HABITS_KEY = 'timebook.planHabits.v1';

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const string = (value: unknown): value is string => typeof value === 'string';
const time = (value: unknown): value is string =>
  string(value) && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

function read<T>(key: string, normalize: (value: unknown) => T | null): T[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.map(normalize).filter((item): item is T => item !== null)
      : [];
  } catch {
    return [];
  }
}

function write(key: string, value: unknown[]): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function normalizeHabit(value: unknown): Habit | null {
  if (!object(value) || !string(value.id) || !string(value.name) || !string(value.createdAt)) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    detail: string(value.detail) ? value.detail : '',
    createdAt: value.createdAt,
  };
}

function normalizeItem(value: unknown): PlanItem | null {
  if (
    !object(value) ||
    !string(value.id) || !value.id ||
    !time(value.startTime) || !time(value.endTime) ||
    !string(value.activity) || !value.activity.trim() || !string(value.detail) ||
    minutes(value.endTime) < minutes(value.startTime)
  ) return null;
  return {
    id: value.id,
    startTime: value.startTime,
    endTime: value.endTime,
    activity: value.activity,
    detail: value.detail,
  };
}

function normalizePlan(value: unknown): DailyPlan | null {
  if (
    !object(value) ||
    !string(value.date) || !parseDateValue(value.date) ||
    !Array.isArray(value.items) || !string(value.updatedAt)
  ) return null;
  const items = value.items.map(normalizeItem).filter((item): item is PlanItem => item !== null);
  return items.length ? { date: value.date, items, updatedAt: value.updatedAt } : null;
}

function isRecord(value: unknown): value is TimeRecord {
  return object(value) &&
    string(value.id) && string(value.startTime) && string(value.endTime) &&
    string(value.activity) && string(value.detail) &&
    typeof value.durationMinutes === 'number' && Number.isFinite(value.durationMinutes) &&
    string(value.createdAt);
}

export const readRecords = () => read<TimeRecord>(RECORDS_KEY, (value) => isRecord(value) ? value : null);
export const writeRecords = (value: TimeRecord[]) => write(RECORDS_KEY, value);
export const readHabits = () => read(HABITS_KEY, normalizeHabit);
export const writeHabits = (value: Habit[]) => write(HABITS_KEY, value);
export const readPlanHabits = () => read(PLAN_HABITS_KEY, normalizeHabit);
export const writePlanHabits = (value: Habit[]) => write(PLAN_HABITS_KEY, value);

export function readPlans(): DailyPlan[] {
  return [...new Map(
    read(PLANS_KEY, normalizePlan).map((plan) => [plan.date, plan]),
  ).values()];
}

export const writePlans = (value: DailyPlan[]) => write(PLANS_KEY, value);

export function createId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
