"use client";

import { Account, AppState } from "@/lib/types";
import { categoryShort, categoryStyle } from "@/lib/categoryStyle";
import { formatDateShort, formatMoney, plural } from "@/lib/format";
import { DebtAct, NewCredit, Target } from "@/lib/statement/plan";

// Мелкие общие части окна «Выписки банков»

const OPS: [string, string, string] = ["операция", "операции", "операций"];
export const ops = (n: number) => `${n} ${plural(n, OPS)}`;
export const rub = (kop: number) => formatMoney(Math.abs(kop) / 100);

export function periodText(from: string, to: string): string {
  if (from === to) return formatDateShort(from);
  if (from.slice(0, 7) === to.slice(0, 7)) return `с ${Number(from.slice(8))} по ${formatDateShort(to)}`;
  return `с ${formatDateShort(from)} по ${formatDateShort(to)}`;
}

export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const DEBT_TEXT: Record<DebtAct, string> = {
  lend: "Дал в долг",
  back: "Вернули долг",
  borrow: "Занял",
  repay: "Вернул долг",
};
const DEBT_LOOK: Record<DebtAct, { emoji: string; color: string }> = {
  lend: { emoji: "🫱", color: "#F57171" },
  back: { emoji: "💸", color: "#59CC33" },
  borrow: { emoji: "🫴", color: "#E1B321" },
  repay: { emoji: "🤝", color: "#E1B321" },
};

export interface Look {
  text: string;
  emoji: string;
  color: string;
}

// Куда попадёт строка: подпись, эмодзи и цвет
export function targetLook(t: Target, state: AppState, credits: NewCredit[] = []): Look {
  if (t.kind === "op") {
    const cs = categoryStyle(t.category, t.type);
    return { text: categoryShort(t.category), emoji: cs.emoji, color: cs.color };
  }
  if (t.kind === "transfer" || t.kind === "join") {
    const cs = categoryStyle("", "transfer");
    return { text: state.accounts.find((a) => a.id === t.otherId)?.name ?? "Перевод", emoji: cs.emoji, color: cs.color };
  }
  if (t.kind === "sub") {
    const rule = (state.recurring ?? []).find((r) => r.id === t.ruleId);
    return { text: rule?.title || "Подписка", emoji: "📱", color: "#32AFD1" };
  }
  if (t.kind === "credit") return { text: creditName(t.creditId, state, credits), emoji: "🏦", color: "#E1B321" };
  if (t.kind === "debt") return { text: `${DEBT_TEXT[t.act]}, ${t.person}`, ...DEBT_LOOK[t.act] };
  return { text: "Не учитывать", emoji: "✕", color: "#8E9BB4" };
}

export function creditName(id: string, state: AppState, credits: NewCredit[] = []): string {
  return state.credits.find((c) => c.id === id)?.name ?? credits.find((c) => c.id === id)?.name ?? "Кредит";
}

export function TargetTag({ look, muted }: { look: Look; muted?: boolean }) {
  return (
    <span
      className={muted ? "badge badge-neutral max-w-[54%] shrink-0" : "cat-tag max-w-[54%] shrink-0"}
      style={{ ["--cat" as string]: look.color }}
    >
      <span aria-hidden className="mr-1">
        {look.emoji}
      </span>
      <span className="truncate">{look.text}</span>
    </span>
  );
}

export function sameTarget(a: Target | null, b: Target): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "op" && b.kind === "op") return a.type === b.type && a.category === b.category;
  if (a.kind === "transfer" && b.kind === "transfer") return a.otherId === b.otherId;
  if (a.kind === "credit" && b.kind === "credit") return a.creditId === b.creditId;
  if (a.kind === "debt" && b.kind === "debt") return a.act === b.act && a.person === b.person;
  if (a.kind === "sub" && b.kind === "sub") return a.ruleId === b.ruleId;
  return true;
}

export function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card bg-inset px-2.5 py-2.5">
      <div className="truncate text-[12px] text-dim">{label}</div>
      <div className="num mt-0.5 truncate text-[15px]">{value}</div>
    </div>
  );
}

export const accountName = (accounts: Account[], id: string) => accounts.find((a) => a.id === id)?.name ?? "Счёт";
