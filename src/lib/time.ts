const pad = (value: number): string => String(value).padStart(2, '0');

function parseTimeValue(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(value);
  if (!match) return null;

  return Number(match[1]) * 60 + Number(match[2]);
}

export function toTimeValue(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toDateTimeLocalValue(date: Date): string {
  return `${toDateStamp(date)}T${toTimeValue(date)}`;
}

export function toDateStamp(date: Date): string {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-');
}

export function parseDateValue(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }

  return date;
}

export function formatDateValue(value: string): string {
  const date = parseDateValue(value);
  if (!date) return '请选择日期';

  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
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

export function calculateClockDurationMinutes(
  startValue: string,
  endValue: string,
): number | null {
  const start = parseTimeValue(startValue);
  const end = parseTimeValue(endValue);
  if (start === null || end === null) return null;

  return end - start;
}

export function combineDateAndTime(
  date: Date,
  timeValue: string,
): string | null {
  if (parseTimeValue(timeValue) === null) return null;
  return `${toDateStamp(date)}T${timeValue}`;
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
