import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';
import { useDialogFocus } from './useDialogFocus';

export default function ConfirmDialog({
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: {
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useDialogFocus(panel, cancel, onCancel);

  return createPortal(
    <div className="confirm-dialog-layer">
      <div className="confirm-dialog-backdrop" aria-hidden="true" onClick={onCancel} />
      <section
        ref={panel}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        <p id={id}>{message}</p>
        <div className="confirm-dialog__actions">
          <Button ref={cancel} tone="ghost" onClick={onCancel}>{cancelLabel}</Button>
          <Button tone="danger" className="confirm-dialog__confirm" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
