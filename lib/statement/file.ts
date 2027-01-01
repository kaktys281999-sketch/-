// Что за файл выбрали. Смотрим внутрь, а не на имя: банк называет файлы по-своему,
// а телефон расширение прячет.
import { StatementError } from "./core";
import { isAnswers } from "./answers";
import { isOneC } from "./banks/onec";
import { isRows } from "./banks/screens";
import { isZip } from "./zip";

export type FileKind = "pdf" | "1c" | "xlsx" | "zip" | "answers" | "rows";

const NEED = "Для карты нужен PDF или таблица Альфы, для расчётного счёта файл в формате 1С";

const latin = (data: Uint8Array, from: number, to: number) => {
  let s = "";
  for (let i = Math.max(0, from); i < Math.min(to, data.length); i++) s += String.fromCharCode(data[i]);
  return s;
};

export function kindOfFile(data: Uint8Array): FileKind {
  if (isOneC(data)) return "1c";
  if (isAnswers(data)) return "answers";
  if (isRows(data)) return "rows";
  const head = latin(data, 0, 1024);
  if (head.includes("%PDF")) return "pdf";
  // таблица это тот же архив, её выдаёт оглавление в конце файла
  if (isZip(data)) return /xl\/worksheets\//.test(latin(data, data.length - 65536, data.length)) ? "xlsx" : "zip";
  if (head.startsWith("\u00d0\u00cf\u0011\u00e0")) {
    throw new StatementError("not-statement", `Это таблица старого вида. ${NEED}`);
  }
  if (/^\u0089PNG|^\u00ff\u00d8\u00ff|ftyphei/.test(head)) {
    throw new StatementError("not-statement", `Это снимок экрана, суммы с него не прочитать. ${NEED}`);
  }
  throw new StatementError("not-statement", `Это не выписка. ${NEED}`);
}
