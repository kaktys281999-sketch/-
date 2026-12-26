"use client";

import { useState } from "react";
import { useStore } from "@/lib/store";
import { Operation, Template } from "@/lib/types";
import { OperationForm } from "./OperationForm";
import { Card } from "./ui";
import { formatMoney, monthKeyFromISO } from "@/lib/format";

export function AddOperation({
  onShowMonth,
  initialPrefill,
}: {
  onShowMonth?: (monthKey: string) => void;
  // черновик, с которым открыть форму (перевод со счёта со «Сводки»)
  initialPrefill?: Partial<Omit<Operation, "id">>;
}) {
  const { state, addOperation, addTemplate, deleteTemplate } = useStore();
  // дата последней добавленной операции — чтобы открыть её месяц в списке
  const [lastAddedDate, setLastAddedDate] = useState<string | null>(null);
  // префилл из шаблона; ключ перезапускает форму
  const [prefill, setPrefill] = useState<Partial<Omit<Operation, "id">> | undefined>(
    initialPrefill
  );
  const [formKey, setFormKey] = useState(0);
  // текущий черновик формы — для «сохранить как шаблон»
  const [draft, setDraft] = useState<Omit<Operation, "id"> | null>(null);
  const [manageTpl, setManageTpl] = useState(false);

  const templates = state.templates ?? [];

  function useTemplate(t: Template) {
    setPrefill({
      type: t.type,
      category: t.category,
      amount: t.amount,
      accountId: t.accountId,
      toAccountId: t.toAccountId,
      note: t.note,
    });
    setFormKey((k) => k + 1); // перезапустить форму с новым префиллом
  }

  function saveAsTemplate() {
    if (!draft || draft.amount <= 0) return;
    const isTransfer = draft.type === "transfer";
    if (isTransfer && (!draft.toAccountId || draft.toAccountId === draft.accountId)) {
      return;
    }
    const accName = (id?: string) =>
      state.accounts.find((a) => a.id === id)?.name ?? "без счёта";
    const title =
      draft.note?.trim() ||
      (isTransfer
        ? `${accName(draft.accountId)} → ${accName(draft.toAccountId)}`
        : `${draft.category} · ${formatMoney(draft.amount)}`);
    addTemplate({
      title,
      type: draft.type,
      category: isTransfer ? "" : draft.category,
      amount: draft.amount,
      accountId: draft.accountId,
      ...(isTransfer ? { toAccountId: draft.toAccountId } : {}),
      note: draft.note,
    });
  }

  return (
    <div className="space-y-4">
      {lastAddedDate && (
        <div className="uved flex items-center justify-between gap-3 px-4 py-3 font-bold text-pos">
          <span>Операция добавлена</span>
          <button
            type="button"
            onClick={() => onShowMonth?.(monthKeyFromISO(lastAddedDate))}
            className="shrink-0 font-semibold underline underline-offset-2"
          >
            Показать в списке
          </button>
        </div>
      )}

      {/* Шаблоны частых операций */}
      {templates.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="label">
              Частые операции
            </span>
            <button
              type="button"
              onClick={() => setManageTpl((v) => !v)}
              className="slovo text-[14px]"
            >
              {manageTpl ? "Готово" : "Изменить"}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {templates.map((t) => (
              <div key={t.id} className="relative">
                <button
                  type="button"
                  onClick={() => !manageTpl && useTemplate(t)}
                  className="k chip min-h-[40px] px-3.5 text-[14px] font-medium"
                >
                  {t.title}
                </button>
                {manageTpl && (
                  <button
                    type="button"
                    onClick={() => deleteTemplate(t.id)}
                    aria-label="Удалить шаблон"
                    className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center bg-neg-fill text-[16px] font-bold leading-none text-[var(--erg-on-danger)]"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <Card>
        <OperationForm
          key={formKey}
          prefill={prefill}
          submitLabel="Добавить"
          onDraftChange={setDraft}
          onSubmit={(op) => {
            addOperation(op);
            // остаёмся на экране для быстрого ввода нескольких операций;
            // баннер сверху даёт перейти к нужному месяцу в списке
            setLastAddedDate(op.date);
          }}
        />
      </Card>

      {/* Сохранить текущую как шаблон */}
      <Card className="!p-0">
        <button
          type="button"
          onClick={saveAsTemplate}
          disabled={!draft || draft.amount <= 0}
          className="k btn-quiet mt-3 w-full"
        >
          Сохранить как шаблон
        </button>
      </Card>
    </div>
  );
}
