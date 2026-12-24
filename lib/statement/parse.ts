// Разбор выписки: чей это документ, решаем по тексту, дальше работает разбор
// своего банка (lib/statement/banks). Всё это чистые функции от строк PDF.
import { lineText, normalizeSpaces, PdfLine, Statement, StatementError } from "./core";
import { isAlfa, parseAlfa } from "./banks/alfa";
import { isSber, parseSber } from "./banks/sber";
import { isTbank, parseTbank } from "./banks/tbank";
import { isYandex, parseYandex } from "./banks/yandex";

export * from "./core";

export function parseStatement(lines: PdfLine[]): Statement {
  const texts = lines.map(lineText);
  if (texts.join("").replace(/\s/g, "").length < 40) {
    throw new StatementError(
      "no-text",
      "В файле нет текста, похоже на скан или снимок. Нужен PDF, который прислал сам банк"
    );
  }
  const flat = normalizeSpaces(texts.join(" "));
  if (isYandex(flat)) return parseYandex(lines);
  if (isSber(flat)) return parseSber(lines);
  if (isTbank(flat)) return parseTbank(lines);
  if (isAlfa(flat)) return parseAlfa(lines);
  throw new StatementError("not-statement", otherDocument(flat));
}

// Документ того же банка, но не тот: подсказываем, какой нужен
function otherDocument(flat: string): string {
  if (/сбербанк|sberbank/i.test(flat)) {
    return "Это другой документ Сбера. Нужна «Выписка по счёту» карты или платёжного счёта, раздел «Выписки и справки»";
  }
  if (/т-?банк|тинькофф|tbank/i.test(flat)) {
    return "Это другой документ Т-Банка. Нужна «Справка о движении средств»";
  }
  if (/альфа-?банк|alfabank/i.test(flat)) {
    return "Это другой документ Альфы. Нужна «Выписка по счёту» в PDF";
  }
  if (/яндекс/i.test(flat)) {
    return "Это другой документ Яндекса. Нужна «Выписка по договору», Яндекс Пэй, раздел «Справки»";
  }
  return "Такую выписку приложение пока не знает. Подходят PDF из Яндекс Пэй, Сбера, Т-Банка и Альфы";
}
