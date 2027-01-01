import React from 'react';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';

export interface ToastMessage {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export interface ToastProps {
  toast: ToastMessage | null;
}

export const Toast: React.FC<ToastProps> = ({ toast }) => {
  if (!toast) return null;

  return (
    <div className={`toast-banner is-${toast.kind}`} role="status" aria-live="polite">
      {toast.kind === 'error' ? (
        <AlertCircle size={15} />
      ) : toast.kind === 'success' ? (
        <CheckCircle2 size={15} />
      ) : (
        <Info size={15} />
      )}
      <span>{toast.text}</span>
    </div>
  );
};
