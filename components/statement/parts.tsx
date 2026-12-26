"use client";

import { Account, AppState } from "@/lib/types";
import { categoryShort } from "@/lib/categoryStyle";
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

export interface Look {
  text: string;
}

// Куда попадёт строка, словами
export function targetLook(t: Target, state: AppState, credits: NewCredit[] = []): Look {
  if (t.kind === "op") {
    return { text: categoryShort(t.category) };
  }
  if (t.kind === "transfer" || t.kind === "join") {
    return { text: state.accounts.find((a) => a.id === t.otherId)?.name ?? "Перевод" };
  }
  if (t.kind === "sub") {
    const rule = (state.recurring ?? []).find((r) => r.id === t.ruleId);
    return { text: rule?.title || "Подписка" };
  }
  if (t.kind === "credit") return { text: creditName(t.creditId, state, credits) };
  if (t.kind === "debt") return { text: `${DEBT_TEXT[t.act]}, ${t.person}` };
  return { text: "Не учитывать" };
}

export function creditName(id: string, state: AppState, credits: NewCredit[] = []): string {
  return state.credits.find((c) => c.id === id)?.name ?? credits.find((c) => c.id === id)?.name ?? "Кредит";
}

export function TargetTag({ look, muted }: { look: Look; muted?: boolean }) {
  return (
    <span
      className={muted ? "badge badge-neutral max-w-[54%] shrink-0" : "cat-tag max-w-[54%] shrink-0"}
    >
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
    <div className="border-t border-line pt-2">
      <div className="truncate text-[13px] text-dim">{label}</div>
      <div className="mt-0.5 truncate text-[17px] font-extrabold tracking-[-0.02em]">{value}</div>
    </div>
  );
}

export const accountName = (accounts: Account[], id: string) => accounts.find((a) => a.id === id)?.name ?? "Счёт";
