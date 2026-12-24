import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

interface ToastProps {
  children: ReactNode;
}

export default function Toast({ children }: ToastProps) {
  return createPortal(
    <div className="toast" role="status" aria-live="polite">
      {children}
    </div>,
    document.body,
  );
}
