import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTimebook } from '../context';
import { downloadExport } from '../lib/export';
import type { ExportFormat } from '../lib/export';
import { mergeImportedData, parseDataFile } from '../lib/import';
import { writePlans, writeRecords } from '../lib/storage';
import { Button } from './Button';
import Toast from './Toast';
import { useDialogFocus } from './useDialogFocus';

const formats: Array<[ExportFormat, string]> = [
  ['md', 'Markdown'], ['txt', 'Text'], ['html', 'HTML'], ['json', 'JSON'],
];

export default function RecordTransferControl() {
  const { records, setRecords, plans, setPlans } = useTimebook();
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);
  useDialogFocus(panel, first, close, open);

  function tell(message: string, duration = 2_600) {
    if (timer.current !== null) clearTimeout(timer.current);
    setNotice(message);
    timer.current = setTimeout(() => {
      setNotice('');
      timer.current = null;
    }, duration);
  }

  function close() {
    setOpen(false);
    setTimeout(() => trigger.current?.focus(), 0);
  }

  function output(format: ExportFormat, label: string) {
    try {
      downloadExport(format, records, plans);
      close();
      tell(`已生成 ${label} 文件`);
    } catch {
      tell('导出失败，请检查浏览器下载权限', 3_200);
    }
  }

  async function input(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!picked) return;
    setImporting(true);
    try {
      const parsed = parseDataFile(await picked.text());
      const merged = mergeImportedData(records, plans, parsed.days);
      const recordsChanged = merged.importedRecordCount > 0;
      const plansChanged = merged.importedPlanCount > 0;
      if (recordsChanged && !writeRecords(merged.records)) {
        tell('导入失败，浏览器存储空间不可用或已满', 3_400);
        return;
      }
      if (plansChanged && !writePlans(merged.plans)) {
        if (recordsChanged) writeRecords(records);
        tell('导入失败，浏览器存储空间不可用或已满', 3_400);
        return;
      }
      if (recordsChanged) setRecords(merged.records);
      if (plansChanged) setPlans(merged.plans);
      close();
      const skipped = [
        merged.duplicatePlanCount ? `${merged.duplicatePlanCount} 项重复计划` : '',
        merged.duplicateRecordCount ? `${merged.duplicateRecordCount} 条重复记录` : '',
        parsed.invalidCount ? `${parsed.invalidCount} 项无效` : '',
      ].filter(Boolean);
      const suffix = skipped.length ? `，跳过 ${skipped.join('、')}` : '';
      const imported = merged.importedPlanCount + merged.importedRecordCount;
      tell(imported
        ? `已导入 ${merged.importedDayCount} 份日表，${merged.importedPlanCount}项计划、${merged.importedRecordCount}条记录${suffix}`
        : skipped.length
          ? `未导入新数据${suffix}`
          : '文件中没有可导入的数据', 3_400);
    } catch (error) {
      tell(error instanceof Error ? error.message : '导入失败，请检查文件内容', 3_400);
    } finally {
      setImporting(false);
    }
  }

  return (
    <>
      <button
        ref={trigger}
        className="record-transfer-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        导入与导出
      </button>
      {open && createPortal(
        <div className="record-transfer-layer">
          <div className="record-transfer-backdrop" aria-hidden="true" onClick={close} />
          <section
            ref={panel}
            className="record-transfer-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="导入与导出"
          >
            <div className="record-transfer-dialog__header">
              <button
                className="record-transfer-dialog__close"
                type="button"
                aria-label="关闭"
                onClick={close}
              >
                <span aria-hidden="true">×</span>
              </button>
            </div>
            <section className="record-transfer-section" aria-label="导出">
              <div className="record-transfer-formats">
                {formats.map(([format, label], index) => (
                  <Button
                    key={format}
                    ref={index ? undefined : first}
                    tone="secondary"
                    className="record-transfer-format"
                    data-export-format={format}
                    onClick={() => output(format, label)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </section>
            <section
              className="record-transfer-section record-transfer-section--import"
              aria-label="导入"
            >
              <Button
                tone="primary"
                className="record-import-button"
                disabled={importing}
                onClick={() => file.current?.click()}
              >
                {importing ? '导入中…' : '导入数据'}
              </Button>
              <input
                ref={file}
                className="record-import-input sr-only"
                type="file"
                tabIndex={-1}
                accept=".json,.md,.markdown,.txt,.html,.htm,application/json,text/markdown,text/plain,text/html"
                aria-label="选择要导入的数据文件"
                onChange={input}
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
