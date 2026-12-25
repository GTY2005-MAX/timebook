import type { DailyPlan, PlanItem, TimeRecord } from '../types';
import { buildSummaryDays } from './summaries';
import type { SummaryDay } from './summaries';
import {
  calculateClockDurationMinutes,
  formatDateValue,
  formatDuration,
  formatExportedAt,
  formatRecordTimeRange,
  toDateStamp,
} from './time';

export const BACKUP_SCHEMA = 'timebook.daily-summaries';
export const BACKUP_VERSION = 1;
export type ExportFormat = 'md' | 'txt' | 'html' | 'json';

export interface DailySummariesBackup {
  schema: typeof BACKUP_SCHEMA;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  days: Array<{
    date: string;
    plan: { updatedAt: string; items: PlanItem[] } | null;
    records: TimeRecord[];
  }>;
}

interface ExportRow {
  range: string;
  duration: string;
  activity: string;
  detail: string;
}

const dateLabel = (date: string) =>
  date === 'invalid' ? '日期无效' : formatDateValue(date);
const planRange = (item: PlanItem) => `${item.startTime}-${item.endTime}`;
const planDuration = (item: PlanItem) => formatDuration(
  calculateClockDurationMinutes(item.startTime, item.endTime) ?? 0,
);
const planRows = (day: SummaryDay): ExportRow[] => day.plan?.items.map((item) => ({
  range: planRange(item),
  duration: planDuration(item),
  activity: item.activity,
  detail: item.detail,
})) ?? [];
const recordRows = (day: SummaryDay): ExportRow[] => day.records.map((record) => ({
  range: formatRecordTimeRange(record.startTime, record.endTime),
  duration: formatDuration(record.durationMinutes),
  activity: record.activity,
  detail: record.detail,
}));
const counts = (days: SummaryDay[]) => ({
  plans: days.reduce((total, day) => total + (day.plan?.items.length ?? 0), 0),
  records: days.reduce((total, day) => total + day.records.length, 0),
});

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;');
const htmlText = (value: string) => escapeHtml(value).replace(/\r?\n/g, '<br>');
const htmlDetail = (value: string) =>
  value.trim() ? htmlText(value.trim()) : '（未填写）';
const markdownText = (value: string) => value
  .replace(/\\/g, '\\\\')
  .replace(/\|/g, '\\|')
  .replace(/\r?\n/g, '<br>');
const markdownCell = (value: string) =>
  markdownText(value.trim() || '（未填写）');

const markdownTable = (rows: ExportRow[]) => [
  '| 起止时间 | 时长 | 事项 | 具体做法 |',
  '| --- | --- | --- | --- |',
  ...rows.map((row) => `| ${row.range} | ${row.duration} | ${
    markdownCell(row.activity)
  } | ${markdownCell(row.detail)} |`),
].join('\n');

export function buildMarkdown(
  records: TimeRecord[],
  plans: DailyPlan[],
  exportedAt: Date,
) {
  const days = buildSummaryDays(records, plans);
  const total = counts(days);
  const lines = [
    '# 计时本每日总结',
    '',
    `导出时间：${formatExportedAt(exportedAt)}`,
    `总结表数量：${days.length} · 计划：${total.plans}项 · 记录：${total.records}条`,
  ];
  if (!days.length) return [...lines, '', '还没有计划或记录。', ''].join('\n');
  days.forEach((day) => {
    lines.push(
      '',
      `## ${day.date}`,
      `日期：${dateLabel(day.date)}`,
      '',
      '### 计划事项',
      markdownTable(planRows(day)),
      '',
      '### 实际记录',
      markdownTable(recordRows(day)),
    );
  });
  return `${lines.join('\n')}\n`;
}

const textRow = (row: ExportRow) => [
  row.range,
  row.duration,
  markdownCell(row.activity),
  markdownCell(row.detail),
].join(' | ');

export function buildText(
  records: TimeRecord[],
  plans: DailyPlan[],
  exportedAt: Date,
) {
  const days = buildSummaryDays(records, plans);
  const total = counts(days);
  const lines = [
    '计时本每日总结',
    '==============',
    `导出时间：${formatExportedAt(exportedAt)}`,
    `总结表数量：${days.length} · 计划：${total.plans}项 · 记录：${total.records}条`,
  ];
  if (!days.length) return [...lines, '', '还没有计划或记录。', ''].join('\n');
  days.forEach((day) => {
    const plansText = planRows(day);
    const recordsText = recordRows(day);
    lines.push(
      '',
      `[${day.date}]`,
      `日期：${dateLabel(day.date)}`,
      '',
      '计划事项',
      ...(plansText.length ? plansText.map(textRow) : ['（无）']),
      '',
      '实际记录',
      ...(recordsText.length ? recordsText.map(textRow) : ['（无）']),
    );
  });
  return `${lines.join('\n')}\n`;
}

const htmlRows = (rows: ExportRow[]) => rows.length
  ? rows.map((row) => `<tr data-entry-row="true"><td class="time">${
      escapeHtml(row.range)
    }<span class="duration">${escapeHtml(row.duration)}</span></td><td><strong>${
      escapeHtml(row.activity)
    }</strong><p>${htmlDetail(row.detail)}</p></td></tr>`).join('')
  : '<tr class="empty"><td colspan="2">（无）</td></tr>';

export function buildHtml(
  records: TimeRecord[],
  plans: DailyPlan[],
  exportedAt: Date,
) {
  const days = buildSummaryDays(records, plans);
  const total = counts(days);
  const sections = days.map((day) => `<section class="day" data-date="${
    escapeHtml(day.date)
  }"><h2>${escapeHtml(dateLabel(day.date))}</h2><h3>计划事项</h3><table class="summary-table summary-table--plan"><thead><tr><th>起止时间</th><th>事项与具体做法</th></tr></thead><tbody>${
    htmlRows(planRows(day))
  }</tbody></table><h3>实际记录</h3><table class="summary-table summary-table--record"><thead><tr><th>起止时间</th><th>事项与具体做法</th></tr></thead><tbody>${
    htmlRows(recordRows(day))
  }</tbody></table></section>`).join('\n');
  const body = days.length ? sections : '<p class="empty">还没有计划或记录。</p>';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="timebook-format" content="daily-summaries"><title>计时本每日总结</title><style>:root{color-scheme:light;--bg: #fbf8f3;--surface:#fff;--text:#211e1a;--muted:#6e665c;--line:#e8e0d5;--accent: #a65a3a;--soft:#f5e9e1}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;line-height:1.65}main{width:min(100% - 32px,760px);margin:auto;padding:48px 0 64px}.eyebrow{margin:0 0 6px;color:var(--accent);font-size:13px;font-weight:700;letter-spacing:.12em}h1{margin:0;font-size:clamp(28px,6vw,38px);line-height:1.2}.meta{margin:10px 0 28px;color:var(--muted);font-size:14px}.day{margin-top:22px;padding:22px;border:1px solid var(--line);border-radius:12px;background:var(--surface);break-inside:avoid}.day h2{margin:0 0 18px;font-size:21px}.day h3{margin:18px 0 8px;color:var(--muted);font-size:13px}.summary-table{width:100%;border-collapse:collapse;table-layout:fixed}.summary-table th{padding:8px;border:1px solid var(--line);background:var(--soft);text-align:left;font-size:12px}.summary-table td{padding:10px;border:1px solid var(--line);vertical-align:top}.summary-table th:first-child,.summary-table td:first-child{width:135px}.time{color:var(--accent);font-weight:700;font-variant-numeric:tabular-nums}.duration{display:block;color:#8a6a16;font-size:12px}.summary-table strong{display:block;font-size:15px}.summary-table p{margin:4px 0 0;color:var(--muted);font-size:13px;white-space:normal}.empty{padding:40px 20px;border:1px dashed var(--line);border-radius:12px;text-align:center;color:var(--muted)}@media print{body{background:#fff}main{width:100%;padding:0}}</style></head><body><main><header><p class="eyebrow">时间记录</p><h1>计时本每日总结</h1><p class="meta">导出时间：${
    escapeHtml(formatExportedAt(exportedAt))
  } · 共 ${days.length} 份日表 · ${total.plans} 项计划 · ${total.records} 条记录</p></header>${body}</main></body></html>\n`;
}

export function buildJsonBackup(
  records: TimeRecord[],
  plans: DailyPlan[],
  exportedAt: Date,
) {
  const backup: DailySummariesBackup = {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    exportedAt: exportedAt.toISOString(),
    days: buildSummaryDays(records, plans).map((day) => ({
      date: day.date,
      plan: day.plan
        ? { updatedAt: day.plan.updatedAt, items: day.plan.items }
        : null,
      records: day.records,
    })),
  };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

export function createExportFile(
  format: ExportFormat,
  records: TimeRecord[],
  plans: DailyPlan[],
  exportedAt = new Date(),
) {
  const builders = {
    md: [buildMarkdown, 'md', 'timebook-summary', 'text/markdown'],
    txt: [buildText, 'txt', 'timebook-summary', 'text/plain'],
    html: [buildHtml, 'html', 'timebook-summary', 'text/html'],
    json: [buildJsonBackup, 'json', 'timebook-daily-summaries', 'application/json'],
  } as const;
  const [build, extension, name, type] = builders[format];
  return {
    content: build(records, plans, exportedAt),
    filename: `${name}-${toDateStamp(exportedAt)}.${extension}`,
    mimeType: `${type};charset=utf-8`,
  };
}

export function downloadExport(
  format: ExportFormat,
  records: TimeRecord[],
  plans: DailyPlan[],
) {
  const file = createExportFile(format, records, plans);
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mimeType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.filename;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
