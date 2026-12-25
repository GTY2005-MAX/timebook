import type { TimeRecord } from '../types';
import { BACKUP_SCHEMA, BACKUP_VERSION } from './export';

export type ImportFormat = 'json' | 'markdown' | 'text' | 'html';
export interface ParsedRecordsFile {
  format: ImportFormat;
  records: TimeRecord[];
  invalidCount: number;
}
export interface MergedRecords {
  records: TimeRecord[];
  importedCount: number;
  duplicateCount: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const dateTimePattern =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const legacyDate = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/;
const legacyTime = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

function localDateTime(value: string): Date | null {
  const match = dateTimePattern.exec(value);
  if (!match) return null;
  const values = match.slice(1).map((part) => Number(part ?? 0));
  const [year, month, day, hour, minute, second] = values;
  const date = new Date(year, month - 1, day, hour, minute, second);
  return date.getFullYear() === year && date.getMonth() === month - 1 &&
    date.getDate() === day && date.getHours() === hour &&
    date.getMinutes() === minute && date.getSeconds() === second ? date : null;
}

function backupRecord(value: unknown): TimeRecord | null {
  if (!isObject(value)) return null;
  const { id, startTime, endTime, activity, detail, durationMinutes, createdAt } = value;
  if (
    typeof id !== 'string' || !id.trim() ||
    typeof startTime !== 'string' || typeof endTime !== 'string' ||
    typeof activity !== 'string' || !activity.trim() ||
    typeof detail !== 'string' || typeof durationMinutes !== 'number' ||
    !Number.isFinite(durationMinutes) || durationMinutes < 0 ||
    typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))
  ) return null;
  const start = localDateTime(startTime);
  const end = localDateTime(endTime);
  return start && end && end >= start
    ? { id, startTime, endTime, activity, detail, durationMinutes, createdAt }
    : null;
}

const fingerprint = (record: TimeRecord) =>
  JSON.stringify([
    record.startTime,
    record.endTime,
    record.activity,
    record.detail.replace(/\r\n?/g, '\n'),
    record.durationMinutes,
  ]);

function stableHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function decode(
  dateText: string,
  timeText: string,
  activity: string,
  detail: string,
): TimeRecord | null {
  const date = legacyDate.exec(dateText.trim());
  const time = legacyTime.exec(timeText.trim());
  if (!date || !time || !activity.trim()) return null;
  const [year, month, day] = date.slice(1).map(Number);
  const [startHour, startMinute, endHour, endMinute] = time.slice(1).map(Number);
  const start = new Date(year, month - 1, day, startHour, startMinute);
  if (
    start.getFullYear() !== year ||
    start.getMonth() !== month - 1 ||
    start.getDate() !== day
  ) return null;
  const durationMinutes =
    endHour * 60 + endMinute - (startHour * 60 + startMinute);
  if (durationMinutes < 0) return null;
  const pad = (value: number) => String(value).padStart(2, '0');
  const dateStamp = `${year}-${pad(month)}-${pad(day)}`;
  const startTime = `${dateStamp}T${pad(startHour)}:${pad(startMinute)}`;
  const endTime = `${dateStamp}T${pad(endHour)}:${pad(endMinute)}`;
  const normalizedDetail = detail === '（未填写）' ? '' : detail;
  const hash = stableHash(JSON.stringify([
    startTime, endTime, activity,
    normalizedDetail.replace(/\r\n?/g, '\n'), durationMinutes,
  ]));
  return {
    id: `import-${hash}`,
    startTime,
    endTime,
    activity,
    detail: normalizedDetail,
    durationMinutes,
    createdAt: startTime,
  };
}

function jsonBackup(content: string): ParsedRecordsFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('JSON 备份文件格式无效');
  }
  if (
    !isObject(parsed) || parsed.schema !== BACKUP_SCHEMA ||
    parsed.version !== BACKUP_VERSION || typeof parsed.exportedAt !== 'string' ||
    Number.isNaN(Date.parse(parsed.exportedAt)) || !Array.isArray(parsed.records)
  ) throw new Error('JSON 备份文件格式或版本不受支持');
  const records = parsed.records.map(backupRecord);
  if (records.some((record) => record === null)) {
    throw new Error('JSON 备份中包含无效记录，未导入任何内容');
  }
  return {
    format: 'json',
    records: records as TimeRecord[],
    invalidCount: 0,
  };
}

const unescape = (value: string) =>
  value.replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1');

function textRecords(content: string, markdown: boolean): ParsedRecordsFile {
  const lines = content.split(/\r?\n/);
  const headingPattern = markdown
    ? /^## \d+\. (.+?) (\d{2}:\d{2}-\d{2}:\d{2})\s*$/
    : /^\[\d+\] (.+?) (\d{2}:\d{2}-\d{2}:\d{2})\s*$/;
  const activityPrefix = markdown ? '- 事项：' : '事项：';
  const durationPrefix = markdown ? '- 时长：' : '时长：';
  const detailHeader = markdown ? '- 具体做法：' : '具体做法：';
  const decodeLine = markdown ? unescape : (value: string) => value;
  const headings: Array<{ index: number; date: string; range: string }> = [];
  lines.forEach((line, index) => {
    const match = headingPattern.exec(line);
    if (match) headings.push({
      index,
      date: decodeLine(match[1]),
      range: match[2],
    });
  });

  const records: TimeRecord[] = [];
  let invalidCount = 0;
  headings.forEach((heading, position) => {
    const section = lines.slice(
      heading.index + 1,
      headings[position + 1]?.index ?? lines.length,
    );
    let cursor = section.findIndex((line) => Boolean(line.trim()));
    const activity = section[cursor]?.startsWith(activityPrefix)
      ? [decodeLine(section[cursor].slice(activityPrefix.length))]
      : null;
    if (!activity) return void invalidCount++;
    cursor += 1;
    while (cursor < section.length && !section[cursor].startsWith(durationPrefix)) {
      activity.push(decodeLine(section[cursor++]));
    }
    if (
      !section[cursor]?.startsWith(durationPrefix) ||
      section[cursor + 1] !== detailHeader
    ) return void invalidCount++;
    cursor += 2;
    if (!markdown) {
      const divider = section.findIndex(
        (line, index) => index >= cursor && line === '----------------------------------------',
      );
      if (divider >= 0) section.length = divider;
    }
    const detail = markdown
      ? section.slice(cursor).filter((line) => line.startsWith('  ')).map((line) => unescape(line.slice(2)))
      : section.slice(cursor);
    while (detail[detail.length - 1] === '') detail.pop();
    const record = detail.length
      ? decode(heading.date, heading.range, activity.join('\n'), detail.join('\n'))
      : null;
    if (record) records.push(record);
    else invalidCount += 1;
  });
  return { format: markdown ? 'markdown' : 'text', records, invalidCount };
}

function htmlText(node: Node): string {
  return [...node.childNodes].map((child) =>
    child.nodeName === 'BR'
      ? '\n'
      : child.nodeType === Node.TEXT_NODE
        ? child.textContent ?? ''
        : htmlText(child)).join('');
}

function htmlRecords(content: string): ParsedRecordsFile {
  const document = new DOMParser().parseFromString(content, 'text/html');
  const records: TimeRecord[] = [];
  let invalidCount = 0;
  document.querySelectorAll('.records .record').forEach((card) => {
    const detail = card.querySelector('.detail');
    const record = decode(
      card.querySelector('.record__date')?.textContent ?? '',
      card.querySelector('.record__time')?.textContent ?? '',
      card.querySelector('.record__activity')?.textContent ?? '',
      !detail ? '' : detail.classList.contains('detail--empty') ? '' : htmlText(detail),
    );
    if (record) records.push(record);
    else invalidCount += 1;
  });
  return { format: 'html', records, invalidCount };
}

export function parseRecordsFile(rawContent: string): ParsedRecordsFile {
  const content = rawContent.replace(/^\uFEFF/, '');
  const trimmed = content.trim();
  if (!trimmed) throw new Error('文件内容为空');
  const parsed = /^[\[{]/.test(trimmed)
    ? jsonBackup(trimmed)
    : /^<!doctype html\b|^<html\b/i.test(trimmed)
      ? htmlRecords(content)
      : /^# 计时本记录(?:\r?\n|$)/.test(trimmed)
        ? textRecords(content, true)
        : /^计时本记录\r?\n=+/.test(trimmed)
          ? textRecords(content, false)
          : null;
  if (!parsed) throw new Error('不支持此文件格式');
  if (!parsed.records.length) {
    throw new Error(parsed.invalidCount
      ? '未找到可导入的有效记录'
      : '文件中没有可导入的记录');
  }
  return parsed;
}

export function mergeImportedRecords(
  current: TimeRecord[],
  imported: TimeRecord[],
): MergedRecords {
  const records = [...current];
  const fingerprints = new Set(current.map(fingerprint));
  const ids = new Set(current.map((record) => record.id));
  let importedCount = 0;
  let duplicateCount = 0;
  for (const record of imported) {
    const key = fingerprint(record);
    if (fingerprints.has(key)) {
      duplicateCount += 1;
      continue;
    }
    let id = record.id;
    if (!id || ids.has(id)) {
      const base = `import-${stableHash(key)}`;
      id = base;
      for (let suffix = 2; ids.has(id); suffix += 1) id = `${base}-${suffix}`;
    }
    records.push({ ...record, id });
    fingerprints.add(key);
    ids.add(id);
    importedCount += 1;
  }
  return { records, importedCount, duplicateCount };
}
