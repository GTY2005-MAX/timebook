import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import Toast from '../components/Toast';
import { useTimebook } from '../context';
import { downloadExport } from '../lib/export';
import type { ExportFormat } from '../lib/export';
import {
  mergeImportedRecords,
  parseRecordsFile,
} from '../lib/import';
import { writeRecords } from '../lib/storage';
import {
  formatDuration,
  formatRecordDate,
  formatRecordTimeRange,
  parseDateTimeLocal,
} from '../lib/time';
import type { TimeRecord } from '../types';

function recordTimestamp(record: TimeRecord): number {
  return parseDateTimeLocal(record.startTime)?.getTime() ?? 0;
}

function importSummary(
  importedCount: number,
  duplicateCount: number,
  invalidCount: number,
): string {
  const skipped: string[] = [];
  if (duplicateCount > 0) skipped.push(`${duplicateCount} 条重复`);
  if (invalidCount > 0) skipped.push(`${invalidCount} 条无效`);
  const skippedText = skipped.length
    ? `，跳过 ${skipped.join('、')}记录`
    : '';

  if (importedCount > 0) {
    return `已导入 ${importedCount} 条记录${skippedText}`;
  }

  if (skipped.length > 0) {
    return `未导入新记录${skippedText}`;
  }

  return '文件中没有可导入的记录';
}

export default function RecordsPage() {
  const { records, setRecords } = useTimebook();
  const [notice, setNotice] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const noticeTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const sortedRecords = useMemo(
    () =>
      [...records].sort(
        (first, second) =>
          recordTimestamp(second) - recordTimestamp(first),
      ),
    [records],
  );

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  function showNotice(message: string, duration = 2_600) {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNotice(message);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice('');
      noticeTimerRef.current = null;
    }, duration);
  }

  function deleteRecord(record: TimeRecord) {
    const date = formatRecordDate(record.startTime);
    const confirmed = window.confirm(
      `确定删除“${date} · ${record.activity}”这条记录吗？`,
    );
    if (!confirmed) return;

    setRecords((current) =>
      current.filter((item) => item.id !== record.id),
    );
  }

  function handleExport(format: ExportFormat, label: string) {
    try {
      downloadExport(format, sortedRecords);
      showNotice(`已生成 ${label} 文件`);
    } catch {
      showNotice('导出失败，请检查浏览器下载权限', 3_200);
    }
  }

  async function handleImportFile(
    event: ChangeEvent<HTMLInputElement>,
  ) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;

    setIsImporting(true);
    try {
      const parsed = parseRecordsFile(await file.text());
      const merged = mergeImportedRecords(records, parsed.records);

      if (merged.importedCount > 0 && !writeRecords(merged.records)) {
        showNotice(
          '导入失败，浏览器存储空间不可用或已满',
          3_400,
        );
        return;
      }

      if (merged.importedCount > 0) {
        setRecords(merged.records);
      }
      showNotice(
        importSummary(
          merged.importedCount,
          merged.duplicateCount,
          parsed.invalidCount,
        ),
        3_400,
      );
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : '导入失败，请检查文件内容',
        3_400,
      );
    } finally {
      setIsImporting(false);
    }
  }

  return (
    <section className="page-content records-page" aria-labelledby="records-title">
      <h1 id="records-title" className="sr-only">
        全部记录
      </h1>

      <div className="export-bar card">
        <div>
          <h2>备份与导入</h2>
          <p>导出全部记录，或导入计时本导出的文件。</p>
        </div>
        <div
          className="export-actions"
          aria-label="导出与导入记录"
        >
          <button
            className="button button--secondary button--small"
            type="button"
            data-export-format="md"
            onClick={() => handleExport('md', 'Markdown')}
          >
            Markdown
          </button>
          <button
            className="button button--secondary button--small"
            type="button"
            data-export-format="txt"
            onClick={() => handleExport('txt', 'Text')}
          >
            Text
          </button>
          <button
            className="button button--secondary button--small"
            type="button"
            data-export-format="html"
            onClick={() => handleExport('html', 'HTML')}
          >
            HTML
          </button>
          <button
            className="button button--secondary button--small"
            type="button"
            data-export-format="json"
            onClick={() => handleExport('json', 'JSON 备份')}
          >
            JSON 备份
          </button>
          <button
            className="button button--secondary button--small record-import-button"
            type="button"
            disabled={isImporting}
            onClick={() => fileInputRef.current?.click()}
          >
            {isImporting ? '导入中…' : '导入记录'}
          </button>
          <input
            ref={fileInputRef}
            className="record-import-input sr-only"
            type="file"
            tabIndex={-1}
            accept=".json,.md,.markdown,.txt,.html,.htm,application/json,text/markdown,text/plain,text/html"
            aria-label="选择要导入的记录文件"
            onChange={handleImportFile}
          />
        </div>
      </div>

      <div className="scroll-box records-scroll-box">
        {sortedRecords.length === 0 ? (
          <div className="empty-state empty-state--roomy">
            <p>还没有记录</p>
            <span>完成一次计时后，记录会出现在这里。</span>
            <Link className="button button--primary" to="/">
              去记录
            </Link>
          </div>
        ) : (
          <div className="record-list">
            {sortedRecords.map((record) => (
              <article className="card record-card" key={record.id}>
                <header className="record-card__header">
                  <div>
                    <p className="record-card__date">
                      {formatRecordDate(record.startTime)}
                    </p>
                    <p className="record-card__time">
                      {formatRecordTimeRange(
                        record.startTime,
                        record.endTime,
                      )}
                    </p>
                  </div>
                  <span className="duration-badge">
                    {formatDuration(record.durationMinutes)}
                  </span>
                </header>

                <h2 className="record-card__activity">{record.activity}</h2>

                <div className="record-card__detail">
                  <h3 className="sr-only">具体怎么做</h3>
                  <p>{record.detail || '（未填写）'}</p>
                </div>

                <footer className="record-card__footer">
                  <button
                    className="button button--danger button--small"
                    type="button"
                    onClick={() => deleteRecord(record)}
                  >
                    删除记录
                  </button>
                </footer>
              </article>
            ))}
          </div>
        )}
      </div>

      {notice && <Toast>{notice}</Toast>}
    </section>
  );
}
