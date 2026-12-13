import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import path from "path";

// https://vite.dev/config/
export default defineConfig({
    // Names the build, so data saved on the device by an older one is dropped.
    define: { __BUILD_ID__: JSON.stringify(new Date().toISOString()) },
    plugins: [
        react(),
        VitePWA({
            registerType: "autoUpdate",
            includeAssets: ["favicon.svg", "apple-touch-icon.png"],
            manifest: {
                name: "Helf - Health & Fitness Tracker",
                short_name: "Helf",
                description:
                    "Track workouts, progression, and body composition",
                theme_color: "#f97316",
                background_color: "#1a1a1a",
                display: "standalone",
                // Deliberately not locked. `orientation: "portrait"` pins the
                // *installed* app to portrait, and nothing on the device can
                // override it — not rotating the phone, not the OS rotation
                // lock being off. The layout is width-driven and simply lands
                // on the desktop sidebar in landscape. Leave this as "any".
                orientation: "any",
                scope: "/",
                start_url: "/",
                icons: [
                    {
                        src: "pwa-192x192.png",
                        sizes: "192x192",
                        type: "image/png",
                    },
                    {
                        src: "pwa-512x512.png",
                        sizes: "512x512",
                        type: "image/png",
                    },
                    {
                        src: "pwa-512x512.png",
                        sizes: "512x512",
                        type: "image/png",
                        purpose: "any maskable",
                    },
                ],
            },
            workbox: {
                globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
                // /download/helf.apk is a link click, i.e. a navigation, and
                // the precached index.html would otherwise answer it: the
                // user would get the app's own page instead of the APK.
                navigateFallbackDenylist: [/^\/download\//],
                runtimeCaching: [
                    {
                        urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                        handler: "CacheFirst",
                        options: {
                            cacheName: "google-fonts-cache",
                            expiration: {
                                maxEntries: 10,
                                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                            },
                            cacheableResponse: {
                                statuses: [0, 200],
                            },
                        },
                    },
                    {
                        urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                        handler: "CacheFirst",
                        options: {
                            cacheName: "gstatic-fonts-cache",
                            expiration: {
                                maxEntries: 10,
                                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                            },
                            cacheableResponse: {
                                statuses: [0, 200],
                            },
                        },
                    },
                    {
                        // Not /api/health: it is asked "is Helf reachable
                        // right now", and a cached 200 answers yes while
                        // offline — which is when the scale drain asks it.
                        // Nor bloodwork: lab results are not kept on the
                        // device (lib/queryPersistence.ts).
                        urlPattern: /\/api\/(?!(?:health|bloodwork)\b).*/i,
                        handler: "NetworkFirst",
                        options: {
                            cacheName: "api-cache",
                            expiration: {
                                maxEntries: 50,
                                maxAgeSeconds: 60 * 5, // 5 minutes
                            },
                            cacheableResponse: {
                                statuses: [0, 200],
                            },
                            networkTimeoutSeconds: 10,
                        },
                    },
                ],
            },
            devOptions: {
                enabled: true,
                type: "module",
                suppressWarnings: true,
            },
        }),
    ],
    resolve: {
        alias: {
            "@": path.resolve(__dirname, "./src"),
        },
    },
    server: {
        port: 5173,
        host: true,
        // `true` disables the host check, so any Host header gets in — a
        // tunnel, a LAN name, a raw IP. The check is there to stop DNS
        // rebinding: a page on some other site resolving to 127.0.0.1 and
        // reading source off this server. That needs a dev server listening
        // and a browser on the same machine, and this one is a personal app
        // on a home network, so the trade is worth never hitting the block
        // again. Revert to a host list before exposing this any wider.
        allowedHosts: true,
        proxy: {
            "/api": {
                target: "http://localhost:8000",
                changeOrigin: true,
            },
        },
    },
});
