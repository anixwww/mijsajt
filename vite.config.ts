import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {compression} from 'vite-plugin-compression2';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        includeAssets: [
          'favicon.ico',
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          name: 'Андрій Даньків — Письменник',
          short_name: 'Андрій Даньків',
          description:
            'Офіційний сайт письменника Андрія Даньківа: поезія, мала і велика проза, БДК (Будда дивиться кіно) та крамниця електронних книг.',
          theme_color: '#181818',
          background_color: '#181818',
          display: 'standalone',
          lang: 'uk',
          start_url: '/',
          icons: [
            {src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png'},
            {src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png'},
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: [
            '**/pwa-*.png',
            '**/apple-touch-icon.png',
            '**/og-image.jpg',
            '**/assets/aistudio/**',
            '**/assets/AuthorStudioModal-*.js',
            '**/assets/Studio*.js',
            '**/assets/BehaviorAnalyticsTab-*.js',
            '**/assets/vendor-recharts-*.js',
            '**/assets/vendor-d3-*.js',
            // Keep code-split sections out of the install-time precache; CacheFirst below
            // stores them after the user actually opens a section.
            '**/assets/PoetrySection-*.js',
            '**/assets/ProseSection-*.js',
            '**/assets/BlogSection-*.js',
            '**/assets/StoreSection-*.js',
            '**/assets/SongsWindow-*.js',
            '**/assets/AppOverlays-*.js',
            '**/assets/PoetrySpaceBackdrop-*.js',
            '**/assets/GlobalChatModal-*.js',
            '**/assets/CartLibraryDrawer-*.js',
            '**/assets/GuestAuthModal-*.js',
            '**/assets/TelegramVerifyModal-*.js',
            '**/assets/UserLeaderboardModal-*.js',
            '**/assets/UserPublishedWorksModal-*.js',
            '**/assets/SubmitPoemModal-*.js',
            '**/assets/SubmitProseModal-*.js',
            '**/assets/PoemSoundCloudPlayer-*.js',
            '**/assets/ReviewsBlock-*.js',
            '**/assets/ProseLightboxModal-*.js',
            '**/assets/ChatSearchBar-*.js',
            '**/assets/ChatModerationPanel-*.js',
            '**/assets/SongProposeTab-*.js',
            '**/assets/SongCollectionEditor-*.js',
          ],
          importScripts: ['/sw-notifications.js'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [
            /^\/api\//,
            /^\/ws\//,
            /^\/uploads\//,
            /^\/robots\.txt$/,
            /^\/sitemap\.xml$/,
          ],
          cleanupOutdatedCaches: true,
          clientsClaim: false,
          skipWaiting: false,
          runtimeCaching: [
            {
              urlPattern: /\/assets\/(?:PoetrySection|ProseSection|BlogSection|StoreSection|SongsWindow|AppOverlays|PoetrySpaceBackdrop|GlobalChatModal|CartLibraryDrawer|GuestAuthModal|TelegramVerifyModal|UserLeaderboardModal|UserPublishedWorksModal|SubmitPoemModal|SubmitProseModal|PoemSoundCloudPlayer|ReviewsBlock|ProseLightboxModal|ChatSearchBar|ChatModerationPanel|SongProposeTab|SongCollectionEditor)-[^/]+\.js$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'lazy-section-assets',
                expiration: {
                  maxEntries: 40,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https?:\/\/[^/]+\/api\/(?:home|catalog)(?:\?.*)?$/i,
              handler: 'NetworkFirst',
              options: {
                cacheName: 'api-public-network-first',
                networkTimeoutSeconds: 4,
                expiration: {
                  maxEntries: 8,
                  maxAgeSeconds: 60 * 60 * 24,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https?:\/\/[^/]+\/api\/.*/i,
              handler: 'NetworkOnly',
            },
          ],
        },
      }),
      compression({
        algorithms: ['gzip', 'brotliCompress'],
        threshold: 512,
        skipIfLargerOrEqual: true,
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
      dedupe: ['react', 'react-dom'],
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'motion/react',
        'zustand',
        'react-window',
        'recharts',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        'firebase/messaging',
        'firebase/app-check',
      ],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    build: {
      // Lazy @firebase/firestore chunk is ~584 KB minified; keep threshold just above it
      // so real chunk regressions still trigger build warnings.
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalizedId = id.replace(/\\/g, '/');
            if (/\/node_modules\/(react|react-dom|scheduler|zustand)\//.test(normalizedId)) {
              return 'vendor-react';
            }
            if (/\/node_modules\/react-window\//.test(normalizedId)) {
              return 'vendor-react-window';
            }
            if (/\/node_modules\/(d3-|victory-vendor)/.test(normalizedId)) {
              return 'vendor-d3';
            }
            if (
              /\/node_modules\/(recharts|recharts-scale|react-redux|@reduxjs\/toolkit|redux|redux-thunk|reselect|immer|es-toolkit|decimal\.js-light|eventemitter3|tiny-invariant|use-sync-external-store|react-is|lodash\.)/.test(
                normalizedId
              )
            ) {
              return 'vendor-recharts';
            }
            if (/\/node_modules\/(firebase\/auth|@firebase\/auth)/.test(normalizedId)) {
              return 'vendor-firebase-auth';
            }
            if (
              /\/node_modules\/(firebase\/firestore|@firebase\/firestore|@firebase\/webchannel-wrapper)/.test(
                normalizedId
              )
            ) {
              return 'vendor-firebase-firestore';
            }
            if (
              /\/node_modules\/(firebase\/messaging|@firebase\/messaging|@firebase\/installations)/.test(
                normalizedId
              )
            ) {
              return 'vendor-firebase-messaging';
            }
            if (/\/node_modules\/(firebase\/app-check|@firebase\/app-check)/.test(normalizedId)) {
              return 'vendor-firebase-appcheck';
            }
            if (/\/node_modules\/(firebase|@firebase)\//.test(normalizedId)) {
              return 'vendor-firebase-core';
            }
            if (/\/node_modules\/(motion|framer-motion|motion-dom|motion-utils)\//.test(normalizedId)) {
              return 'vendor-motion';
            }
            if (/\/node_modules\/lucide-react\//.test(normalizedId)) {
              return 'vendor-icons';
            }
          },
        },
      },
    },
  };
});
