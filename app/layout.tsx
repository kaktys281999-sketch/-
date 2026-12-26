import type { Metadata, Viewport } from "next";
import "./stil/erg.css";
import "./stil/klavishi.css";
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
  // Лист. Скрипт темы перекрашивает под выбранную, копия роли --erg-bg из app/stil/erg.css
  themeColor: "#f7f8fd",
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
        {/* ход клавиши и кадры заранее, общий файл стиля */}
        <script src="/stil/klavishi.js" defer />
      </body>
    </html>
  );
}
