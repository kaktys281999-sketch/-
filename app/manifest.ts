import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Финансы — личный трекер",
    short_name: "Финансы",
    description: "Личный финансовый трекер",
    start_url: "/",
    display: "standalone",
    // Копия роли bg тёмной темы ERG (app/erg-tokens.css): экран запуска под тему по умолчанию
    background_color: "#0F1720",
    theme_color: "#0F1720",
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
