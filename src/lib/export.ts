import type { TimeRecord } from '../types';
import {
  formatDuration,
  formatExportedAt,
  formatRecordDate,
  formatRecordTimeRange,
  toDateStamp,
} from './time';

export const BACKUP_SCHEMA = 'timebook.records';
export const BACKUP_VERSION = 1;

export type ExportFormat = 'md' | 'txt' | 'html' | 'json';

export interface RecordsBackup {
  schema: typeof BACKUP_SCHEMA;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  records: TimeRecord[];
}

interface ExportFile {
  content: string;
  filename: string;
  mimeType: string;
}

function escapeMarkdown(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+\-.!|>]/g, '\\$&');
}

function indentMarkdownLines(value: string): string {
  const text = value.trim();
  if (!text) return '  （未填写）';

  return text
    .split(/\r?\n/)
    .map((line) => `  ${escapeMarkdown(line)}`)
    .join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function detailHtml(value: string): string {
  const text = value.trim();
  if (!text) return '<p class="detail detail--empty">（未填写）</p>';

  const lines = text
    .split(/\r?\n/)
    .map((line) => escapeHtml(line))
    .join('<br>');

  return `<p class="detail">${lines}</p>`;
}

export function buildMarkdown(records: TimeRecord[], exportedAt: Date): string {
  const header = [
    '# 计时本记录',
    '',
    `导出时间：${formatExportedAt(exportedAt)}`,
    `记录数量：${records.length}`,
  ];

  if (records.length === 0) {
    return [...header, '', '还没有记录。', ''].join('\n');
  }

  const sections = records.map((record, index) => {
    const date = formatRecordDate(record.startTime);
    const timeRange = formatRecordTimeRange(record.startTime, record.endTime);
    const detail = indentMarkdownLines(record.detail);

    return [
      `## ${index + 1}. ${escapeMarkdown(date)} ${timeRange}`,
      '',
      `- 事项：${escapeMarkdown(record.activity)}`,
      `- 时长：${formatDuration(record.durationMinutes)}`,
      '- 具体做法：',
      '',
      detail,
    ].join('\n');
  });

  return `${[...header, '', ...sections.flatMap((section) => [section, '']), ''].join('\n').trimEnd()}\n`;
}

export function buildText(records: TimeRecord[], exportedAt: Date): string {
  const header = [
    '计时本记录',
    '==========',
    `导出时间：${formatExportedAt(exportedAt)}`,
    `记录数量：${records.length}`,
  ];

  if (records.length === 0) {
    return [...header, '', '还没有记录。', ''].join('\n');
  }

  const divider = '----------------------------------------';
  const sections = records.map((record, index) => {
    const date = formatRecordDate(record.startTime);
    const timeRange = formatRecordTimeRange(record.startTime, record.endTime);
    const detail = record.detail.trim() || '（未填写）';

    return [
      `[${index + 1}] ${date} ${timeRange}`,
      `事项：${record.activity}`,
      `时长：${formatDuration(record.durationMinutes)}`,
      '具体做法：',
      detail,
    ].join('\n');
  });

  return `${[...header, '', sections.join(`\n${divider}\n\n`), ''].join('\n')}`;
}

export function buildHtml(records: TimeRecord[], exportedAt: Date): string {
  const cards = records.length
    ? records
        .map((record) => {
          const date = escapeHtml(formatRecordDate(record.startTime));
          const timeRange = escapeHtml(
            formatRecordTimeRange(record.startTime, record.endTime),
          );
          const activity = escapeHtml(record.activity);
          const duration = escapeHtml(formatDuration(record.durationMinutes));

          return `      <article class="record">
        <header class="record__header">
          <div>
            <p class="record__date">${date}</p>
            <p class="record__time">${timeRange}</p>
          </div>
          <span class="record__duration">${duration}</span>
        </header>
        <h2 class="record__activity">${activity}</h2>
        <div class="record__detail">
          <h3>具体做法</h3>
          ${detailHtml(record.detail)}
        </div>
      </article>`;
        })
        .join('\n')
    : '      <p class="empty">还没有记录。</p>';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>计时本记录</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #fbf8f3;
      --surface: #ffffff;
      --text: #211e1a;
      --muted: #6e665c;
      --line: #e8e0d5;
      --accent: #a65a3a;
      --accent-soft: #f5e9e1;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      line-height: 1.65;
    }
    main { width: min(100% - 32px, 760px); margin: 0 auto; padding: 48px 0 64px; }
    .eyebrow { margin: 0 0 6px; color: var(--accent); font-size: 13px; font-weight: 700; letter-spacing: .12em; }
    h1 { margin: 0; font-size: clamp(28px, 6vw, 38px); line-height: 1.2; letter-spacing: -.02em; }
    .meta { margin: 10px 0 28px; color: var(--muted); font-size: 14px; }
    .records { display: grid; gap: 16px; }
    .record {
      padding: 22px;
      border: 1px solid var(--line);
      border-radius: 12px;
      background: var(--surface);
      break-inside: avoid;
    }
    .record__header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
    .record__date, .record__time { margin: 0; }
    .record__date { font-size: 14px; font-weight: 650; }
    .record__time { margin-top: 2px; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
    .record__duration {
      flex: 0 0 auto;
      padding: 5px 10px;
      border-radius: 999px;
      background: var(--accent-soft);
      color: var(--accent);
      font-size: 13px;
      font-weight: 700;
    }
    .record__activity { margin: 20px 0 16px; font-size: 20px; line-height: 1.4; }
    .record__detail { padding-top: 15px; border-top: 1px solid var(--line); }
    .record__detail h3 { margin: 0 0 7px; color: var(--muted); font-size: 12px; letter-spacing: .06em; }
    .detail { margin: 0; color: #4d463f; font-size: 15px; overflow-wrap: anywhere; }
    .detail--empty, .empty { color: var(--muted); }
    .empty { padding: 40px 20px; border: 1px dashed var(--line); border-radius: 12px; text-align: center; }
    @media print {
      body { background: #fff; }
      main { width: 100%; padding: 0; }
      .record { box-shadow: none; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="eyebrow">时间记录</p>
      <h1>计时本记录</h1>
      <p class="meta">导出时间：${escapeHtml(formatExportedAt(exportedAt))} · 共 ${records.length} 条</p>
    </header>
    <section class="records" aria-label="时间记录">
${cards}
    </section>
  </main>
</body>
</html>
`;
}

export function buildJsonBackup(
  records: TimeRecord[],
  exportedAt: Date,
): string {
  const backup: RecordsBackup = {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    exportedAt: exportedAt.toISOString(),
    records,
  };

  return `${JSON.stringify(backup, null, 2)}\n`;
}

export function createExportFile(
  format: ExportFormat,
  records: TimeRecord[],
  exportedAt = new Date(),
): ExportFile {
  const dateStamp = toDateStamp(exportedAt);

  if (format === 'md') {
    return {
      content: buildMarkdown(records, exportedAt),
      filename: `timebook-records-${dateStamp}.md`,
      mimeType: 'text/markdown;charset=utf-8',
    };
  }

  if (format === 'txt') {
    return {
      content: buildText(records, exportedAt),
      filename: `timebook-records-${dateStamp}.txt`,
      mimeType: 'text/plain;charset=utf-8',
    };
  }

  if (format === 'html') {
    return {
      content: buildHtml(records, exportedAt),
      filename: `timebook-records-${dateStamp}.html`,
      mimeType: 'text/html;charset=utf-8',
    };
  }

  return {
    content: buildJsonBackup(records, exportedAt),
    filename: `timebook-backup-${dateStamp}.json`,
    mimeType: 'application/json;charset=utf-8',
  };
}

export function downloadExport(
  format: ExportFormat,
  records: TimeRecord[],
): void {
  const file = createExportFile(format, records);
  const blob = new Blob([file.content], { type: file.mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');

  anchor.href = url;
  anchor.download = file.filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
