import type { MetadataRoute } from "next";
import { APP_NAME } from "@/lib/brand.ts";

// Lets iPhone "Add to Home Screen" open the app full-screen like an app.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_NAME,
    short_name: "Mail",
    start_url: "/",
    display: "standalone",
    background_color: "#FDFBF7",
    theme_color: "#004D2B",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      // Full-bleed with the envelope inside the middle 80%, so Android can crop it to any shape.
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
