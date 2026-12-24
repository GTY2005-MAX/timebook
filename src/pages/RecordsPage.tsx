import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import Toast from '../components/Toast';
import { useTimebook } from '../context';
import { downloadExport } from '../lib/export';
import type { ExportFormat } from '../lib/export';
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

export default function RecordsPage() {
  const { records, setRecords } = useTimebook();
  const [exportNotice, setExportNotice] = useState('');

  const sortedRecords = useMemo(
    () =>
      [...records].sort(
        (first, second) =>
          recordTimestamp(second) - recordTimestamp(first),
      ),
    [records],
  );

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
      setExportNotice(`已生成${label}文件`);
      window.setTimeout(() => setExportNotice(''), 2_400);
    } catch {
      setExportNotice('导出失败，请检查浏览器下载权限');
    }
  }

  return (
    <section className="page-content records-page" aria-labelledby="records-title">
      <h1 id="records-title" className="sr-only">
        全部记录
      </h1>

      <div className="export-bar card">
        <div>
          <h2>导出全部记录</h2>
          <p>文件包含当前列表中的全部内容，可离线保存。</p>
        </div>
        <div className="export-actions" aria-label="导出格式">
          <button
            className="button button--secondary button--small"
            type="button"
            onClick={() => handleExport('md', ' Markdown ')}
          >
            Markdown
          </button>
          <button
            className="button button--secondary button--small"
            type="button"
            onClick={() => handleExport('txt', ' Text ')}
          >
            Text
          </button>
          <button
            className="button button--secondary button--small"
            type="button"
            onClick={() => handleExport('html', ' HTML ')}
          >
            HTML
          </button>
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

      {exportNotice && <Toast>{exportNotice}</Toast>}
    </section>
  );
}
