import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Финансы — личный трекер",
    short_name: "Финансы",
    description: "Личный финансовый трекер",
    start_url: "/",
    display: "standalone",
    // Краска, экран запуска того же цвета, что значок
    background_color: "#1711a8",
    theme_color: "#1711a8",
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
