// Что за операция в строке выписки и где она прошла. Каждый банк описывает
// операции своими словами, здесь они сводятся к одному виду: магазин, человек,
// перевод себе, наличные. Место узнаём по тексту, у Сбера помогает его
// категория, у Альфы код вида магазина.
import { OpType } from "../types";
import { BankId, Side, StatementRow, title } from "./core";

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
  phone?: string; // телефон второй стороны, в данные не попадает
  guess?: Guess; // категория по подсказке банка, когда место незнакомое
  // кто на другой стороне, известно точно: сам владелец или точно не он
  mine?: boolean;
  toSelf?: boolean; // перевод себе в другой банк, узнан по имени или телефону
  inside?: boolean; // второй счёт в этом же банке: накопления, вторая карта
  loan?: string; // последние цифры договора кредита
  card?: boolean; // погашение кредитной карты, а не кредита
  business?: boolean; // деньги с расчётного счёта: своего или другого ИП
}

export interface Guess {
  type: Exclude<OpType, "transfer">;
  category: string;
}

// Что банк напечатал кроме описания
export interface Hint {
  bank?: BankId;
  group?: string;
  mcc?: string;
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
  work(stem("reg[. ]?ru|рег[. ]?ру|timeweb|таймв[еэ]б|beget|бегет|ru-?center|nic[. ]?ru|vdska"), "Хостинг и домены", HOST),

  personal(stem(`${YA}(?:eda|еда)`), "Яндекс еда", CAFE),
  personal(word("eda|delivery ?club|деливери"), "Яндекс еда", CAFE),
  personal(stem(`${YA}(?:lavka|лавка)|lavka|лавка`), "Яндекс лавка", FOOD),
  personal(stem(`${YA}(?:drive|драйв)`), "Яндекс Драйв", RIDE),
  personal(stem(`${YA}(?:plus|плюс)`), "Яндекс Плюс", SUBS),
  personal(stem(`${YA}(?:market|маркет)`), "Яндекс Маркет", MISC),
  personal(stem(`${YA}(?:scooter|samokat|самокат)|whoosh|вуш|urent|юрент`), "Самокат", RIDE),
  personal(stem("yandex[^a-z0-9]*go|яндекс[^а-я0-9]*го(?![а-я])|такси|taxi|uber|citymobil|ситимобил|maxim|такси максим"), "Такси", RIDE),
  personal(stem(`${YA}(?:taxi|такси)`), "Такси", RIDE),
  personal(stem("city ?drive|siti ?dra[ij]v|сити ?драйв|delimobil|делимобил|belka ?car|каршеринг|carsharing"), "Каршеринг", RIDE),
  personal(stem("avtobus|автобус|troll|троллейбус|tramva|трамва|metropoliten|метрополитен|троик|troika|transport|транспорт|проезд|ktt?u"), "Автобус", RIDE),
  personal(stem("metro (?:store|c&c|cash)|метро (?:стор|кэш)"), "Метро, магазин", FOOD),
  personal(word("metro|метро"), "Метро", RIDE),
  personal(word("rzd|ржд|tutu|туту"), "Билеты", RIDE),
  personal(stem("bb\\.?bike"), "Велопрокат", RIDE),
  personal(stem("aeroexpress|аэроэкспресс|aeroflot|аэрофлот|pobeda|aviasales|авиасейлс"), "Билеты", RIDE),
  personal(word("azs|азс"), "Заправка", RIDE),
  personal(stem("lukoil|лукойл|rosneft|роснефт|gazprom ?neft|газпром ?нефт|tatneft|татнефт"), "Заправка", RIDE),
  personal(stem("parking|парковк|parkovk"), "Парковка", RIDE),

  personal(stem("pyat[eo]roch|piat[eo]roch|пятероч|агроторг|agrotorg"), "Пятерочка", FOOD),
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
  personal(stem("supermarket|супермаркет|minimarket|минимаркет|produkt|продукт|продторг|gastronom|гастроном|bakale|бакале|овощ|ovosch|frukt|фрукт|myas|мясо|мясн"), "Продукты", FOOD),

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
  personal(/vpn|впн/, "VPN", SUBS),
  personal(stem("sberprime|сберпрайм"), "СберПрайм", SUBS),
  personal(stem("telegram|телеграм|kinopoisk|кинопоиск|okko|spotify|netflix|google|boosty"), "Подписка", SUBS),
  personal(word("ivi|иви"), "Подписка", SUBS),

  personal(stem("apteka|аптек|farmac|фармац|gorzdrav|горздрав"), "Аптека", MISC),
  personal(word("ozon|озон"), "Озон", MISC),
  personal(stem("wildberries|вайлдберриз"), "Вайлдберриз", MISC),
  personal(word("wb|вб"), "Вайлдберриз", MISC),
  personal(stem("megamarket|мегамаркет|lamoda|ламода|mvideo|м\\.? ?видео|citilink|ситилинк|aliexpress|алиэкспресс|avito|авито|leroy|леруа|lemana|лемана|sportmaster|спортмастер"), "Покупки", MISC),
  personal(word("dns|днс|hoff"), "Покупки", MISC),
  personal(stem("barber|барбер|salon|салон|parikmaher|парикмахер|стрижк"), "Стрижка", MISC),
  personal(stem("manik(?:yu|iu|u)r|маникюр"), "Маникюр", MISC),
  personal(stem("cvet|tsvet|цвет(?:ы|оч)|flora|флора|flower|buket|букет"), "Цветы", MISC),
  personal(stem("tabak|табак|tabach|табач"), "Табак", MISC),
  personal(stem("klinik|клиник|clinic|stomat|стомат|dent(?:a|i)|medic|медиц|medsi"), "Врач", MISC),
  personal(stem("steam|playstation|xbox|cyber|кибер|kiber|компьютерн"), "Игры", MISC),
  personal(word("psn|games?|игры"), "Игры", MISC),
  personal(stem("kinoteatr|кинотеатр|kinomax|киномакс|cinema"), "Кинотеатр", MISC),
  personal(stem("жкх|жку|коммунал|энергосбыт|водоканал|теплосет|капремонт|управляющ\\S* компан"), "Коммуналка", MISC),
  personal(stem("gosuslugi|госуслуг|штраф|shtraf|gibdd|гибдд"), "Госуслуги", MISC),
  personal(stem("налог|nalog|казначейств|ифнс|фнс"), "Налог", MISC),
];

// «безналичный расчёт» это не наличные
const CASH = /(?:^|[^а-яё])наличн|банкомат/i;

const PHONE = /(?:\+?7|\b8)[\s(]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g;

const own = (category: string): Guess => ({ type: "expense_personal", category });

// Категории Сбера. «Прочие операции» и переводы не подсказывают ничего
const GROUPS: [RegExp, Guess][] = [
  [/супермаркет|продукт/, own(FOOD)],
  [/ресторан|кафе|фастфуд/, own(CAFE)],
  [/транспорт|автомобил|путешеств|топлив|заправ/, own(RIDE)],
  [/связь|интернет|коммунальн/, own(SUBS)],
  [/здоровь|красот|одежд|для дома|развлечен|спорт|образован|детск|книг|подар|цвет|животн|электрон/, own(MISC)],
];

// Коды вида магазина. 4829 и 6000-6999 это переводы и банки, по ним не судим
function byMcc(mcc: string): Guess | undefined {
  const n = Number(mcc);
  if (n === 4829 || (n >= 6000 && n <= 6999) || n === 7995) return undefined;
  if ([5300, 5411, 5422, 5441, 5451, 5499, 5921].includes(n)) return own(FOOD);
  if ([5462, 5811, 5812, 5813, 5814].includes(n)) return own(CAFE);
  if (
    (n >= 3000 && n <= 3441) || // авиакомпании и прокат машин
    [4011, 4111, 4112, 4121, 4131, 4511, 4784, 4789, 5172, 5541, 5542, 5983, 7512, 7523].includes(n)
  ) {
    return own(RIDE);
  }
  if ([4812, 4813, 4814, 4816, 4899, 5815, 5816, 5817, 5818, 5968].includes(n)) return own(SUBS);
  return n >= 4000 ? own(MISC) : undefined;
}

function guessOf(hint: Hint): Guess | undefined {
  if (hint.mcc) return byMcc(hint.mcc);
  const g = hint.group ? lower(hint.group) : "";
  return g ? GROUPS.find(([re]) => re.test(g))?.[1] : undefined;
}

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

// Что касса и банк дописали к названию: «EVO_», «_P_QR», «https://»
function bareShop(raw: string): string {
  return raw
    .replace(/https?:\/\/(?:www\.)?/gi, "")
    .replace(/^\s*evo[_ ]/i, "")
    .replace(/_+(?:p_)?(?:qr|sbp)(?=\s|$)/gi, "")
    .trim();
}

// «IP VOROBJEV A.B.», «ИП ВОРОБЬЕВ АНТОН БОРИСОВИЧ» и «VOROBJEV A.B.» это один
// и тот же ларёк в разных банках. Узнаём его по фамилии
const TRADER = /^(?:(?:ip|ип|pe|чп|индивидуальн\S* предпринимател\S*)[\s.]+["«]?([a-zа-яё-]{4,})|([a-zа-яё-]{4,})(?= [a-zа-яё]\. ?[a-zа-яё]\.?(?:\s|$)))/i;
function trader(raw: string): Pick<Described, "place" | "label"> | null {
  const m = TRADER.exec(raw);
  const name = m?.[1] ?? m?.[2];
  if (!name) return null;
  // «ь» перед гласной банки пишут как j, i и никак
  return { place: `ип ${soundKey(name).replace(/i(?=[aeou])/g, "")}`, label: `ИП ${title(name)}` };
}

function shop(kind: MoveKind, rest: string, fallback: string): Described {
  const bare = bareShop(rest);
  const known = findKnown(rest);
  const seller = known ? null : trader(bare);
  if (seller) return { kind, ...seller };
  const place = placeKey(bare) || lower(fallback);
  return { kind, place, label: known?.label || pretty(bare) || fallback };
}

// «MAGNIT MM KRYLATYJ VORONEZH RUS»: Сбер и Т-Банк дописывают город и страну.
// Без них один магазин из двух банков это одно место
function withoutCity(raw: string): string {
  const words = raw.trim().split(/\s+/);
  if (words.length < 2 || !/^[A-Z]{3}$/.test(words[words.length - 1])) return raw.trim();
  // город банк пишет латиницей: «СЕРВИСЫ ЯНДЕКСА RUS» это без города
  const city = words.length > 2 && /^[A-Z][A-Za-z.'-]+$/.test(words[words.length - 2]);
  if (words.length === 2 && !/[а-яё.]/i.test(words[0])) return raw.trim();
  return words.slice(0, city ? -2 : -1).join(" ");
}

// «Ozon Bank (Ozon)» → «Ozon Bank»
const bankLabel = (raw: string) => raw.replace(/\s*\([^)]*\)?\s*$/, "").trim();

// Перевод без имени: Т-Банк и Альфа печатают только телефон. В данные идут его
// последние четыре цифры, чтобы отличать людей друг от друга
function byPhone(text: string, kop: number): Described {
  const phone = text.match(PHONE)?.[0].replace(/\D/g, "").slice(-10);
  const tail = phone?.slice(-4);
  return {
    kind: "other",
    place: tail ? `перевод ··${tail}` : "перевод без имени",
    label: tail ? `Перевод ··${tail}` : kop > 0 ? "Поступление" : "Перевод",
    ...(phone ? { phone } : {}),
  };
}

// «К. Борис Тестович» у Сбера и «Борис Тестович К.» у Яндекса это один человек.
// Инициал фамилии ставим в конец, «БОРИС» пишем как «Борис»
function fullName(raw: string): string {
  const words = raw
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((w) => (/^\p{Lu}{2,}$/u.test(w) ? w[0] + w.slice(1).toLowerCase() : w));
  if (words.length > 1 && /^\p{Lu}\.?$/u.test(words[0])) words.push(`${words.shift()!.replace(/\.$/, "")}.`);
  return words.join(" ");
}

const IP = /(^|[\s(,])(?:ип|индивидуальн\S* предпринимател\S*)(?=[\s),]|$)/gi;
const PATRONYMIC = /(?:вич|вна|ична|оглы|кызы)$/i;

// «ИП Петрова Зоя Сергеевна», «ПЕТРОВА ЗОЯ СЕРГЕЕВНА (ИП)», «ПАО СБЕРБАНК//Петрова
// Зоя Сергеевна//адрес//» → «Петрова Зоя Сергеевна». Организация даёт пустую
// строку: без отчества человеком считаем только ИП
export function fullPerson(raw: string): string {
  for (const part of raw.split("//")) {
    const bare = part.replace(IP, "$1");
    const words = bare
      .replace(/[()«»"“”,]/g, " ")
      .replace(/\.(?=\p{L})/gu, ". ")
      .trim()
      .split(/\s+/);
    if (words.length < 2 || words.length > 4 || !words.every((w) => /^\p{L}[\p{L}-]*\.?$/u.test(w))) continue;
    if (/^(?:ооо|ао|пао|оао|зао)$/i.test(words[0])) continue;
    const at = [2, 3, 1].find((i) => PATRONYMIC.test(words[i] ?? ""));
    if (at === undefined && bare === part) continue;
    // «Зоя Сергеевна Петрова», фамилию вперёд
    if (at === 1 && words.length === 3) words.unshift(words.pop()!);
    return title(words.join(" "));
  }
  return "";
}

// «Петрова Зоя Сергеевна» → «Зоя Сергеевна П.», как печатают карты. Тогда
// один человек на карте и на расчётном счёте это одно место
function named(full: string): Pick<Described, "place" | "label"> {
  const [last, first, ...rest] = full.split(" ");
  if (/^\p{L}\.$/u.test(first)) return { place: placeKey(full), label: `${last} ${first}` };
  const name = [first, ...rest, `${last[0]}.`].join(" ");
  return { place: placeKey(name), label: personLabel(name) };
}

// «Иван Тестовый И., +7 900 000-00-00, Т-Банк» → имя и банк
function person(rest: string): Described | null {
  const phone = rest.match(PHONE)?.[0].replace(/\D/g, "").slice(-10);
  const parts = rest
    .replace(PHONE, "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const bank = parts.length > 1 ? parts[parts.length - 1] : undefined;
  // ИП это человек со своего расчётного счёта, организация нет
  if (/(^|\s)(ооо|ип|ао|пао|оао|зао)(\s|$)/i.test(parts[0])) {
    const full = fullPerson(parts[0]);
    return full ? { kind: "person", ...named(full), business: true, ...(bank ? { bank } : {}), ...(phone ? { phone } : {}) } : null;
  }
  const name = fullName(parts[0]);
  if (!/^\p{Lu}/u.test(name) || /\d/.test(name)) return null;
  return {
    kind: "person",
    place: placeKey(name),
    label: personLabel(name),
    ...(bank ? { bank } : {}),
    ...(phone ? { phone } : {}),
  };
}

export function describeRow(row: Pick<StatementRow, "text" | "kop" | "group" | "mcc" | "side">, bank: BankId): Described {
  if (row.side) return businessRow(row.side, row.kop, bank);
  return describe(row.text, row.kop, { bank, group: row.group, mcc: row.mcc });
}

// «Перевод собственных средств», «на личные нужды», «доход от предпринимательской
// деятельности». Так подписывают деньги, которые выводят с расчётного счёта. Имени
// карта при этом не печатает, поэтому узнаём по словам
const OWN_MONEY = new RegExp(
  [
    "(?:перевод|перечислени|пополнени|вывод|зачислени|выплат)\\S*(?: \\S+){0,4} (?:собственн|личн)\\S* (?:денежн\\S* )?(?:средств|нужд|расход|счет|счёт|карт)",
    "^(?:собственн|личн)\\S* (?:денежн\\S* )?средств",
    "от предпринимательск\\S* деятельн",
  ].join("|"),
  "i"
);

export function describe(text: string, kop: number, hint: Hint = {}): Described {
  const t = text.replace(/\s+/g, " ").trim();
  if (OWN_MONEY.test(t)) return { kind: "own", place: "собственные средства", label: "Собственные средства", business: true };
  const d =
    (hint.bank === "sber"
      ? sber(t, kop, lower(hint.group ?? ""))
      : hint.bank === "tbank"
        ? tbank(t, kop)
        : hint.bank === "alfa"
          ? alfa(t, kop)
          : null) ?? common(t, kop);
  const guess = kop < 0 && (d.kind === "shop" || d.kind === "other") ? guessOf(hint) : undefined;
  return guess ? { ...d, guess } : d;
}

// ----- Сбер -----
// «Перевод от К. Борис Тестович», «SBOL перевод 1234****5678 К. БОРИС ТЕСТОВИЧ»,
// «MAGNIT MM KRYLATYJ VORONEZH RUS». Вид операции виднее по категории Сбера.
function sber(t: string, kop: number, group: string): Described | null {
  let m: RegExpExecArray | null;
  if ((m = /^(?:SBOL )?перевод (?:от |для )?(?:[\d*•]{8,} )?(\p{Lu}.*)$/iu.exec(t))) {
    // «… в Т-Банк», «… из Т-Банк»
    const [, name, bank] = /^(.*?)(?: (?:в|из) (.+))?$/.exec(m[1])!;
    const who = person(bank ? `${name}, ${bank}` : name);
    if (who) return who;
  }
  // «Перевод в Ozon Bank (Ozon)», «Перевод из T-Bank»: имени нет, банк назван
  if ((m = /^перевод (в|из) ([a-zа-яё].*)$/i.exec(t)) && !/ карт|счет|счёт|вклад/i.test(t)) {
    const bank = bankLabel(m[2]);
    return { kind: "other", place: `перевод ${lower(m[1])} ${placeKey(bank)}`, label: `Перевод ${lower(m[1])} ${bank}`, bank: m[2] };
  }
  if (/наличн/.test(group)) return { kind: "cash", place: "наличные", label: "Наличные" };
  if (/возврат|отмена/.test(group) && kop > 0) {
    const d = shop("refund", withoutCity(t), "Возврат");
    return { ...d, label: d.label === "Возврат" ? d.label : `Возврат, ${d.label}` };
  }
  if (/комисси/i.test(t)) return null;
  if (/перевод/.test(group) && !/счетами|вклад|накопит/i.test(t)) {
    return shop("other", withoutCity(t), kop > 0 ? "Поступление" : "Перевод");
  }
  if (/[a-z]/i.test(t) && !/кредит|процент|капитализ|вклад|погашен/i.test(t)) {
    const place = withoutCity(t);
    return /^(?:проч|неизвестн)/.test(group) && kop > 0 ? shop("other", place, "Поступление") : shop("shop", place, "Оплата");
  }
  return null;
}

// ----- Т-Банк -----
function tbank(t: string, kop: number): Described | null {
  let m: RegExpExecArray | null;
  if ((m = /^оплата (?:в |услуг |товаров )?(.+)$/i.exec(t))) return shop("shop", withoutCity(m[1]), "Оплата");
  if (CASH.test(t) || /\batm\b/i.test(t)) return { kind: "cash", place: "наличные", label: "Наличные" };
  if (/между (?:своими )?счетами|накопительн|копилк/i.test(t)) {
    return { kind: "own", place: "между своими счетами", label: "Между своими счетами" };
  }
  // другой клиент Т-Банка: вместо имени и телефона номер его договора
  if ((m = /^(?:внутренний )?перевод (?:на|с) договора? ?№? ?(\d{6,})/i.exec(t))) {
    const tail = m[1].slice(-4);
    return { kind: "other", place: `договор ··${tail}`, label: `Т-Банк, договор ··${tail}` };
  }
  if (/^(?:внешний|внутренний|внутрибанковский)?\s*(?:банковский )?перевод/i.test(t)) return byPhone(t, kop);
  // слова из приложения на телефоне, так переписаны снимки экрана: «Себе в другой банк,
  // Сбербанк» и «Борис К.»
  if ((m = /^себе (?:в другой|из другого) банка?[\s,]*(.*)$/i.exec(t))) {
    return { kind: "other", place: "себе", label: "Себе", toSelf: true, ...(m[1] ? { bank: m[1] } : {}) };
  }
  if (/^\p{Lu}\p{Ll}+ \p{Lu}\.$/u.test(t)) return person(t);
  if ((m = /^пополнение\.? ?(.*)$/i.exec(t))) {
    const d = shop("other", withoutCity(m[1]), "Пополнение");
    return { ...d, label: "Пополнение", ...(m[1] ? { bank: m[1] } : {}) };
  }
  return null;
}

// ----- Альфа -----
// «Операция по карте: 220015++++++7294, место совершения: RU\MOSCOW\KIOSK MCC5942»
// и прежний вид «220015++++++7294 25079012\RU\MOSCOW\KIOSK 26.06.26 24.06.26 …».
// В таблице номер закрыт звёздочками, черта прямая, а впереди стоит рубрика банка:
// «Категория: Перевод по СБП.Перевод C4… через Систему быстрых платежей на +7 …»
const ALFA_CARD = /\d{4,6}[+*]{4,}\d{4}/;
const ALFA_PLACE = /[A-Z]{2}[\\/][^\\/]*[\\/](.+?)[\\/]?(?=\s+(?:MCC|\d{2}\.\d{2}\.\d{2})|,|$)/i;
function alfa(raw: string, kop: number): Described | null {
  // номер операции из 16 знаков похож на телефон, поэтому его убираем
  const t = raw
    .replace(/^Категория: [^.]*\.\s*/i, "")
    .replace(/(^|\s)[A-Z]\d{12,}(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let m: RegExpExecArray | null;
  if (ALFA_CARD.test(t)) {
    const mcc = /MCC ?:? ?(\d{4})/i.exec(t)?.[1];
    if (mcc === "6011" || /(?:снятие|выдача) наличн|\batm\b/i.test(t)) return { kind: "cash", place: "наличные", label: "Наличные" };
    // деньги, которые пришли на карту переводом, магазином не бывают
    if (kop > 0 && /^653[678]$/.test(mcc ?? "")) {
      const trade = /individual|предприн/i.test(t);
      return { kind: "other", place: trade ? "перевод на карту от ип" : "перевод на карту", label: trade ? "Перевод на карту от ИП" : "Перевод на карту" };
    }
    const at = ALFA_PLACE.exec(t);
    const place = at ? at[1].trim() : t.replace(/^.*?[+*]{4,}\d{4}[, ]*/, "").replace(/[, ]*MCC ?:? ?\d{4}.*$/i, "");
    return shop(kop > 0 ? "refund" : "shop", place, kop > 0 ? "Возврат" : "Оплата");
  }
  if ((m = /^перевод (?:от клиента|клиенту) (.+?)(?: по номеру \S+)?\.\s*(?:перевод|$)/i.exec(t))) {
    const who = person(m[1]);
    if (who) return { ...who, bank: "Альфа-Банк" };
  }
  // «Перевод C1… из ПАО Сбербанк по номеру телефона от отправителя Иван И. Без НДС.»
  if ((m = /из (.+?) по номеру телефона от отправителя (.+?)\.? ?(?:без ндс|$)/i.exec(t))) {
    const who = person(`${m[2]}., ${m[1]}`);
    if (who) return who;
  }
  if (/между (?:своими )?счетами/i.test(t)) {
    return { kind: "own", place: "между своими счетами", label: "Между своими счетами", inside: true };
  }
  if (/^иной перевод/i.test(t)) return { kind: "other", place: "перевод по реестру", label: "Перевод по реестру" };
  if ((m = /^платеж .*?получатель (.+)$/i.exec(t))) return shop("shop", m[1].replace(/\.$/, ""), "Оплата");
  if ((m = /^платеж в пользу ([^,]+)/i.exec(t))) return shop("shop", m[1], "Оплата");
  if ((m = /^платеж в (.+?) через систему быстрых/i.exec(t))) return shop("shop", m[1], "Оплата по QR");
  if (/систем\S* быстрых платежей|(?:^|\s)сбп(?:\s|$)|по номеру телефона/i.test(t)) return byPhone(t, kop);
  if (kop > 0 && /заработн|зарплат|аванс/i.test(t)) return { kind: "other", place: "зарплата", label: "Зарплата" };
  if (kop > 0 && /cash ?back|^выплата за операции покупок|за наш сч[её]т/i.test(t)) {
    return { kind: "cashback", place: "кешбэк", label: "Кешбэк" };
  }
  return null;
}

// ----- Расчётный счёт -----
// Банк называет вторую сторону прямо, поэтому перевод себе здесь не догадка, а
// заказчик точно не я. Назначение платежа люди пишут сами («сайт для кафе»), место
// по нему не узнаём.
function businessRow(side: Side, kop: number, bank: BankId): Described {
  const { name, why } = side;
  const from = side.bank ? { bank: side.bank } : {};
  if (CASH.test(why) && (side.self || /банк/i.test(name))) return { kind: "cash", place: "наличные", label: "Наличные" };
  if (side.self) return { kind: "own", place: "между своими счетами", label: "Между своими счетами", mine: true, ...from };
  // «Иной перевод … по //Реестру// от … № …»: банк назван вместо получателя, а кому
  // ушло, видно по тому же номеру в выписке карты
  if (/^иной перевод|\/\/реестру\/\//i.test(why)) return { kind: "other", place: "перевод по реестру", label: "Перевод по реестру", ...from };
  const mine = false;
  if (/\d{4,6}[+*]{4,}\d{4}/.test(why)) {
    const mcc = /MCC ?:? ?(\d{4})/i.exec(why)?.[1];
    return { ...describe(why.replace(/\*{4,}/, "++++"), kop, { bank, ...(mcc ? { mcc } : {}) }), mine };
  }
  if (/банк/i.test(name)) {
    if (kop < 0 && /комисси|плата за|абонент|обслуживани|пакет|тариф/i.test(why)) {
      return { kind: "fee", place: "комиссия", label: "Комиссия банка", mine };
    }
    if (kop > 0 && /процент/i.test(why)) return { kind: "interest", place: "проценты", label: "Проценты", mine };
    if (kop > 0 && /к[еэ]шб[еэ]к|cash ?back|бонус/i.test(why)) return { kind: "cashback", place: "кешбэк", label: "Кешбэк", mine };
    if (/кредит|займ|погашени|задолженност|овердрафт/i.test(why)) {
      return { kind: "credit", place: placeKey(why).slice(0, 60), label: "Кредит", mine };
    }
  }
  const full = fullPerson(name);
  if (full) return { kind: "person", ...named(full), mine, ...from };
  const org = orgLabel(name);
  const known = kop < 0 ? findKnown(name) : undefined;
  if (kop > 0 && /^возврат/i.test(why)) return { kind: "refund", place: placeKey(org), label: `Возврат, ${org}`, mine };
  return { kind: kop < 0 ? "shop" : "other", place: placeKey(org) || "без имени", label: known?.label ?? org, mine };
}

// «ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "РОМАШКА"» → «Ромашка»
const FORMS =
  /(^|[\s"«(])(?:ооо|оао|зао|пао|нао|ао|ано|нко|общество с ограниченной ответственностью|(?:публичное |непубличное |открытое |закрытое )?акционерное общество|автономная некоммерческая организация)(?=[\s"»)]|$)/gi;
function orgLabel(raw: string): string {
  const quoted = /[«"“„]([^«»"“”„]{2,})[»"”]/.exec(raw)?.[1];
  const name = (quoted ?? raw.split("//")[0].replace(FORMS, "$1").replace(/[«»"“”„]/g, " ")).replace(/\s+/g, " ").trim();
  const calm = /\p{Ll}/u.test(name) ? name : name.toLowerCase();
  const short = calm.length > 40 ? `${calm.slice(0, 40).replace(/\s+\S*$/, "")}` : calm;
  return short ? short[0].toUpperCase() + short.slice(1) : "Без имени";
}

// Под этими словами банк печатает всех подряд: «Пополнение. Система быстрых
// платежей», «Перевод из T-Bank». Запоминать по ним нечего, вчера это был заказчик, а
// сегодня друг
const NAMELESS = /^(?:(?:система быстрых платежей|через сбп|перевод (?:из|в|сбп|без имени|на карту))(?=[\s.]|$)|(?:перевод|пополнение|поступление|списание)$)/;
export const isNameless = (place: string): boolean => NAMELESS.test(place) && !place.includes("··");

// Вид и имя по одному ключу места. Нужны для записей прошлых загрузок, где кроме
// ключа ничего не сохранилось
export function kindOfPlace(place: string): MoveKind {
  if (place === "наличные") return "cash";
  if (place === "проценты") return "interest";
  if (place === "кешбэк") return "cashback";
  if (place === "комиссия") return "fee";
  if (/^(?:себе(?:,|$)|между своими счетами|собственные средства)/.test(place)) return "own";
  if (/^(?:кредит ··|кредитная карта|сплит$|погашени)/.test(place)) return "credit";
  if (isNameless(place) || /^(?:перевод|договор) /.test(place)) return "other";
  if (/^\p{L}{2,}(?: \p{L}{2,}){0,2} \p{L}$/u.test(place) && !/^ип /.test(place)) return "person";
  return "shop";
}

export function labelOfPlace(place: string, income: boolean): string {
  const kind = kindOfPlace(place);
  if (kind === "person") return personLabel(place);
  if (/^(?:система быстрых платежей|через сбп)/.test(place)) return income ? "Пополнение без имени" : "Перевод без имени";
  const bank = /^(перевод (?:из|в)|себе,) (.+)$/.exec(place);
  if (bank) return `${bank[1][0].toUpperCase()}${bank[1].slice(1)} ${title(bank[2])}`;
  const known = kind === "shop" ? findKnown(place) : undefined;
  return known?.label ?? (place ? place[0].toUpperCase() + place.slice(1) : "");
}

// ----- Общие слова и Яндекс -----
// По лицевому счёту платят и за квартиру, и за почту для сайта. Квартиру выдаёт «за
// период». Сам номер в записи не нужен
const BY_NUMBER = /^(?:оплата|плат[её]ж) по (?:qr )?лс[-\s№]*\d/i;

function common(t: string, kop: number): Described {
  let m: RegExpExecArray | null;

  // «Перевод между счетами одного клиента»: второй счёт в этом же банке
  if (/перевод между (своими )?счетами/i.test(t)) {
    const inside = /одного клиента/i.test(t) ? { inside: true } : {};
    return { kind: "own", place: "между своими счетами", label: "Между своими счетами", ...inside };
  }
  if ((m = /^погашение .* по договору № ?(\S*?(\d{4}))$/i.exec(t))) {
    // «КС…» это кредитная карта, «CL…» кредит. Номер целиком дальше не идёт
    return /^[кk][сc]/i.test(m[1])
      ? { kind: "credit", place: "кредитная карта", label: "Кредитная карта", card: true }
      : { kind: "credit", place: `кредит ··${m[2]}`, label: `Кредит ··${m[2]}`, loan: m[2] };
  }
  if ((m = /^(?:возврат|отмена)(?: (?:операции|оплаты|покупки|платежа|товаров и услуг|средств|в|через сбп\.?))*[\s,:.]*(.*)$/i.exec(t))) {
    const from = m[1].replace(/^(?:сбп|сбер)(?: qr)?\s*/i, "").replace(/^\(|\)$/g, "").replace(/^оплата товаров и услуг /i, "");
    const d = shop("refund", from, "Возврат");
    return { ...d, label: d.label === "Возврат" ? d.label : `Возврат, ${d.label}` };
  }
  // «Оплата по ЛС 5000… за период 202601», «Платеж по QR ЛС-5000…» у Альфы
  if (BY_NUMBER.test(t)) {
    return /за период/i.test(t)
      ? { kind: "shop", place: "коммуналка", label: "Коммуналка" }
      : { kind: "shop", place: "по лицевому счету", label: "По лицевому счёту" };
  }
  if ((m = /^(?:входящий|исходящий) перевод (?:по )?сбп[\s,]*(.*)$/i.exec(t))) {
    return person(m[1]) ?? shop("other", m[1], "Перевод СБП");
  }
  if ((m = /^(?:входящий|исходящий)?\s*перевод по номеру (?:карты|телефона|сч[её]та|договора)[\s,(]*(.*?)\)?$/i.exec(t))) {
    return person(m[1]) ?? shop("other", m[1], kop > 0 ? "Поступление" : "Перевод");
  }
  if ((m = /^(?:оплата|покупка)(?: по| через)? (?:сбп|сбер)(?: qr| bluetooth)?[\s,(]*(.*?)\)?$/i.exec(t))) {
    return shop("shop", m[1], "Оплата по QR");
  }
  if ((m = /^(?:оплата|покупка)(?: товаров и услуг| товаров| услуг)?[\s,:]+(.*)$/i.exec(t))) {
    return shop("shop", m[1], "Оплата");
  }
  if (CASH.test(t)) return { kind: "cash", place: "наличные", label: "Наличные" };
  if (/к[еэ]шб[еэ]к|балл/i.test(t)) return { kind: "cashback", place: "кешбэк", label: "Кешбэк" };
  if (/процент/i.test(t) && kop > 0) return { kind: "interest", place: "проценты", label: "Проценты" };
  if (/сплит/i.test(t)) return { kind: "credit", place: "сплит", label: "Сплит" };
  if (/кредит|погашени|задолженност|займ|рассрочк/i.test(t)) {
    return { kind: "credit", place: placeKey(t).slice(0, 60), label: "Кредит" };
  }
  if (/комисси|(?:^|\s)плата за/i.test(t)) return { kind: "fee", place: "комиссия", label: "Комиссия банка" };
  if ((m = /^(?:входящий|исходящий)?\s*(?:внутрибанковский )?перевод[\s,]+(?:на |от )?(.*)$/i.exec(t))) {
    return person(m[1]) ?? shop("other", m[1], "Перевод");
  }
  return shop("other", t, kop > 0 ? "Поступление" : "Списание");
}

// ----- Имена -----
// Банк печатает паспортное имя, в долгах и заметках его пишут по-домашнему
const SHORT_NAMES: Record<string, string> = {
  боря: "борис", макс: "максим", вова: "владимир", володя: "владимир", толик: "анатолий", толя: "анатолий",
  саша: "александр", саня: "александр", леша: "алексей", леха: "алексей", дима: "дмитрий", димон: "дмитрий",
  женя: "евгений", коля: "николай", миша: "михаил", паша: "павел", сережа: "сергей", серега: "сергей",
  юра: "юрий", рома: "роман", костя: "константин", гоша: "георгий", жора: "георгий", влад: "владислав",
  стас: "станислав", слава: "вячеслав", тема: "артем", андрюха: "андрей", кирюха: "кирилл", илюха: "илья",
  федя: "федор", гриша: "григорий", леня: "леонид", витя: "виктор", петя: "петр", ваня: "иван", валера: "валерий",
  настя: "анастасия", катя: "екатерина", лена: "елена", оля: "ольга", таня: "татьяна", наташа: "наталья",
  маша: "мария", аня: "анна", даша: "дарья", света: "светлана", ира: "ирина", юля: "юлия", ксюша: "ксения",
  вика: "виктория", рита: "маргарита", соня: "софья", лиза: "елизавета", галя: "галина", люда: "людмила",
  люба: "любовь", надя: "надежда", оксана: "оксана", лера: "валерия", поля: "полина", алла: "алла",
};

// «Борис К.» у банка и «Боря» у владельца. Фамилию сверяем, если она есть с
// обеих сторон
export function sameName(bankName: string, note: string): boolean {
  const words = (x: string) => lower(x).replace(/[^\p{L}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const [b, ...bRest] = words(bankName);
  const [n, ...nRest] = words(note);
  if (!b || !n || n.length < 2) return false;
  const formal = SHORT_NAMES[n] ?? n;
  // «саша» и «женя» бывают женскими: александра, евгения, валерия
  if (b !== formal && !(formal !== n && (b === `${formal}а` || b === formal.replace(/[йь]$/, "я")))) return false;
  const last = nRest[nRest.length - 1];
  if (!last || !bRest.length) return true;
  return bRest.some((w) => w.startsWith(last) || last.startsWith(w));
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
