import { Link } from 'react-router-dom';
import { Button } from '../components/Button';
import { useTimebook } from '../context';
import {
  formatDuration, formatRecordDate, formatRecordTimeRange, parseDateTimeLocal,
} from '../lib/time';
import type { TimeRecord } from '../types';

export default function RecordsPage() {
  const { records, setRecords } = useTimebook();
  const sorted = [...records].sort((a, b) =>
    (parseDateTimeLocal(b.startTime)?.getTime() ?? 0) -
    (parseDateTimeLocal(a.startTime)?.getTime() ?? 0));
  function remove(record: TimeRecord) {
    if (confirm(
      `确定删除“${formatRecordDate(record.startTime)} · ${record.activity}”这条记录吗？`,
    )) setRecords((current) => current.filter((item) => item.id !== record.id));
  }

  return (
    <section className="page-content records-page" aria-labelledby="records-title">
      <h1 id="records-title" className="sr-only">全部记录</h1>
      <div className="scroll-box records-scroll-box">
        {!sorted.length ? (
          <div className="empty-state empty-state--roomy">
            <p>还没有记录</p>
            <span>完成一次计时后，记录会出现在这里。</span>
            <Link className="button button--primary" to="/">去记录</Link>
          </div>
        ) : (
          <div className="record-list">
            {sorted.map((record) => (
              <article className="card record-card" key={record.id}>
                <header className="record-card__header">
                  <div>
                    <p className="record-card__date">{formatRecordDate(record.startTime)}</p>
                    <p className="record-card__time">
                      {formatRecordTimeRange(record.startTime, record.endTime)}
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
                  <Button
                    tone="danger"
                    small
                    onClick={() => remove(record)}
                  >
                    删除记录
                  </Button>
                </footer>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
