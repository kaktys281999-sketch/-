"use client";

// Снэкбар с действием «Отменить». Появляется снизу над навигацией.
export function UndoToast({
  message,
  actionLabel = "Отменить",
  onAction,
  onClose,
}: {
  message: string;
  actionLabel?: string;
  onAction: () => void;
  onClose: () => void;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-30 flex justify-center px-4">
      <div className="toast animate-fadein pointer-events-auto flex max-w-md items-center gap-3 rounded-card px-4 py-3 text-sm">
        <span className="flex-1">{message}</span>
        <button
          type="button"
          onClick={onAction}
          className="toast-action font-semibold"
        >
          {actionLabel}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть"
          className="toast-close px-1 text-[20px] leading-none"
        >
          ×
        </button>
      </div>
    </div>
  );
}
