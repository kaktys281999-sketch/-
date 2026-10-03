"use client";

import { useStore } from "@/lib/store";

// Компактный индикатор синхронизации в шапке.
// ↻ идёт · ✓ ок · ! ошибка. Тап — синхронизировать сейчас.
// Без эмодзи: знак набран шрифтом и окрашен ролью, как остальной интерфейс ERG.
export function SyncBadge() {
  const { sync, syncState, pullNow } = useStore();

  // Синхронизация не настроена — ничего не показываем
  if (!sync.url.trim()) return null;

  const { status } = syncState;

  const map = {
    syncing: { icon: "↻", cls: "text-dim", label: "Синхронизация…", spin: true },
    ok: { icon: "✓", cls: "text-accent-text", label: "Синхронизировано", spin: false },
    error: { icon: "!", cls: "badge-amber-strong", label: "Ошибка синхронизации", spin: false },
    idle: { icon: "↻", cls: "text-dim", label: "Синхронизировать", spin: false },
    offline: { icon: "!", cls: "badge-amber-strong", label: "Нет сети", spin: false },
  } as const;

  const s = map[status] ?? map.idle;

  return (
    <button
      type="button"
      onClick={() => void pullNow()}
      title={s.label}
      aria-label={s.label}
      className={`flex h-8 w-8 items-center justify-center rounded-full text-[15px] font-bold active:bg-bg ${s.cls}`}
    >
      <span className={s.spin ? "inline-block animate-spin" : ""}>{s.icon}</span>
    </button>
  );
}
