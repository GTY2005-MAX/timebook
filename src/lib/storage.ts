import type { Habit, TimeRecord } from '../types';

export const RECORDS_KEY = 'timebook.records.v1';
export const HABITS_KEY = 'timebook.habits.v1';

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

export function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
