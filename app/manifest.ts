import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Финансы — личный трекер",
    short_name: "Финансы",
    description: "Личный финансовый трекер",
    start_url: "/",
    display: "standalone",
    // Копия --fin-bg тёмной темы (app/fin-theme.css), экран запуска под тему по умолчанию
    background_color: "#000814",
    theme_color: "#000814",
    orientation: "portrait",
    lang: "ru",
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-maskable.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
