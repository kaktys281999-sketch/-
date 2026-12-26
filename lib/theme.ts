export type Theme = "system" | "light" | "dark";

export const THEME_KEY = "finance-theme";

// Тема по умолчанию, пока пользователь не выбрал явно
export const DEFAULT_THEME: Theme = "system";

// Цвет строки состояния телефона под фон страницы. Копия роли --erg-bg из
// app/stil/erg.css (лист #f7f8fd, ночь #100b6b): в meta переменную не подставить.
const BAR_LIGHT = "#f7f8fd";
const BAR_DARK = "#100b6b";

// Тема включается атрибутом data-theme на <html>, как в дизайн-системе ERG:
// переменные fin-theme.css и вариант dark: в Tailwind смотрят на него.
// Скрипт применяет тему ДО первой отрисовки (вставляется в <head>), чтобы не
// было мигания. По умолчанию как на устройстве.
// Тег theme-color Next ставит в <head> позже скрипта, поэтому цвет строки
// состояния выставляется ещё раз, когда документ разобран.
export const THEME_SCRIPT = `(function(){var d=true;try{var t=localStorage.getItem('${THEME_KEY}')||'${DEFAULT_THEME}';d=t==='dark'||(t==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);}catch(e){}document.documentElement.setAttribute('data-theme',d?'dark':'light');function bar(){var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',d?'${BAR_DARK}':'${BAR_LIGHT}');}bar();document.addEventListener('DOMContentLoaded',bar);})();`;

export function getTheme(): Theme {
  if (typeof window === "undefined") return DEFAULT_THEME;
  const t = window.localStorage.getItem(THEME_KEY);
  return t === "light" || t === "dark" || t === "system" ? t : DEFAULT_THEME;
}

export function applyTheme(theme: Theme) {
  if (typeof window === "undefined") return;
  const dark =
    theme === "dark" ||
    (theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", dark ? BAR_DARK : BAR_LIGHT);
}

export function setTheme(theme: Theme) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(THEME_KEY, theme);
  applyTheme(theme);
}
