import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTimebook } from '../context';
import { downloadExport } from '../lib/export';
import type { ExportFormat } from '../lib/export';
import {
  mergeImportedRecords,
  parseRecordsFile,
} from '../lib/import';
import { writeRecords } from '../lib/storage';
import { parseDateTimeLocal } from '../lib/time';
import Toast from './Toast';

function recordTimestamp(startTime: string): number {
  return parseDateTimeLocal(startTime)?.getTime() ?? 0;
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

const EXPORT_BUTTONS: Array<{ format: ExportFormat; label: string }> = [
  { format: 'md', label: 'Markdown' },
  { format: 'txt', label: 'Text' },
  { format: 'html', label: 'HTML' },
  { format: 'json', label: 'JSON' },
];

export default function RecordTransferControl() {
  const { records, setRecords } = useTimebook();
  const [isOpen, setIsOpen] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const dialogTitleId = useId();
  const exportTitleId = useId();
  const importTitleId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstExportRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const sortedRecords = useMemo(
    () =>
      [...records].sort(
        (first, second) =>
          recordTimestamp(second.startTime) -
          recordTimestamp(first.startTime),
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

  useEffect(() => {
    if (!isOpen) return;

    const appRoot = document.getElementById('root');
    if (appRoot) appRoot.inert = true;
    firstExportRef.current?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDialog();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;

      const focusable = [
        ...panelRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled):not([tabindex="-1"])',
        ),
      ];
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (!panelRef.current.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (appRoot) appRoot.inert = false;
    };
  }, [isOpen]);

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

  function closeDialog() {
    setIsOpen(false);
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }

  function openDialog() {
    setIsOpen(true);
  }

  function handleExport(format: ExportFormat, label: string) {
    try {
      downloadExport(format, sortedRecords);
      closeDialog();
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
      closeDialog();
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
    <>
      <button
        ref={triggerRef}
        className="record-transfer-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={openDialog}
      >
        导入与导出
      </button>

      {isOpen &&
        createPortal(
          <div className="record-transfer-layer">
            <div
              className="record-transfer-backdrop"
              aria-hidden="true"
              onClick={closeDialog}
            />
            <section
              ref={panelRef}
              className="record-transfer-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby={dialogTitleId}
            >
              <div className="record-transfer-dialog__header">
                <h2 id={dialogTitleId}>导入与导出</h2>
                <button
                  className="record-transfer-dialog__close"
                  type="button"
                  aria-label="关闭"
                  onClick={closeDialog}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>

              <section
                className="record-transfer-section"
                aria-labelledby={exportTitleId}
              >
                <h3 id={exportTitleId}>选择输出格式</h3>
                <div className="record-transfer-formats">
                  {EXPORT_BUTTONS.map((item, index) => (
                    <button
                      key={item.format}
                      ref={index === 0 ? firstExportRef : undefined}
                      className="button button--secondary record-transfer-format"
                      type="button"
                      data-export-format={item.format}
                      onClick={() =>
                        handleExport(item.format, item.label)
                      }
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </section>

              <section
                className="record-transfer-section record-transfer-section--import"
                aria-labelledby={importTitleId}
              >
                <h3 id={importTitleId}>导入</h3>
                <button
                  className="button button--primary record-import-button"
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
              </section>
            </section>
          </div>,
          document.body,
        )}

      {notice && <Toast>{notice}</Toast>}
    </>
  );
}
