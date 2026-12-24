// Что за операция в строке выписки и где она прошла. Банк печатает только
// описание («Оплата товаров и услуг PYATEROCHKA 1234»), категории и кода
// магазина в выписке нет, поэтому место узнаём по тексту.
import { OpType } from "../types";

export type MoveKind =
  | "shop" // оплата в магазине или сервисе
  | "person" // перевод человеку или от человека
  | "own" // между своими счетами
  | "cash" // наличные
  | "interest" // проценты
  | "cashback"
  | "credit" // кредит, рассрочка, погашение
  | "fee" // комиссия банка
  | "refund" // возврат от магазина
  | "other";

export interface Described {
  kind: MoveKind;
  // нормализованное имя: по нему группируем и помним категорию. Телефонов и
  // номеров карт в нём нет, эти данные уходят в хаб
  place: string;
  label: string; // как показать и записать в заметку
  bank?: string; // банк второй стороны перевода
}

interface KnownPlace {
  re: RegExp; // по описанию строчными буквами, «ё» заменена на «е»
  label: string;
  type: Exclude<OpType, "transfer">;
  category: string;
}

const FOOD = "Продукты / еда / вода";
const CAFE = "Рестораны и кафе";
const RIDE = "Проезд / транспорт";
const SUBS = "Мобильный / подписки";
const MISC = "Остальное / разное";
const AI = "Claude / GPT / нейросети";
const HOST = "Selectel / хостинг";
const PROFI = "Profi";

// Границы слова свои: \b в JavaScript считает буквами только латиницу, а
// просмотр назад (?<!…) роняет всё приложение на iPhone до iOS 16.4.
const EDGE = "(?:^|[^a-zа-я0-9])";
const word = (s: string) => new RegExp(`${EDGE}(?:${s})(?![a-zа-я0-9])`); // слово целиком
const stem = (s: string) => new RegExp(`${EDGE}(?:${s})`); // начало слова

const personal = (re: RegExp, label: string, category: string): KnownPlace => ({
  re,
  label,
  type: "expense_personal",
  category,
});
const work = (re: RegExp, label: string, category: string): KnownPlace => ({
  re,
  label,
  type: "expense_work",
  category,
});
const YA = "(?:ya|ym|yandex|яндекс)[^a-zа-я0-9]*(?:go[^a-zа-я0-9]*)?";

// Частые места. Порядок важен: сервисы Яндекса раньше общего «такси» и «маркет».
// Привычная владельцу категория важнее: если место уже встречалось в записях,
// берётся она (см. plan.ts).
const KNOWN: KnownPlace[] = [
  work(stem("anthropic|claude"), "Claude Code", AI),
  work(stem("openai|chatgpt|midjourney|perplexity"), "Нейросети", AI),
  work(word("profi|profi\\.?ru|профи|профи\\.?ру"), "Profi", PROFI),
  work(stem("selectel|селектел"), "Selectel", HOST),
  work(stem("reg[. ]?ru|рег[. ]?ру|timeweb|таймвеб|beget|бегет|ru-?center|nic[. ]?ru"), "Хостинг и домены", HOST),

  personal(stem(`${YA}(?:eda|еда)`), "Яндекс еда", CAFE),
  personal(word("eda|delivery ?club|деливери"), "Яндекс еда", CAFE),
  personal(stem(`${YA}(?:lavka|лавка)|lavka|лавка`), "Яндекс лавка", FOOD),
  personal(stem(`${YA}(?:drive|драйв)`), "Яндекс Драйв", RIDE),
  personal(stem(`${YA}(?:plus|плюс)`), "Яндекс Плюс", SUBS),
  personal(stem(`${YA}(?:market|маркет)`), "Яндекс Маркет", MISC),
  personal(stem(`${YA}(?:scooter|samokat|самокат)|whoosh|вуш|urent|юрент`), "Самокат", RIDE),
  personal(stem("yandex[^a-z0-9]*go|яндекс[^а-я0-9]*го(?![а-я])|такси|taxi|uber|citymobil|ситимобил|maxim|такси максим"), "Такси", RIDE),
  personal(stem(`${YA}(?:taxi|такси)`), "Такси", RIDE),
  personal(stem("city ?drive|сити ?драйв|delimobil|делимобил|belka ?car|каршеринг|carsharing"), "Каршеринг", RIDE),
  personal(stem("avtobus|автобус|troll|троллейбус|tramva|трамва|metropoliten|метрополитен|троик|troika|transport|транспорт|проезд|ktt?u"), "Автобус", RIDE),
  personal(word("metro|метро"), "Метро", RIDE),
  personal(word("rzd|ржд|tutu|туту"), "Билеты", RIDE),
  personal(stem("aeroexpress|аэроэкспресс|aeroflot|аэрофлот|pobeda|aviasales|авиасейлс"), "Билеты", RIDE),
  personal(word("azs|азс"), "Заправка", RIDE),
  personal(stem("lukoil|лукойл|rosneft|роснефт|gazprom ?neft|газпром ?нефт|tatneft|татнефт"), "Заправка", RIDE),
  personal(stem("parking|парковк|parkovk"), "Парковка", RIDE),

  personal(stem("pyat[eo]roch|piat[eo]roch|пятероч"), "Пятерочка", FOOD),
  personal(stem("magnit|магнит"), "Магнит", FOOD),
  personal(stem("krasnoe[^a-z]*(?:i|and|n)?[^a-z]*beloe|красное.{0,3}белое"), "Красное белое", FOOD),
  personal(word("k&b|кб|kb"), "Красное белое", FOOD),
  personal(stem("perekr[eo]st|перекрест"), "Перекресток", FOOD),
  personal(stem("vkus ?vill|вкус ?вилл"), "ВкусВилл", FOOD),
  personal(word("lenta|лента"), "Лента", FOOD),
  personal(stem("auchan|ашан"), "Ашан", FOOD),
  personal(word("dixy|diksi|дикси"), "Дикси", FOOD),
  personal(stem("bristol|бристоль"), "Бристоль", FOOD),
  personal(word("o'?key|okey|окей|о'кей"), "Окей", FOOD),
  personal(stem("svetofor|светофор|chizhik|чижик|monetka|монетка|verny[ij]?(?![a-z])|верный"), "Продукты", FOOD),
  personal(stem("alkoteka|алкотека|vinlab|винлаб"), "Алкотека", FOOD),
  personal(stem("samokat|самокат"), "Самокат", FOOD),
  personal(stem("kuper(?![a-z])|купер|sber ?market|сбер ?маркет"), "Купер", FOOD),
  personal(stem("fix ?price|фикс ?прайс"), "Фикс прайс", FOOD),
  personal(stem("supermarket|супермаркет|minimarket|минимаркет|produkt|продукт|gastronom|гастроном|bakale|бакале|овощ|ovosch|frukt|фрукт|myas|мясо|мясн"), "Продукты", FOOD),

  personal(stem("vkusno.{0,4}tochka|вкусно.{0,4}точка|mcdonald|макдональдс"), "Вкусно и точка", CAFE),
  personal(stem("burger ?king|бургер ?кинг"), "БК", CAFE),
  personal(stem("rostic|ростикс|kfc|кфс"), "Ростикс", CAFE),
  personal(stem("dodo|додо"), "Додо", CAFE),
  personal(stem("coffee|kofe|кофе|cofix|кофикс"), "Кофе", CAFE),
  personal(stem("shaurm|шаурм|shaverm|шаверм|shawarma|doner|донер|kebab|кебаб"), "Шаурма", CAFE),
  personal(stem("pekarn|пекарн|bulochn|булочн|hleb|хлеб|bakery"), "Пекарня", CAFE),
  personal(stem("restoran|restaurant|ресторан|stolov|столов|pizz|пицц|sushi|суши|burger|бургер|grill|гриль|kafe|cafe|кафе"), "Кафе", CAFE),
  personal(word("bar|бар|pub|паб"), "Кафе", CAFE),

  personal(word("t2|т2|tele2|теле2|tele 2"), "T2", SUBS),
  personal(word("mts|мтс|yota|йота"), "Мобильная связь", SUBS),
  personal(stem("megafon|мегафон|beeline|билайн"), "Мобильная связь", SUBS),
  personal(stem("rostelecom|ростелеком"), "Ростелеком", SUBS),
  personal(stem("apple|itunes|icloud"), "iCloud", SUBS),
  personal(word("vpn|впн"), "VPN", SUBS),
  personal(stem("telegram|телеграм|kinopoisk|кинопоиск|okko|spotify|netflix|google|boosty"), "Подписка", SUBS),
  personal(word("ivi|иви"), "Подписка", SUBS),

  personal(stem("apteka|аптек|farmac|фармац|gorzdrav|горздрав"), "Аптека", MISC),
  personal(word("ozon|озон"), "Озон", MISC),
  personal(stem("wildberries|вайлдберриз"), "Вайлдберриз", MISC),
  personal(word("wb|вб"), "Вайлдберриз", MISC),
  personal(stem("megamarket|мегамаркет|lamoda|ламода|mvideo|м\\.? ?видео|citilink|ситилинк|aliexpress|алиэкспресс|avito|авито|leroy|леруа|lemana|лемана|sportmaster|спортмастер"), "Покупки", MISC),
  personal(word("dns|днс|hoff"), "Покупки", MISC),
  personal(stem("barber|барбер|salon|салон|parikmaher|парикмахер|стрижк"), "Стрижка", MISC),
  personal(stem("klinik|клиник|clinic|stomat|стомат|dent(?:a|i)|medic|медиц|medsi"), "Врач", MISC),
  personal(stem("steam|playstation|xbox|cyber|кибер|kiber|компьютерн"), "Игры", MISC),
  personal(word("psn|games?|игры"), "Игры", MISC),
  personal(stem("kinoteatr|кинотеатр|kinomax|киномакс|cinema"), "Кинотеатр", MISC),
  personal(stem("gosuslugi|госуслуг|штраф|shtraf|gibdd|гибдд|налог"), "Госуслуги", MISC),
];

const PHONE = /(?:\+?7|\b8)[\s(]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g;

export function lower(s: string): string {
  return s.toLowerCase().replace(/ё/g, "е");
}

// Имя места для группировки: без телефонов, номеров магазинов и знаков
export function placeKey(raw: string): string {
  return lower(raw)
    .replace(PHONE, " ")
    .replace(/[^\p{L}\p{N}&.\s-]/gu, " ")
    .replace(/(^|\s)[-.]+(?=\s|$)/g, " ")
    .replace(/(^|\s)\d[\d.-]*(?=\s|$)/g, " ") // отдельные числа
    .replace(/(\p{L}{3,})[-_]?\d{2,}(?=\s|$)/gu, "$1") // «magnit1234»
    .replace(/\s+/g, " ")
    .replace(/^[\s.-]+|[\s.-]+$/g, "")
    .trim();
}

// Города и служебные слова в конце названия точки
const TAIL_WORDS = new Set(
  (
    "rus ru russia g gor city moscow moskva москва spb sankt-peterburg kazan sochi krasnodar rostov samara " +
    "ekaterinburg novosibirsk perm ufa omsk tumen voronezh volgograd ooo ip ooo. ип ооо ао пао"
  ).split(" ")
);

function pretty(raw: string): string {
  let words = placeKey(raw).split(" ").filter(Boolean);
  while (words.length > 1 && TAIL_WORDS.has(words[0])) words = words.slice(1);
  while (words.length > 1 && TAIL_WORDS.has(words[words.length - 1])) words = words.slice(0, -1);
  const s = words.slice(0, 4).join(" ");
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

// «Иван Тестовый И.» → «Иван И.», отчество в заметке ни к чему
function personLabel(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  const cap = (w: string) => w[0].toUpperCase() + w.slice(1).toLowerCase();
  const last = parts[parts.length - 1];
  return parts.length > 1 ? `${cap(parts[0])} ${last[0].toUpperCase()}.` : cap(parts[0]);
}

export function findKnown(text: string): KnownPlace | undefined {
  const t = lower(text);
  return KNOWN.find((k) => k.re.test(t));
}

function shop(kind: MoveKind, rest: string, fallback: string): Described {
  const known = findKnown(rest);
  const place = placeKey(rest) || lower(fallback);
  return { kind, place, label: known?.label || pretty(rest) || fallback };
}

// «Иван Тестовый И., +7 900 000-00-00, Т-Банк» → имя и банк
function person(rest: string): Described | null {
  const parts = rest
    .replace(PHONE, "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  // сторона-организация это не человек
  if (/(^|\s)(ооо|ип|ао|пао|оао|зао)(\s|$)/i.test(parts[0])) return null;
  const name = parts[0].replace(/\s+/g, " ");
  if (!/^\p{Lu}/u.test(name)) return null;
  const bank = parts.length > 1 ? parts[parts.length - 1] : undefined;
  return { kind: "person", place: placeKey(name), label: personLabel(name), ...(bank ? { bank } : {}) };
}

export function describe(text: string, kop: number): Described {
  const t = text.replace(/\s+/g, " ").trim();
  let m: RegExpExecArray | null;

  if (/перевод между (своими )?счетами/i.test(t)) {
    return { kind: "own", place: "между своими счетами", label: "Между своими счетами" };
  }
  if ((m = /^(?:возврат|отмена)(?: (?:оплаты|покупки|платежа|товаров и услуг|средств))*[\s,:]*(.*)$/i.exec(t))) {
    const d = shop("refund", m[1].replace(/^\(|\)$/g, "").replace(/^оплата товаров и услуг /i, ""), "Возврат");
    return { ...d, label: d.label === "Возврат" ? d.label : `Возврат, ${d.label}` };
  }
  if ((m = /^(?:входящий|исходящий) перевод (?:по )?сбп[\s,]*(.*)$/i.exec(t))) {
    return person(m[1]) ?? shop("other", m[1], "Перевод СБП");
  }
  if ((m = /^(?:входящий|исходящий)?\s*перевод по номеру (?:карты|телефона|сч[её]та|договора)[\s,(]*(.*?)\)?$/i.exec(t))) {
    return person(m[1]) ?? shop("other", m[1], kop > 0 ? "Поступление" : "Перевод");
  }
  if ((m = /^(?:оплата|покупка)(?: по| через)? сбп(?: qr)?[\s,(]*(.*?)\)?$/i.exec(t))) {
    return shop("shop", m[1], "Оплата по QR");
  }
  if ((m = /^(?:оплата|покупка)(?: товаров и услуг| товаров| услуг)?[\s,:]+(.*)$/i.exec(t))) {
    return shop("shop", m[1], "Оплата");
  }
  if (/наличн|банкомат/i.test(t)) return { kind: "cash", place: "наличные", label: "Наличные" };
  if (/к[еэ]шб[еэ]к|балл/i.test(t)) return { kind: "cashback", place: "кешбэк", label: "Кешбэк" };
  if (/процент/i.test(t) && kop > 0) return { kind: "interest", place: "проценты", label: "Проценты" };
  if (/сплит/i.test(t)) return { kind: "credit", place: "сплит", label: "Сплит" };
  if (/кредит|погашени|задолженност|займ|рассрочк/i.test(t)) {
    return { kind: "credit", place: placeKey(t).slice(0, 60), label: "Кредит" };
  }
  if (/комисси|плата за/i.test(t)) return { kind: "fee", place: "комиссия", label: "Комиссия банка" };
  if ((m = /^(?:входящий|исходящий)?\s*(?:внутрибанковский )?перевод[\s,]+(.*)$/i.exec(t))) {
    return person(m[1]) ?? shop("other", m[1], "Перевод");
  }
  return shop("other", t, kop > 0 ? "Поступление" : "Списание");
}

// ----- Сравнение названия у банка с заметкой владельца -----
// Банк пишет латиницей («KOFE U MOSTA»), в заметке «Кофе у моста». Обе стороны
// сводим к одной грубой записи звуков.

const RU: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "i",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u",
  ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sh", ъ: "", ы: "i", ь: "", э: "e",
  ю: "u", я: "a",
};

export function soundKey(s: string): string {
  let t = lower(s)
    .split("")
    .map((c) => RU[c] ?? c)
    .join("");
  t = t
    .replace(/shch|sch/g, "sh")
    .replace(/kh/g, "h")
    .replace(/tz|ts|cz|tc/g, "c")
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/yo|jo/g, "e")
    .replace(/ya|ja|ia/g, "a")
    .replace(/yu|ju|iu/g, "u")
    .replace(/w/g, "v")
    .replace(/x/g, "ks")
    .replace(/q/g, "k")
    .replace(/c(?=[aou])/g, "k")
    .replace(/[yj]/g, "i")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/([a-z])\1+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return t;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

// 0..1, насколько заметка похожа на название у банка. Все слова заметки ищем
// среди слов названия, порядок и лишние слова банка не мешают.
export function similarity(place: string, note: string): number {
  const p = soundKey(place);
  const n = soundKey(note);
  if (!p || !n) return 0;
  if (p === n) return 1;
  const pw = p.split(" ").filter((w) => w.length > 1);
  const nw = n.split(" ").filter((w) => w.length > 2);
  if (!nw.length || !pw.length) return 0;
  const glued = pw.join("");
  let got = 0;
  let all = 0;
  for (const w of nw) {
    all += w.length;
    if (w.length >= 4 && glued.includes(w)) {
      got += w.length;
      continue;
    }
    let best = 0;
    for (const q of pw) {
      best = Math.max(best, 1 - distance(w, q) / Math.max(w.length, q.length));
    }
    if (best >= 0.72) got += w.length * best;
  }
  return got / all;
}
