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

const LOCAL_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const LEGACY_DATE_PATTERN = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/;
const LEGACY_TIME_PATTERN =
  /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;
const TEXT_DIVIDER = '----------------------------------------';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseLocalDateTime(value: string): Date | null {
  const match = LOCAL_DATE_TIME_PATTERN.exec(value);
  if (!match) return null;

  const [, rawYear, rawMonth, rawDay, rawHour, rawMinute, rawSecond] =
    match;
  const year = Number(rawYear);
  const month = Number(rawMonth);
  const day = Number(rawDay);
  const hour = Number(rawHour);
  const minute = Number(rawMinute);
  const second = Number(rawSecond ?? 0);
  const date = new Date(year, month - 1, day, hour, minute, second);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null;
  }

  return date;
}

function parseBackupRecord(value: unknown): TimeRecord | null {
  if (!isObject(value)) return null;

  const {
    id,
    startTime,
    endTime,
    activity,
    detail,
    durationMinutes,
    createdAt,
  } = value;
  if (
    typeof id !== 'string' ||
    !id.trim() ||
    typeof startTime !== 'string' ||
    typeof endTime !== 'string' ||
    typeof activity !== 'string' ||
    !activity.trim() ||
    typeof detail !== 'string' ||
    typeof durationMinutes !== 'number' ||
    !Number.isFinite(durationMinutes) ||
    durationMinutes < 0 ||
    typeof createdAt !== 'string' ||
    Number.isNaN(Date.parse(createdAt))
  ) {
    return null;
  }

  const start = parseLocalDateTime(startTime);
  const end = parseLocalDateTime(endTime);
  if (!start || !end || end.getTime() < start.getTime()) return null;

  return {
    id,
    startTime,
    endTime,
    activity,
    detail,
    durationMinutes,
    createdAt,
  };
}

function recordFingerprint(record: TimeRecord): string {
  return JSON.stringify([
    record.startTime,
    record.endTime,
    record.activity,
    record.detail.replace(/\r\n?/g, '\n'),
    record.durationMinutes,
  ]);
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }

  return (hash >>> 0).toString(36);
}

function decodeLegacyRecord(
  dateText: string,
  timeText: string,
  activity: string,
  detail: string,
): TimeRecord | null {
  const dateMatch = LEGACY_DATE_PATTERN.exec(dateText.trim());
  const timeMatch = LEGACY_TIME_PATTERN.exec(timeText.trim());
  if (!dateMatch || !timeMatch || !activity.trim()) return null;

  const [, rawYear, rawMonth, rawDay] = dateMatch;
  const [, rawStartHour, rawStartMinute, rawEndHour, rawEndMinute] =
    timeMatch;
  const year = Number(rawYear);
  const month = Number(rawMonth);
  const day = Number(rawDay);
  const startHour = Number(rawStartHour);
  const startMinute = Number(rawStartMinute);
  const endHour = Number(rawEndHour);
  const endMinute = Number(rawEndMinute);
  const start = new Date(year, month - 1, day, startHour, startMinute);

  if (
    start.getFullYear() !== year ||
    start.getMonth() !== month - 1 ||
    start.getDate() !== day
  ) {
    return null;
  }

  const durationMinutes =
    endHour * 60 + endMinute - (startHour * 60 + startMinute);
  if (durationMinutes < 0) return null;

  const pad = (number: number) => String(number).padStart(2, '0');
  const dateStamp = `${rawYear}-${pad(month)}-${pad(day)}`;
  const startTime = `${dateStamp}T${rawStartHour}:${rawStartMinute}`;
  const endTime = `${dateStamp}T${rawEndHour}:${rawEndMinute}`;
  const normalizedDetail = detail === '（未填写）' ? '' : detail;
  const fingerprint = JSON.stringify([
    startTime,
    endTime,
    activity,
    normalizedDetail.replace(/\r\n?/g, '\n'),
    durationMinutes,
  ]);

  return {
    id: `import-${stableHash(fingerprint)}`,
    startTime,
    endTime,
    activity,
    detail: normalizedDetail,
    durationMinutes,
    createdAt: startTime,
  };
}

function parseJsonBackup(content: string): ParsedRecordsFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('JSON 备份文件格式无效');
  }

  if (
    !isObject(parsed) ||
    parsed.schema !== BACKUP_SCHEMA ||
    parsed.version !== BACKUP_VERSION ||
    typeof parsed.exportedAt !== 'string' ||
    Number.isNaN(Date.parse(parsed.exportedAt)) ||
    !Array.isArray(parsed.records)
  ) {
    throw new Error('JSON 备份文件格式或版本不受支持');
  }

  const records = parsed.records.map(parseBackupRecord);
  if (records.some((record): record is null => record === null)) {
    throw new Error('JSON 备份中包含无效记录，未导入任何内容');
  }

  return {
    format: 'json',
    records: records.filter((record): record is TimeRecord => record !== null),
    invalidCount: 0,
  };
}

function unescapeMarkdown(value: string): string {
  return value.replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1');
}

function parseMarkdownRecords(content: string): ParsedRecordsFile {
  const lines = content.split(/\r?\n/);
  const headings: Array<{
    index: number;
    date: string;
    timeRange: string;
  }> = [];

  lines.forEach((line, index) => {
    const match =
      /^## \d+\. (.+?) (\d{2}:\d{2}-\d{2}:\d{2})\s*$/.exec(
        line,
      );
    if (match) {
      headings.push({
        index,
        date: unescapeMarkdown(match[1]),
        timeRange: match[2],
      });
    }
  });

  const records: TimeRecord[] = [];
  let invalidCount = 0;

  headings.forEach((heading, headingIndex) => {
    const sectionEnd =
      headings[headingIndex + 1]?.index ?? lines.length;
    const section = lines.slice(heading.index + 1, sectionEnd);
    let cursor = 0;
    while (cursor < section.length && !section[cursor].trim()) {
      cursor += 1;
    }

    const activityMatch = /^- 事项：(.*)$/.exec(section[cursor] ?? '');
    if (!activityMatch) {
      invalidCount += 1;
      return;
    }

    const activityLines = [unescapeMarkdown(activityMatch[1])];
    cursor += 1;
    while (
      cursor < section.length &&
      !section[cursor].startsWith('- 时长：')
    ) {
      activityLines.push(unescapeMarkdown(section[cursor]));
      cursor += 1;
    }

    if (
      !section[cursor]?.startsWith('- 时长：') ||
      section[cursor + 1] !== '- 具体做法：'
    ) {
      invalidCount += 1;
      return;
    }

    cursor += 2;
    while (cursor < section.length && !section[cursor].trim()) {
      cursor += 1;
    }
    const detailLines: string[] = [];
    while (cursor < section.length && section[cursor].startsWith('  ')) {
      detailLines.push(unescapeMarkdown(section[cursor].slice(2)));
      cursor += 1;
    }

    if (detailLines.length === 0) {
      invalidCount += 1;
      return;
    }

    const record = decodeLegacyRecord(
      heading.date,
      heading.timeRange,
      activityLines.join('\n'),
      detailLines.join('\n'),
    );
    if (record) {
      records.push(record);
    } else {
      invalidCount += 1;
    }
  });

  return { format: 'markdown', records, invalidCount };
}

function parseTextRecords(content: string): ParsedRecordsFile {
  const lines = content.split(/\r?\n/);
  const headings: Array<{
    index: number;
    date: string;
    timeRange: string;
  }> = [];

  lines.forEach((line, index) => {
    const match =
      /^\[\d+\] (.+?) (\d{2}:\d{2}-\d{2}:\d{2})\s*$/.exec(line);
    if (match) {
      headings.push({
        index,
        date: match[1],
        timeRange: match[2],
      });
    }
  });

  const records: TimeRecord[] = [];
  let invalidCount = 0;

  headings.forEach((heading, headingIndex) => {
    const sectionEnd =
      headings[headingIndex + 1]?.index ?? lines.length;
    const section = lines.slice(heading.index + 1, sectionEnd);
    let cursor = 0;
    const activityMatch = /^事项：(.*)$/.exec(section[cursor] ?? '');
    if (!activityMatch) {
      invalidCount += 1;
      return;
    }

    const activityLines = [activityMatch[1]];
    cursor += 1;
    while (cursor < section.length && !section[cursor].startsWith('时长：')) {
      activityLines.push(section[cursor]);
      cursor += 1;
    }

    if (
      !section[cursor]?.startsWith('时长：') ||
      section[cursor + 1] !== '具体做法：'
    ) {
      invalidCount += 1;
      return;
    }

    cursor += 2;
    let detailEnd = section.length;
    for (let index = section.length - 1; index >= cursor; index -= 1) {
      if (section[index] === TEXT_DIVIDER) {
        detailEnd = index;
        break;
      }
    }

    const detailLines = section.slice(cursor, detailEnd);
    while (
      detailLines.length > 0 &&
      detailLines[detailLines.length - 1] === ''
    ) {
      detailLines.pop();
    }
    if (detailLines.length === 0) {
      invalidCount += 1;
      return;
    }

    const record = decodeLegacyRecord(
      heading.date,
      heading.timeRange,
      activityLines.join('\n'),
      detailLines.join('\n'),
    );
    if (record) {
      records.push(record);
    } else {
      invalidCount += 1;
    }
  });

  return { format: 'text', records, invalidCount };
}

function htmlTextWithBreaks(node: Node): string {
  let text = '';

  for (const child of Array.from(node.childNodes)) {
    if (child.nodeName === 'BR') {
      text += '\n';
    } else if (child.nodeType === Node.TEXT_NODE) {
      text += child.textContent ?? '';
    } else {
      text += htmlTextWithBreaks(child);
    }
  }

  return text;
}

function parseHtmlRecords(content: string): ParsedRecordsFile {
  const documentNode = new DOMParser().parseFromString(
    content,
    'text/html',
  );
  const cards = [
    ...documentNode.querySelectorAll('.records .record'),
  ];
  const records: TimeRecord[] = [];
  let invalidCount = 0;

  for (const card of cards) {
    const date = card.querySelector('.record__date')?.textContent ?? '';
    const timeRange =
      card.querySelector('.record__time')?.textContent ?? '';
    const activity =
      card.querySelector('.record__activity')?.textContent ?? '';
    const detailElement = card.querySelector('.detail');
    const detail = detailElement
      ? detailElement.classList.contains('detail--empty')
        ? ''
        : htmlTextWithBreaks(detailElement)
      : '';
    const record = decodeLegacyRecord(date, timeRange, activity, detail);

    if (record) {
      records.push(record);
    } else {
      invalidCount += 1;
    }
  }

  return { format: 'html', records, invalidCount };
}

export function parseRecordsFile(rawContent: string): ParsedRecordsFile {
  const content = rawContent.replace(/^\uFEFF/, '');
  const trimmed = content.trim();
  if (!trimmed) throw new Error('文件内容为空');

  let parsed: ParsedRecordsFile;
  if (/^[\[{]/.test(trimmed)) {
    parsed = parseJsonBackup(trimmed);
  } else if (/^<!doctype html\b|^<html\b/i.test(trimmed)) {
    parsed = parseHtmlRecords(content);
  } else if (/^# 计时本记录(?:\r?\n|$)/.test(trimmed)) {
    parsed = parseMarkdownRecords(content);
  } else if (/^计时本记录\r?\n=+/.test(trimmed)) {
    parsed = parseTextRecords(content);
  } else {
    throw new Error('不支持此文件格式');
  }

  if (parsed.records.length === 0) {
    if (parsed.invalidCount > 0) {
      throw new Error('未找到可导入的有效记录');
    }
    throw new Error('文件中没有可导入的记录');
  }

  return parsed;
}

export function mergeImportedRecords(
  current: TimeRecord[],
  imported: TimeRecord[],
): MergedRecords {
  const merged = [...current];
  const fingerprints = new Set(current.map(recordFingerprint));
  const usedIds = new Set(current.map((record) => record.id));
  let importedCount = 0;
  let duplicateCount = 0;

  for (const record of imported) {
    const fingerprint = recordFingerprint(record);
    if (fingerprints.has(fingerprint)) {
      duplicateCount += 1;
      continue;
    }

    let id = record.id;
    if (!id || usedIds.has(id)) {
      const baseId = `import-${stableHash(fingerprint)}`;
      id = baseId;
      let suffix = 2;
      while (usedIds.has(id)) {
        id = `${baseId}-${suffix}`;
        suffix += 1;
      }
    }

    merged.push({ ...record, id });
    fingerprints.add(fingerprint);
    usedIds.add(id);
    importedCount += 1;
  }

  return { records: merged, importedCount, duplicateCount };
}
