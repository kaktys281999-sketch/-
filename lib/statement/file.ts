// Что за файл выбрали. Смотрим внутрь, а не на имя: банк называет файлы по-своему,
// а телефон расширение прячет.
import { StatementError } from "./core";
import { isOneC } from "./banks/onec";

export type FileKind = "pdf" | "1c";

export function kindOfFile(data: Uint8Array): FileKind {
  if (isOneC(data)) return "1c";
  const head = String.fromCharCode(...data.subarray(0, 1024));
  if (head.includes("%PDF")) return "pdf";
  // таблицы и архивы начинаются одинаково, старый Excel по-своему
  if (head.startsWith("PK") || head.startsWith("\u00d0\u00cf\u0011\u00e0")) {
    throw new StatementError(
      "not-statement",
      "Это таблица или архив. Для карты нужен PDF, для расчётного счёта файл в формате 1С"
    );
  }
  throw new StatementError("not-statement", "Это не выписка. Для карты нужен PDF, для расчётного счёта файл в формате 1С");
}
