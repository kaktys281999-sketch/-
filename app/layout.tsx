import type { Metadata, Viewport } from "next";
import "./erg-tokens.css";
import "./erg-fonts.css";
import "./fin-theme.css";
import "./globals.css";
import { StoreProvider } from "@/lib/store";
import { THEME_SCRIPT } from "@/lib/theme";
import { PwaRegister } from "@/components/PwaRegister";
import { UpdatePrompt } from "@/components/UpdatePrompt";

export const metadata: Metadata = {
  title: "Финансы",
  description: "Личный финансовый трекер",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  // Под тёмную тему по умолчанию. Скрипт темы перекрашивает под выбранную.
  // Копия --fin-bg тёмной темы из app/fin-theme.css.
  themeColor: "#000814",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <PwaRegister />
        <StoreProvider>{children}</StoreProvider>
        <UpdatePrompt />
      </body>
    </html>
  );
}
