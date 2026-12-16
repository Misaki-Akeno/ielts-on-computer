"use client";

import { useEffect, useRef } from "react";

export function Modal({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={onClose}
      className="m-auto w-[36rem] max-w-[94vw] bg-transparent text-inherit backdrop:bg-black/50"
    >
      <div className="flex max-h-[86dvh] w-full max-w-xl flex-col rounded-lg border border-[var(--border-strong)] bg-[var(--bg-raised)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <h2 className="text-lg font-bold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded px-2 py-1 text-xl leading-none"
          >
            ×
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex justify-end gap-3 border-t border-[var(--border)] px-5 py-3.5">{footer}</div>
        )}
      </div>
    </dialog>
  );
}
