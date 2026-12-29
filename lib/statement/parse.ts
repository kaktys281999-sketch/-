// Разбор выписки: чей это документ, решаем по тексту, дальше работает разбор
// своего банка (lib/statement/banks). Всё это чистые функции от строк PDF.
import { accountNumber, lineText, normalizeSpaces, PdfLine, Statement, StatementError } from "./core";
import { isAlfa, parseAlfa } from "./banks/alfa";
import { isSber, parseSber } from "./banks/sber";
import { isTbank, parseTbank } from "./banks/tbank";
import { isTbankContract, parseTbankContract } from "./banks/tbankContract";
import { isYandex, parseYandexFile } from "./banks/yandex";

export * from "./core";

// В одном файле бывает и две выписки подряд
export function parseStatements(lines: PdfLine[]): Statement[] {
  const texts = lines.map(lineText);
  if (texts.join("").replace(/\s/g, "").length < 40) {
    throw new StatementError(
      "no-text",
      "В файле нет текста, похоже на скан или снимок. Нужен PDF, который прислал сам банк"
    );
  }
  const flat = normalizeSpaces(texts.join(" "));
  // счета ИП и компаний. В PDF у каждого банка они свои, а формат 1С один на всех
  const own = accountNumber(normalizeSpaces(texts.slice(0, 30).join(" ")));
  if (own && /^40[78]0[23]/.test(own)) throw new StatementError("not-statement", BUSINESS_PDF);
  // у Т-Банка тоже «Выписка по договору», поэтому он раньше Яндекса
  if (isTbankContract(flat)) return [parseTbankContract(lines)];
  if (isYandex(flat)) return parseYandexFile(lines);
  if (isSber(flat)) return [parseSber(lines)];
  if (isTbank(flat)) return [parseTbank(lines)];
  if (isAlfa(flat)) return [parseAlfa(lines)];
  throw new StatementError("not-statement", otherDocument(flat));
}

export function parseStatement(lines: PdfLine[]): Statement {
  return parseStatements(lines)[0];
}

const BUSINESS_PDF =
  "Это выписка расчётного счёта. Скачайте её в интернет-банке в формате 1С, файл .txt, такой приложение читает";

// Документ того же банка, но не тот: подсказываем, какой нужен
function otherDocument(flat: string): string {
  if (/сбербанк|sberbank/i.test(flat)) {
    return "Это другой документ Сбера. Нужна «Выписка по счёту» карты или платёжного счёта, раздел «Выписки и справки»";
  }
  if (/(?:^|[^а-яё])т-?банк|тинькофф|tbank/i.test(flat)) {
    return "Это другой документ Т-Банка. Нужна «Справка о движении средств»";
  }
  if (/альфа-?банк|alfabank/i.test(flat)) {
    return "Это другой документ Альфы. Нужна «Выписка по счёту» в PDF";
  }
  if (/яндекс/i.test(flat)) {
    return "Это другой документ Яндекса. Нужна «Выписка по договору», Яндекс Пэй, раздел «Справки»";
  }
  return "Такую выписку приложение пока не знает. Подходят PDF из Яндекс Пэй, Сбера, Т-Банка и Альфы, а для расчётного счёта файл 1С";
}
