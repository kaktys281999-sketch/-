import type { Config } from "tailwindcss";

// Цвета, шрифты и радиусы только из ролей ERG (app/erg-tokens.css). Здесь
// одни ссылки на переменные, значений нет: тёмная тема переключает роли сама,
// поэтому в разметке не нужны пары «светлый цвет, dark: тёмный цвет».
// Имена совпадают с ролями ERG: одно имя на одно значение во всех носителях.
const role = (name: string) => `var(--${name})`;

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
          DEFAULT: role("accent"),
          text: role("accent-text"),
          hover: role("accent-hover"),
          dark: role("accent-dark"),
          bright: role("accent-bright"),
          pastel: role("accent-pastel"),
          soft: role("accent-soft"),
          "soft-text": role("accent-soft-text"),
        },
        "on-accent": role("on-accent"),
        amber: {
          DEFAULT: role("amber"),
          text: role("amber-text"),
          pastel: role("amber-pastel"),
          soft: role("amber-soft"),
        },
        ink: {
          DEFAULT: role("ink"),
          2: role("ink-2"),
        },
        dim: role("dim"),
        edge: role("edge"),
        line: role("line"),
        paper: role("paper"),
        bg: role("bg"),
        success: {
          DEFAULT: role("success"),
          soft: role("success-soft"),
        },
        danger: {
          DEFAULT: role("danger"),
          soft: role("danger-soft"),
        },
      },
      fontFamily: {
        sans: [role("t")],
        display: [role("d")],
        mono: [role("m")],
      },
      borderRadius: {
        control: "var(--erg-radius-control)",
        card: "var(--erg-radius-card)",
        block: "var(--erg-radius-block)",
      },
      transitionDuration: {
        fast: "var(--m-fast)",
        quick: "var(--m-quick)",
      },
    },
  },
  plugins: [],
};

export default config;
