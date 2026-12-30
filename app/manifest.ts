import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Refill-spot - 무한리필 가게 찾기",
    short_name: "Refill-spot",
    description: "주변의 무한리필 가게를 쉽게 찾아보세요",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    background_color: "#ffffff",
    theme_color: "#FF5722",
    icons: [
      {
        src: "/pwa/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/pwa/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/pwa/maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icon",
        sizes: "32x32",
        type: "image/png",
      },
      {
        src: "/apple-icon",
        sizes: "180x180",
        type: "image/png",
      },
    ],
    screenshots: [
      {
        src: "/pwa/screenshots/map-mobile.jpg",
        sizes: "390x844",
        type: "image/jpeg",
        form_factor: "narrow",
        label: "강남역 주변 무한리필 가게를 지도에서 찾는 화면",
      },
      {
        src: "/pwa/screenshots/store-mobile.jpg",
        sizes: "390x844",
        type: "image/jpeg",
        form_factor: "narrow",
        label: "가게 사진과 주소, 메뉴 가격을 확인하는 화면",
      },
      {
        src: "/pwa/screenshots/map-desktop.jpg",
        sizes: "1440x900",
        type: "image/jpeg",
        form_factor: "wide",
        label: "강남역 주변 가게 목록과 지도를 함께 보는 화면",
      },
    ],
  };
}
