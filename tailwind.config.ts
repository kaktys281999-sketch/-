import type { Config } from "tailwindcss";

// Цвета, радиусы и движение только из темы приложения (app/fin-theme.css), шрифты
// из токенов ERG (app/erg-tokens.css). Здесь одни ссылки на переменные: тёмная
// тема переключает их сама, поэтому в разметке не нужны пары «светлый, dark:».
// Имена классов прежние (paper, ink, dim, line…), значения теперь в облике Copilot.
const v = (name: string) => `var(--${name})`;

const config: Config = {
  darkMode: ["selector", '[data-theme="dark"]'],
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        accent: {
          DEFAULT: v("fin-accent"),
          text: v("fin-accent-text"),
          soft: v("fin-accent-soft"),
          "soft-text": v("fin-accent-soft-text"),
        },
        "on-accent": v("fin-on-accent"),
        ink: {
          DEFAULT: v("fin-ink"),
          2: v("fin-ink-2"),
        },
        dim: v("fin-dim"),
        edge: v("fin-edge"),
        line: v("fin-line"),
        paper: v("fin-card"),
        bg: v("fin-bg"),
        inset: v("fin-inset"),
        // смысл: доход и «в пределах», перерасход и просрочка, внимание
        pos: {
          DEFAULT: v("fin-pos"),
          fill: v("fin-pos-fill"),
          soft: v("fin-pos-soft"),
        },
        neg: {
          DEFAULT: v("fin-neg"),
          fill: v("fin-neg-fill"),
          soft: v("fin-neg-soft"),
        },
        warn: {
          DEFAULT: v("fin-warn"),
          fill: v("fin-warn-fill"),
          soft: v("fin-warn-soft"),
        },
        "on-fill": v("fin-on-fill"),
      },
      fontFamily: {
        sans: [v("t")],
        display: [v("d")],
        mono: [v("m")],
      },
      borderRadius: {
        block: v("fin-r-card"),
        card: v("fin-r-row"),
        control: v("fin-r-row"),
        tag: v("fin-r-tag"),
        button: v("fin-r-button"),
      },
      transitionDuration: {
        fast: "160ms",
        fin: v("fin-dur"),
      },
      transitionTimingFunction: {
        fin: v("fin-ease"),
      },
    },
  },
  plugins: [],
};

export default config;
