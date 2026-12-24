const pad = (value: number): string => String(value).padStart(2, '0');

export function toDateTimeLocalValue(date: Date): string {
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  ].join('T');
}

export function toDateStamp(date: Date): string {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-');
}

export function parseDateTimeLocal(value: string): Date | null {
  if (!value) return null;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function calculateDurationMinutes(
  startValue: string,
  endValue: string,
): number | null {
  const start = parseDateTimeLocal(startValue);
  const end = parseDateTimeLocal(endValue);
  if (!start || !end) return null;

  return Math.round((end.getTime() - start.getTime()) / 60_000);
}

export function formatDuration(totalMinutes: number): string {
  const safeMinutes = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safeMinutes / 60);
  const minutes = safeMinutes % 60;

  if (hours === 0) return `${minutes}分钟`;
  return `${hours}小时${minutes}分钟`;
}

export function formatRecordDate(value: string): string {
  const date = parseDateTimeLocal(value);
  if (!date) return '日期无效';

  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function formatClockTime(value: string): string {
  const date = parseDateTimeLocal(value);
  if (!date) return '--:--';

  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatRecordTimeRange(
  startValue: string,
  endValue: string,
): string {
  return `${formatClockTime(startValue)}-${formatClockTime(endValue)}`;
}

export function formatExportedAt(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
