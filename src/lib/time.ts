const pad = (value: number) => String(value).padStart(2, '0');
const clock = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;

function parseClock(value: string) {
  const match = clock.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function toTimeValue(date: Date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toDateTimeLocalValue(date: Date) {
  return `${toDateStamp(date)}T${toTimeValue(date)}`;
}

export function toDateStamp(date: Date) {
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
}

export function parseDateValue(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null;
}

export function formatDateValue(value: string) {
  const date = parseDateValue(value);
  return date
    ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
    : '请选择日期';
}

export function addDaysToDateValue(value: string, days: number) {
  const date = parseDateValue(value);
  if (!date) return '';
  date.setDate(date.getDate() + days);
  return toDateStamp(date);
}

export function parseDateTimeLocal(value: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function calculateDurationMinutes(startValue: string, endValue: string) {
  const start = parseDateTimeLocal(startValue);
  const end = parseDateTimeLocal(endValue);
  return start && end ? Math.round((end.getTime() - start.getTime()) / 60_000) : null;
}

export function calculateClockDurationMinutes(startValue: string, endValue: string) {
  const start = parseClock(startValue);
  const end = parseClock(endValue);
  return start === null || end === null ? null : end - start;
}

export function combineDateAndTime(date: Date, value: string) {
  return parseClock(value) === null ? null : `${toDateStamp(date)}T${value}`;
}

export function formatDuration(value: number) {
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 60);
  return hours ? `${hours}小时${total % 60}分钟` : `${total}分钟`;
}

export function formatRecordDate(value: string) {
  const date = parseDateTimeLocal(value);
  return date
    ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
    : '日期无效';
}

export function formatClockTime(value: string) {
  const date = parseDateTimeLocal(value);
  return date ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : '--:--';
}

export const formatRecordTimeRange = (start: string, end: string) =>
  `${formatClockTime(start)}-${formatClockTime(end)}`;

export const formatExportedAt = (date: Date) =>
  `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
