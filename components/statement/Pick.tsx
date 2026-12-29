"use client";

import { useRef, useState } from "react";
import { AppState } from "@/lib/types";
import { addDaysISO, formatDateShort, monthKeyFromISO } from "@/lib/format";
import { BANK_NAME, BankId } from "@/lib/statement/core";
import { isBusiness } from "@/lib/statement/owner";
import { loadedBatches } from "@/lib/statement/apply";
import { Card } from "../ui";
import { cap, ops, periodText } from "./parts";

// Где лежит выписка в приложении каждого банка. Проверено по описаниям банков
// и справочникам 24.12.2026. У расчётного счёта путь в каждом банке свой, общий
// только формат
type Source = BankId | "business";
const WHERE: { id: Source; steps: string[]; name: string }[] = [
  {
    id: "yandex",
    name: "Яндекс",
    steps: [
      "Яндекс Пэй, профиль справа вверху",
      "«Справки», потом «Выписка по договору». Карта, накопления и кредитка это три разных файла",
    ],
  },
  {
    id: "sber",
    name: "Сбер",
    steps: ["СберБанк Онлайн, карта или счёт, история операций", "«Выписки и справки», потом «Выписка по счёту»"],
  },
  {
    id: "tbank",
    name: "Т-Банк",
    steps: ["Приложение Т-Банка, нажмите на своё имя", "«Справки», потом «О движении средств» и карта. Выписка по договору тоже подойдёт"],
  },
  {
    id: "alfa",
    name: "Альфа",
    steps: ["Приложение Альфы, профиль, «Справки и выписки»", "«По счёту», потом «Выписка по счёту», PDF или таблица. На каждый счёт свой файл"],
  },
  {
    id: "business",
    name: "Расчётный счёт",
    steps: ["Интернет-банк для бизнеса, удобнее с компьютера", "Выписка по счёту в формате 1С. Архив распаковывать не надо"],
  },
];

export function Pick({
  state,
  errors,
  onFiles,
  onUndo,
}: {
  state: AppState;
  errors: { name: string; message: string }[];
  onFiles: (files: File[]) => void;
  onUndo: (batchId: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [confirmUndo, setConfirmUndo] = useState<string | null>(null);
  const [bank, setBank] = useState<Source>("yandex");
  const history = loadedBatches(state).slice(0, 5);
  const where = WHERE.find((w) => w.id === bank)!;
  const from = startFor(state, bank);

  return (
    <div className="space-y-4">
      {errors.length > 0 && <FileErrors errors={errors} />}
      <Card className="!px-0 !py-4">
        <div className="font-display text-[22px] font-bold leading-tight tracking-[-0.02em]">
          Учёт без ручного ввода
        </div>
        <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
          Выберите выписки всех банков сразу. Траты лягут по вашим категориям, перевод между своими
          счетами станет одной записью, остатки сойдутся с банками.
        </p>
        <input
          ref={input}
          type="file"
          multiple
          accept="application/pdf,.pdf,text/plain,.txt,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.zip,application/zip,.json,application/json"
          className="sr-only"
          aria-label="Файлы выписок"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = ""; // те же файлы можно выбрать ещё раз
            if (files.length) onFiles(files);
          }}
        />
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="k k--i btn-primary mt-4 min-h-[52px] w-full text-[16px]"
        >
          Выбрать файлы
        </button>
        <p className="mt-3 text-center text-[13px] leading-snug text-dim">
          PDF, таблица Альфы, файл 1С или архив с ними. Файлы остаются на вашем устройстве
        </p>
      </Card>

      <Card className="!px-0 !py-4">
        <div className="zag">Где взять</div>
        <div className="mt-2.5 grid grid-cols-3 gap-1.5" role="tablist" aria-label="Банк">
          {WHERE.map((w) => (
            <button
              key={w.id}
              type="button"
              role="tab"
              aria-selected={bank === w.id}
              onClick={() => setBank(w.id)}
              className={`min-h-[40px] px-1 text-[14px] font-medium ${w.id === "business" ? "col-span-2" : ""} ${bank === w.id ? "k on chip" : "k chip"}`}
            >
              {w.name}
            </button>
          ))}
        </div>
        <ol className="mt-3 space-y-2.5">
          {[
            ...where.steps,
            from
              ? `Период с ${formatDateShort(from)} по вчера, файл сохраните в «Файлы»`
              : bank === "business"
                ? "Период с открытия счёта по вчера, файл сохраните в «Файлы»"
                : "Период по вчера, файл сохраните в «Файлы»",
          ].map((t, i) => (
            <li key={t} className="flex gap-3 text-[15px] leading-snug">
              <span className="num w-6 shrink-0 text-[20px] leading-none">{i + 1}</span>
              <span>{t}</span>
            </li>
          ))}
        </ol>
      </Card>

      {history.length > 0 && (
        <Card className="!px-0 !py-4">
          <div className="zag">Уже загружено</div>
          {history.map((b, n) => {
            const from = b.imports.map((i) => i.from).sort()[0];
            const to = b.imports.map((i) => i.to).sort().slice(-1)[0];
            const added = b.imports.reduce((s, i) => s + i.added, 0);
            const names = b.imports
              .map((i) => state.accounts.find((a) => a.id === i.accountId)?.name ?? BANK_NAME[i.bank as BankId] ?? "")
              .filter(Boolean);
            return (
              <div key={b.id} className="mt-3 flex items-center justify-between gap-3 text-[15px]">
                <span className="min-w-0">
                  <span className="block">{cap(periodText(from, to))}</span>
                  <span className="block text-[13px] leading-snug text-dim">
                    {names.join(", ")}. Добавлено {added}
                  </span>
                </span>
                {n === 0 &&
                  (confirmUndo === b.id ? (
                    <button
                      type="button"
                      onClick={() => {
                        onUndo(b.id);
                        setConfirmUndo(null);
                      }}
                      className="k btn-quiet text-error min-h-[40px] shrink-0 px-3.5 text-[14px]"
                    >
                      Убрать {ops(added)}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmUndo(b.id)}
                      className="k btn-tint min-h-[40px] shrink-0 px-3.5 text-[14px]"
                    >
                      Отменить
                    </button>
                  ))}
              </div>
            );
          })}
        </Card>
      )}
    </div>
  );
}

export function FileErrors({ errors }: { errors: { name: string; message: string }[] }) {
  return (
    <div role="alert" className="uved uved--beda space-y-2 p-4">
      {errors.map((e) => (
        <div key={e.name + e.message}>
          {e.name && <span className="block truncate font-semibold">{e.name}</span>}
          {e.message}
        </div>
      ))}
    </div>
  );
}

// С запасом в 5 дней: банк проводит покупки позже, а загруженное не задвоится.
// Банк ещё не загружали, тогда с первого месяца, когда учёт вёлся по-настоящему,
// на нём приложение научится категориям
function startFor(state: AppState, bank: Source): string | null {
  const business = new Set(state.accounts.filter(isBusiness).map((a) => a.id));
  const last = (state.bankImports ?? [])
    .filter((i) => !i.undone && (business.has(i.accountId) ? "business" : (i.bank ?? "yandex")) === bank)
    .map((i) => i.to)
    .sort()
    .slice(-1)[0];
  if (last) return addDaysISO(last, -5);
  if (bank === "business") return null;
  const counts = new Map<string, number>();
  for (const o of state.operations) {
    if (!o.deleted) counts.set(monthKeyFromISO(o.date), (counts.get(monthKeyFromISO(o.date)) ?? 0) + 1);
  }
  const month = [...counts].filter(([, n]) => n >= 60).map(([m]) => m).sort()[0];
  return month ? `${month}-01` : null;
}

export interface Progress {
  file: number;
  files: number;
  name: string;
  page: number;
  total: number;
}
export function Reading({ file, files, name, page, total }: Progress) {
  const done = files ? (file - 1 + (total ? page / total : 0.04)) / files : 0.04;
  return (
    <Card className="!p-6 text-center">
      <div className="text-[16px] font-semibold">
        {files > 1 ? `Читаю файл ${file} из ${files}` : "Читаю выписку"}
      </div>
      <div className="mt-1 truncate text-[14px] text-dim" aria-live="polite">
        {files > 1 && name ? `${name}, ` : ""}
        {total ? `страница ${page} из ${total}` : "открываю"}
      </div>
      <div className="mt-4 h-3 w-full overflow-hidden bg-line">
        <div
          className="h-full origin-left bg-accent transition-transform duration-fast"
          style={{ transform: `scaleX(${Math.max(0.04, done)})` }}
        />
      </div>
    </Card>
  );
}
