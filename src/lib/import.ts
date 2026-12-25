import type { DailyPlan, PlanItem, TimeRecord } from '../types';
import { BACKUP_SCHEMA, BACKUP_VERSION } from './export';
import { buildSummaryDays } from './summaries';
import type { SummaryDay } from './summaries';
import { parseDateValue, toDateStamp } from './time';

const LEGACY_SCHEMA = 'timebook.records';
const LOCAL_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const CLOCK_RANGE =
  /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;
const CHINESE_DATE = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/;

export type ImportFormat =
  | 'daily-json'
  | 'daily-markdown'
  | 'daily-text'
  | 'daily-html'
  | 'legacy-json'
  | 'legacy-markdown'
  | 'legacy-text'
  | 'legacy-html';

export interface ParsedDataFile {
  format: ImportFormat;
  days: SummaryDay[];
  invalidCount: number;
}

export interface MergedImportedData {
  records: TimeRecord[];
  plans: DailyPlan[];
  importedDayCount: number;
  importedPlanCount: number;
  importedRecordCount: number;
  duplicatePlanCount: number;
  duplicateRecordCount: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function localDateTime(value: string): Date | null {
  const match = LOCAL_DATE_TIME.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] =
    match.slice(1).map((part) => Number(part ?? 0));
  const date = new Date(year, month - 1, day, hour, minute, second);
  return date.getFullYear() === year && date.getMonth() === month - 1 &&
    date.getDate() === day && date.getHours() === hour &&
    date.getMinutes() === minute && date.getSeconds() === second
    ? date
    : null;
}

function dateStamp(value: string): string | null {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && parseDateValue(text)) return text;
  const match = CHINESE_DATE.exec(text);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 &&
    date.getDate() === day
    ? toDateStamp(date)
    : null;
}

function backupRecord(value: unknown): TimeRecord | null {
  if (!isObject(value)) return null;
  const {
    id, startTime, endTime, activity, detail, durationMinutes, createdAt,
  } = value;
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

function backupItem(value: unknown): PlanItem | null {
  if (!isObject(value)) return null;
  const { id, startTime, endTime, activity, detail } = value;
  const validTime = (input: unknown): input is string =>
    typeof input === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(input);
  if (
    typeof id !== 'string' || !id ||
    !validTime(startTime) || !validTime(endTime) ||
    typeof activity !== 'string' || !activity.trim() ||
    typeof detail !== 'string'
  ) return null;
  const minutes = (time: string) =>
    Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return minutes(endTime) >= minutes(startTime)
    ? { id, startTime, endTime, activity, detail }
    : null;
}

function backupPlan(value: unknown, date: string): DailyPlan | null {
  if (value === null) return null;
  if (
    !isObject(value) ||
    typeof value.updatedAt !== 'string' ||
    !Array.isArray(value.items)
  ) return null;
  const items = value.items.map(backupItem);
  return items.length && items.every((item): item is PlanItem => item !== null)
    ? { date, updatedAt: value.updatedAt, items }
    : null;
}

const recordFingerprint = (record: TimeRecord) =>
  JSON.stringify([
    record.startTime,
    record.endTime,
    record.activity,
    record.detail.replace(/\r\n?/g, '\n'),
    record.durationMinutes,
  ]);
const planFingerprint = (date: string, item: PlanItem) =>
  JSON.stringify([
    date,
    item.startTime,
    item.endTime,
    item.activity.trim(),
    item.detail.trim(),
  ]);

function stableHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function legacyItem(
  date: string,
  range: string,
  activity: string,
  detail: string,
): PlanItem | null {
  const match = CLOCK_RANGE.exec(range.trim());
  if (!date || !match || !activity.trim()) return null;
  const [, startHour, startMinute, endHour, endMinute] = match;
  const startTime = `${startHour}:${startMinute}`;
  const endTime = `${endHour}:${endMinute}`;
  const minutes = (time: string) =>
    Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  if (minutes(endTime) < minutes(startTime)) return null;
  const normalizedDetail = detail === '（未填写）' ? '' : detail;
  const fingerprint = planFingerprint(date, {
    id: '',
    startTime,
    endTime,
    activity,
    detail: normalizedDetail,
  });
  return {
    id: `import-plan-${stableHash(fingerprint)}`,
    startTime,
    endTime,
    activity,
    detail: normalizedDetail,
  };
}

function legacyRecord(
  date: string,
  range: string,
  activity: string,
  detail: string,
): TimeRecord | null {
  if (!date || !activity.trim()) return null;
  const item = legacyItem(date, range, activity, detail);
  if (!item) return null;
  const durationMinutes =
    Number(item.endTime.slice(0, 2)) * 60 + Number(item.endTime.slice(3)) -
    Number(item.startTime.slice(0, 2)) * 60 - Number(item.startTime.slice(3));
  const startTime = `${date}T${item.startTime}`;
  const endTime = `${date}T${item.endTime}`;
  const fingerprint = recordFingerprint({
    id: '',
    startTime,
    endTime,
    activity,
    detail: item.detail,
    durationMinutes,
    createdAt: startTime,
  });
  return {
    id: `import-${stableHash(fingerprint)}`,
    startTime,
    endTime,
    activity,
    detail: item.detail,
    durationMinutes,
    createdAt: startTime,
  };
}

function jsonData(content: string): ParsedDataFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('JSON 备份文件格式无效');
  }
  if (!isObject(parsed) || typeof parsed.exportedAt !== 'string') {
    throw new Error('JSON 备份文件格式或版本不受支持');
  }
  if (parsed.schema === LEGACY_SCHEMA &&
      parsed.version === 1 &&
      Array.isArray(parsed.records)) {
    const records = parsed.records.map(backupRecord);
    if (records.some((record) => record === null)) {
      throw new Error('JSON 备份中包含无效记录，未导入任何内容');
    }
    return {
      format: 'legacy-json',
      days: buildSummaryDays(records as TimeRecord[], []),
      invalidCount: 0,
    };
  }
  if (
    parsed.schema !== BACKUP_SCHEMA ||
    parsed.version !== BACKUP_VERSION ||
    Number.isNaN(Date.parse(parsed.exportedAt)) ||
    !Array.isArray(parsed.days)
  ) throw new Error('JSON 备份文件格式或版本不受支持');

  const usedDates = new Set<string>();
  const days: SummaryDay[] = [];
  for (const rawDay of parsed.days) {
    if (!isObject(rawDay) || typeof rawDay.date !== 'string' ||
        !parseDateValue(rawDay.date) || usedDates.has(rawDay.date) ||
        !Array.isArray(rawDay.records)) {
      throw new Error('JSON 备份中包含无效日表，未导入任何内容');
    }
    usedDates.add(rawDay.date);
    const plan = backupPlan(rawDay.plan, rawDay.date);
    if (rawDay.plan !== null && !plan) {
      throw new Error('JSON 备份中包含无效计划，未导入任何内容');
    }
    const records = rawDay.records.map(backupRecord);
    if (records.some((record) => record === null)) {
      throw new Error('JSON 备份中包含无效记录，未导入任何内容');
    }
    days.push({ date: rawDay.date, plan, records: records as TimeRecord[] });
  }
  return { format: 'daily-json', days, invalidCount: 0 };
}

function unescapeCell(value: string) {
  return value.replace(/<br\s*\/?>/gi, '\n');
}

function splitCells(line: string, markdown: boolean) {
  let text = line.trim();
  if (markdown) text = text.replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\' && index + 1 < text.length) {
      current += text[++index];
    } else if (char === '|') {
      cells.push(unescapeCell(current.trim()));
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(unescapeCell(current.trim()));
  return cells;
}

function parseRows(
  lines: string[],
  date: string,
  type: 'plan' | 'record',
  markdown: boolean,
) {
  const valid: Array<PlanItem | TimeRecord> = [];
  let invalidCount = 0;
  const source = markdown
    ? lines.filter((line) => line.trim().startsWith('|')).slice(2)
    : lines.filter((line) => line.includes(' | '));
  source.forEach((line) => {
    const cells = splitCells(line, markdown);
    if (cells.length !== 4 || /^-+$/.test(cells[0])) return;
    const value = type === 'plan'
      ? legacyItem(date, cells[0], cells[2], cells[3])
      : legacyRecord(date, cells[0], cells[2], cells[3]);
    if (value) valid.push(value);
    else invalidCount += 1;
  });
  return { valid, invalidCount };
}

function markdownData(content: string): ParsedDataFile {
  const lines = content.split(/\r?\n/);
  const headings: Array<{ index: number; date: string }> = [];
  lines.forEach((line, index) => {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    const date = match ? dateStamp(match[1]) : null;
    if (date) headings.push({ index, date });
  });
  const days: SummaryDay[] = [];
  let invalidCount = 0;
  headings.forEach((heading, position) => {
    const section = lines.slice(
      heading.index + 1,
      headings[position + 1]?.index ?? lines.length,
    );
    const planStart = section.findIndex((line) => line.trim() === '### 计划事项');
    const recordStart = section.findIndex((line) => line.trim() === '### 实际记录');
    if (planStart < 0 || recordStart < 0) {
      invalidCount += 1;
      return;
    }
    const plans = parseRows(
      section.slice(planStart + 1, recordStart),
      heading.date,
      'plan',
      true,
    );
    const records = parseRows(
      section.slice(recordStart + 1),
      heading.date,
      'record',
      true,
    );
    invalidCount += plans.invalidCount + records.invalidCount;
    if (plans.valid.length || records.valid.length) {
      days.push({
        date: heading.date,
        plan: plans.valid.length
          ? {
              date: heading.date,
              items: plans.valid as PlanItem[],
              updatedAt: new Date().toISOString(),
            }
          : null,
        records: records.valid as TimeRecord[],
      });
    }
  });
  return { format: 'daily-markdown', days, invalidCount };
}

function textData(content: string): ParsedDataFile {
  const lines = content.split(/\r?\n/);
  const headings: Array<{ index: number; date: string }> = [];
  lines.forEach((line, index) => {
    const match = /^\[(.+?)\]\s*$/.exec(line);
    const date = match ? dateStamp(match[1]) : null;
    if (date) headings.push({ index, date });
  });
  const days: SummaryDay[] = [];
  let invalidCount = 0;
  headings.forEach((heading, position) => {
    const section = lines.slice(
      heading.index + 1,
      headings[position + 1]?.index ?? lines.length,
    );
    const planStart = section.findIndex((line) => line.trim() === '计划事项');
    const recordStart = section.findIndex((line) => line.trim() === '实际记录');
    if (planStart < 0 || recordStart < 0) {
      invalidCount += 1;
      return;
    }
    const plans = parseRows(
      section.slice(planStart + 1, recordStart),
      heading.date,
      'plan',
      false,
    );
    const records = parseRows(
      section.slice(recordStart + 1),
      heading.date,
      'record',
      false,
    );
    invalidCount += plans.invalidCount + records.invalidCount;
    if (plans.valid.length || records.valid.length) {
      days.push({
        date: heading.date,
        plan: plans.valid.length
          ? {
              date: heading.date,
              items: plans.valid as PlanItem[],
              updatedAt: new Date().toISOString(),
            }
          : null,
        records: records.valid as TimeRecord[],
      });
    }
  });
  return { format: 'daily-text', days, invalidCount };
}

function textWithBreaks(node: Node): string {
  return [...node.childNodes].map((child) =>
    child.nodeName === 'BR'
      ? '\n'
      : child.nodeType === Node.TEXT_NODE
        ? child.textContent ?? ''
        : textWithBreaks(child)).join('');
}

function htmlData(content: string): ParsedDataFile {
  const document = new DOMParser().parseFromString(content, 'text/html');
  const sections = [...document.querySelectorAll<HTMLElement>('.day[data-date]')];
  const days: SummaryDay[] = [];
  let invalidCount = 0;
  sections.forEach((section) => {
    const date = dateStamp(section.dataset.date ?? '');
    if (!date) {
      invalidCount += 1;
      return;
    }
    const parseTable = (selector: string, type: 'plan' | 'record') => {
      const values: Array<PlanItem | TimeRecord> = [];
      section.querySelectorAll(`${selector} tbody tr[data-entry-row]`).forEach((row) => {
        const cells = [...row.querySelectorAll('td')];
        if (cells.length !== 2) {
          invalidCount += 1;
          return;
        }
        const time = cells[0].cloneNode(true) as HTMLElement;
        time.querySelector('.duration')?.remove();
        const detail = cells[1].querySelector('p');
        const value = type === 'plan'
          ? legacyItem(date, time.textContent ?? '', cells[1].querySelector('strong')?.textContent ?? '', detail ? textWithBreaks(detail) : '')
          : legacyRecord(date, time.textContent ?? '', cells[1].querySelector('strong')?.textContent ?? '', detail ? textWithBreaks(detail) : '');
        if (value) values.push(value);
        else invalidCount += 1;
      });
      return values;
    };
    const items = parseTable('.summary-table--plan', 'plan') as PlanItem[];
    const records = parseTable('.summary-table--record', 'record') as TimeRecord[];
    if (items.length || records.length) {
      days.push({
        date,
        plan: items.length
          ? { date, items, updatedAt: new Date().toISOString() }
          : null,
        records,
      });
    }
  });
  return {
    format: document.querySelector('meta[name="timebook-format"]')?.getAttribute('content') === 'daily-summaries'
      ? 'daily-html'
      : 'legacy-html',
    days,
    invalidCount,
  };
}

function legacyTextData(content: string, markdown: boolean): ParsedDataFile {
  const lines = content.split(/\r?\n/);
  const headingPattern = markdown
    ? /^## \d+\. (.+?) (\d{2}:\d{2}-\d{2}:\d{2})\s*$/
    : /^\[\d+\] (.+?) (\d{2}:\d{2}-\d{2}:\d{2})\s*$/;
  const activityPrefix = markdown ? '- 事项：' : '事项：';
  const durationPrefix = markdown ? '- 时长：' : '时长：';
  const detailHeader = markdown ? '- 具体做法：' : '具体做法：';
  const headings: Array<{ index: number; date: string; range: string }> = [];
  lines.forEach((line, index) => {
    const match = headingPattern.exec(line);
    if (match) headings.push({ index, date: match[1], range: match[2] });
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
      ? [rowText(section[cursor].slice(activityPrefix.length), markdown)]
      : null;
    if (!activity) {
      invalidCount += 1;
      return;
    }
    cursor += 1;
    while (cursor < section.length && !section[cursor].startsWith(durationPrefix)) {
      activity.push(rowText(section[cursor++], markdown));
    }
    if (!section[cursor]?.startsWith(durationPrefix) ||
        section[cursor + 1] !== detailHeader) {
      invalidCount += 1;
      return;
    }
    cursor += 2;
    if (!markdown) {
      const divider = section.findIndex(
        (line, index) => index >= cursor && line === '----------------------------------------',
      );
      if (divider >= 0) section.length = divider;
    }
    const detail = markdown
      ? section.slice(cursor)
          .filter((line) => line.startsWith('  '))
          .map((line) => unescapeMarkdown(line.slice(2)))
      : section.slice(cursor);
    while (detail[detail.length - 1] === '') detail.pop();
    const record = legacyRecord(
      dateStamp(heading.date) ?? '',
      heading.range,
      activity.join('\n'),
      detail.join('\n'),
    );
    if (record) records.push(record);
    else invalidCount += 1;
  });
  return {
    format: markdown ? 'legacy-markdown' : 'legacy-text',
    days: buildSummaryDays(records, []),
    invalidCount,
  };
}

const unescapeMarkdown = (value: string) =>
  value.replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1');
const rowText = (value: string, markdown: boolean) =>
  markdown ? unescapeMarkdown(value) : value;

function legacyHtmlData(content: string): ParsedDataFile {
  const document = new DOMParser().parseFromString(content, 'text/html');
  const records: TimeRecord[] = [];
  let invalidCount = 0;
  document.querySelectorAll('.records .record').forEach((card) => {
    const detail = card.querySelector('.detail');
    const date = dateStamp(card.querySelector('.record__date')?.textContent ?? '') ?? '';
    const range = card.querySelector('.record__time')?.textContent ?? '';
    const recipe = legacyRecord(
      date,
      range,
      card.querySelector('.record__activity')?.textContent ?? '',
      !detail ? '' : detail.classList.contains('detail--empty') ? '' : textWithBreaks(detail),
    );
    if (recipe) records.push(recipe);
    else invalidCount += 1;
  });
  return {
    format: 'legacy-html',
    days: buildSummaryDays(records, []),
    invalidCount,
  };
}

export function parseDataFile(rawContent: string): ParsedDataFile {
  const content = rawContent.replace(/^\uFEFF/, '');
  const trimmed = content.trim();
  if (!trimmed) throw new Error('文件内容为空');
  let parsed: ParsedDataFile | null = null;
  if (/^[\[{]/.test(trimmed)) {
    parsed = jsonData(trimmed);
  } else if (/^<!doctype html\b|^<html\b/i.test(trimmed)) {
    parsed = /name="timebook-format"\s+content="daily-summaries"/i.test(trimmed)
      ? htmlData(content)
      : legacyHtmlData(content);
  } else if (/^# 计时本每日总结(?:\r?\n|$)/.test(trimmed)) {
    parsed = markdownData(content);
  } else if (/^# 计时本记录(?:\r?\n|$)/.test(trimmed)) {
    parsed = legacyTextData(content, true);
  } else if (/^计时本每日总结\r?\n=+/.test(trimmed)) {
    parsed = textData(content);
  } else if (/^计时本记录\r?\n=+/.test(trimmed)) {
    parsed = legacyTextData(content, false);
  }
  if (!parsed) throw new Error('不支持此文件格式');
  const hasData = parsed.days.some((day) =>
    day.records.length > 0 || (day.plan?.items.length ?? 0) > 0);
  if (!hasData) {
    throw new Error(parsed.invalidCount
      ? '未找到可导入的有效数据'
      : '文件中没有可导入的数据');
  }
  return parsed;
}

export function mergeImportedData(
  currentRecords: TimeRecord[],
  currentPlans: DailyPlan[],
  importedDays: SummaryDay[],
): MergedImportedData {
  const records = [...currentRecords];
  const recordKeys = new Set(currentRecords.map(recordFingerprint));
  const recordIds = new Set(currentRecords.map((record) => record.id));
  const plansByDate = new Map(currentPlans.map((plan) => [
    plan.date,
    { ...plan, items: [...plan.items] },
  ]));
  const planKeys = new Set(currentPlans.flatMap((plan) =>
    plan.items.map((item) => planFingerprint(plan.date, item))));
  const planIds = new Set(currentPlans.flatMap((plan) =>
    plan.items.map((item) => item.id)));
  let importedPlanCount = 0;
  let importedRecordCount = 0;
  let duplicatePlanCount = 0;
  let duplicateRecordCount = 0;
  const importedAt = new Date().toISOString();

  importedDays.forEach((day) => {
    day.plan?.items.forEach((item) => {
      const key = planFingerprint(day.date, item);
      if (planKeys.has(key)) {
        duplicatePlanCount += 1;
        return;
      }
      let target = plansByDate.get(day.date);
      const isNew = !target;
      if (!target) {
        target = {
          date: day.date,
          items: [],
          updatedAt: day.plan?.updatedAt ?? importedAt,
        };
        plansByDate.set(day.date, target);
      }
      let id = item.id;
      if (!id || planIds.has(id)) {
        const base = `import-plan-${stableHash(key)}`;
        id = base;
        for (let suffix = 2; planIds.has(id); suffix += 1) {
          id = `${base}-${suffix}`;
        }
      }
      target.items.push({ ...item, id });
      if (!isNew) target.updatedAt = importedAt;
      planKeys.add(key);
      planIds.add(id);
      importedPlanCount += 1;
    });

    day.records.forEach((record) => {
      const key = recordFingerprint(record);
      if (recordKeys.has(key)) {
        duplicateRecordCount += 1;
        return;
      }
      let id = record.id;
      if (!id || recordIds.has(id)) {
        const base = `import-${stableHash(key)}`;
        id = base;
        for (let suffix = 2; recordIds.has(id); suffix += 1) {
          id = `${base}-${suffix}`;
        }
      }
      records.push({ ...record, id });
      recordKeys.add(key);
      recordIds.add(id);
      importedRecordCount += 1;
    });
  });

  return {
    records,
    plans: [...plansByDate.values()],
    importedDayCount: importedDays.length,
    importedPlanCount,
    importedRecordCount,
    duplicatePlanCount,
    duplicateRecordCount,
  };
}
