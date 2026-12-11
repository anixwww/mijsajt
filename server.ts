import 'dotenv/config';
import compression from 'compression';
import express, { type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { applyCloudTelegramBotToken, registerTelegramBotRoutes } from './src/api/telegramBot.ts';
import { ensureWeeklyWinnersUpToDate } from './server/weeklyHighlights.ts';
import {
  cloudSyncState,
  backupReferencedLocalMediaToFirestore,
  getServerFirestoreAccessToken,
  hydrateAnalyticsFromFirestore,
  hydrateAdminDonationsFromFirestore,
  hydrateAdminOrdersFromFirestore,
  hydrateAdminPoemSubmissionsFromFirestore,
  hydrateAdminProseSubmissionsFromFirestore,
  hydrateAdminSecretsFromFirestore,
  hydrateAdminSiteFeedbackFromFirestore,
  hydrateAdminSongSubmissionsFromFirestore,
  hydrateSongsSliceIfEmptyFromFirestore,
  isFirestoreQuotaBlocked,
  isFirestorePersistenceActive,
  reconcileSongLikesFromAccounts,
  syncAdminTelegramTokenToFirestore,
  syncDatabaseToFirestoreDetailed,
  syncPendingDonationsAndOrdersToFirestore,
} from './server/firestoreSync.ts';
import {
  DATA_DIR,
  checkRateLimit,
  clearFlushedPendingFirestoreSync,
  ensureDatabase,
  ensurePostgresDatabaseHydrated,
  getClientIpHash,
  getCatalogRevision,
  registerPostPostgresHydrateHook,
  registerUploadRoutes,
  saveDatabase,
  syncRuntimeSets,
  shouldHydrateCatalogFromFirestore,
  verifySameOrigin,
} from './server/db.ts';
import {
  getPostgresSecret,
  isPostgresActiveRuntime,
  setPostgresSecret,
} from './server/postgresStore.ts';
import {
  createAuthenticatedGuestPreBodyMiddleware,
  createBlockedAccountGuardMiddleware,
  decodeBase64UrlJson,
  ensureAllPublicStateHydrated,
  extractBearerToken,
  getCachedAdminToken,
  registerAuthRoutes,
} from './server/auth.ts';
import {
  createBadgeLookup,
  ensureAvailableAuthorPhotos,
  registerCatalogRoutes,
} from './server/catalog.ts';
import {
  ensurePersonalWebhookRegistered,
  hydratePaymentIntentsStateFromCloud,
  reconcileMonobankJarIfConfigured,
  refreshMonobankAcquiringCapability,
  registerPaymentRoutes,
} from './server/payments.ts';
import {
  registerAuthorMiddlewareAndRawRoutes,
  registerAuthorRoutes,
} from './server/author.ts';
import {
  attachChatWebSocket,
  broadcastGlobalChatRefresh,
  registerChatRoutes,
} from './server/chat.ts';
import { bumpSongsResponseVersion, registerSongsRoutes } from './server/songs.ts';
import { createSecurityMiddleware } from './server/security.ts';
import { emitProductionAlert, reportProductionError } from './server/monitoring.ts';
import { registerSeoRoutes, registerProductionFrontend } from './server/seoRoutes.ts';
import { schedulePaymentStateFirestoreSync } from './server/paymentState.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  let firebaseStateReady = false;
  if (process.env.NODE_ENV === 'production' && isPostgresActiveRuntime()) {
    throw new Error('Production persistence must use Firebase; PostgreSQL runtime is not supported.');
  }
  const portArgIndex = process.argv.indexOf('--port');
  const cliPort = portArgIndex >= 0 ? Number(process.argv[portArgIndex + 1]) : NaN;
  const PORT =
    (Number.isFinite(cliPort) && cliPort > 0 ? cliPort : 0) || Number(process.env.PORT) || 3000;

  if (isPostgresActiveRuntime()) {
    registerPostPostgresHydrateHook(async () => {
      const token = await getPostgresSecret('telegram_bot_token');
      if (token) {
        applyCloudTelegramBotToken(token);
      }
    });
  } else {
    const initialDb = ensureDatabase();
    void hydrateAnalyticsFromFirestore(initialDb)
      .then((changed) => {
        if (changed) {
          syncRuntimeSets(initialDb);
          saveDatabase(initialDb, {
            bumpCatalogRevision: false,
            flushDelayMs: 300,
            slices: ['analytics'],
          });
        }
      })
      .catch((err) => {
        console.error('Analytics hydration error:', err);
      });
    void shouldHydrateCatalogFromFirestore(initialDb);
    void (async () => {
      // Firestore is the single durable source of truth: retry initial hydration on startup.
      const delaysMs = [0, 1500, 3000, 6000, 12000];
      for (const delay of delaysMs) {
        if (isFirestoreQuotaBlocked()) return;
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        if (isFirestoreQuotaBlocked()) return;
        await ensureAllPublicStateHydrated(initialDb);
        if (
          process.env.NODE_ENV === 'production' &&
          isFirestorePersistenceActive() &&
          cloudSyncState.publicHydrated &&
          cloudSyncState.communityHydrated
        ) {
          firebaseStateReady = true;
          return;
        }
        if (
          (cloudSyncState.publicHydrated && cloudSyncState.communityHydrated) ||
          isFirestoreQuotaBlocked()
        ) return;
      }
      console.error('Initial catalog hydration did not complete after retries');
    })().catch((err) => {
      console.error('Initial catalog hydration error:', err);
    });
  }

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(createSecurityMiddleware(process.env.NODE_ENV === 'production'));
  app.use(compression({ threshold: 512 }));

  // In production, do not acknowledge any API mutation until the complete
  // database snapshot has been committed to Firebase. SQLite remains a cache.
  app.use((req: Request, res: Response, next) => {
    if (
      process.env.NODE_ENV !== 'production' ||
      !req.path.startsWith('/api') ||
      !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ||
      isPostgresActiveRuntime()
    ) {
      next();
      return;
    }

    const db = ensureDatabase();
    const initialRevision = getCatalogRevision();
    let initialSnapshot = '';
    try {
      initialSnapshot = JSON.stringify(db);
    } catch {
      initialSnapshot = `revision:${initialRevision}`;
    }
    const sendJson = res.json.bind(res);
    let handled = false;
    res.json = ((body: unknown) => {
      if (handled || res.statusCode >= 400) return sendJson(body);
      let changed = getCatalogRevision() !== initialRevision;
      if (!changed) {
        try {
          changed = JSON.stringify(ensureDatabase()) !== initialSnapshot;
        } catch {
          changed = true;
        }
      }
      if (!changed) return sendJson(body);

      handled = true;
      void (async () => {
        const token = (await getServerFirestoreAccessToken().catch(() => '')) ||
          getCachedAdminToken()?.token || '';
        if (!isFirestorePersistenceActive() || !token || isFirestoreQuotaBlocked()) {
          res.status(503);
          sendJson({ error: 'Зміну не збережено у Firebase. Спробуйте ще раз.' });
          return;
        }

        const sync = await syncDatabaseToFirestoreDetailed(db, token, undefined, undefined, {
          forceRefreshCollections: true,
        }).catch((err) => ({
          ok: false,
          failedGroups: [],
          error: err instanceof Error ? err.message : String(err),
        }));
        if (!sync.ok) {
          res.status(503);
          sendJson({ error: 'Firebase не підтвердив збереження зміни.', details: sync.error });
          return;
        }

        const pending = await syncPendingDonationsAndOrdersToFirestore(db, token);
        if (pending.flushedAny) {
          clearFlushedPendingFirestoreSync(db, {
            slices: pending.flushedSlices,
            donationIds: pending.flushedDonationIds,
            deletedDonationIds: pending.flushedDeletedDonationIds,
            songSubmissionIds: pending.flushedSongSubmissionIds,
            deletedSongSubmissionIds: pending.flushedDeletedSongSubmissionIds,
            poemSubmissionIds: pending.flushedPoemSubmissionIds,
            deletedPoemSubmissionIds: pending.flushedDeletedPoemSubmissionIds,
            proseSubmissionIds: pending.flushedProseSubmissionIds,
            deletedProseSubmissionIds: pending.flushedDeletedProseSubmissionIds,
            feedbackIds: pending.flushedFeedbackIds,
            deletedFeedbackIds: pending.flushedDeletedFeedbackIds,
            monobankDirty: pending.flushedMonobank,
            orderCodes: pending.flushedOrderCodes,
          });
        }
        if (db.pendingFirestoreSync) {
          res.status(503);
          sendJson({ error: 'Є зміни, які Firebase ще не підтвердив.' });
          return;
        }
        sendJson(body);
      })().catch((err) => {
        console.error('[persistence] Firebase write-through failed:', err);
        if (!res.headersSent) {
          res.status(503);
          sendJson({ error: 'Не вдалося підтвердити зміну у Firebase.' });
        }
      });
      return res;
    }) as typeof res.json;
    next();
  });

  // Permissions-Policy & no-store caching for payment, auth, and protected routes
  // Note: public GET /api/leaderboard and anonymous GET /api/chat/messages manage
  // Vary + stale-while-revalidate caching directly inside their respective modules.
  app.use((req: Request, res: Response, next) => {
    res.setHeader('Permissions-Policy', 'interest-cohort=()');
    if (
      req.path === '/api/catalog/me' ||
      req.path === '/api/songs/liked' ||
      req.path.startsWith('/api/songs/my-submissions') ||
      req.path.startsWith('/api/songs/submissions') ||
      req.path.startsWith('/api/payments') ||
      req.path.startsWith('/api/orders') ||
      req.path.startsWith('/api/author') ||
      req.path.startsWith('/api/auth') ||
      req.path.startsWith('/api/guest') ||
      req.path.startsWith('/api/users') ||
      req.path.startsWith('/api/user/notifications') ||
      req.path.startsWith('/api/poems/my-submissions') ||
      req.path.startsWith('/api/poems/submissions') ||
      /^\/api\/prose\/[^/]+\/(read|pdf|purchase)$/.test(req.path) ||
      /^\/api\/ebooks\/[^/]+\/download$/.test(req.path)
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }
    next();
  });

  // Do not serve production data until the Firebase-backed state has hydrated.
  // Cloud Run's startup probe retries this response while Firebase is unavailable.
  app.use((req: Request, res: Response, next) => {
    if (
      process.env.NODE_ENV === 'production' &&
      (req.path.startsWith('/api') || req.path.startsWith('/uploads')) &&
      !firebaseStateReady
    ) {
      res.status(503).setHeader('Retry-After', '5').json({ error: 'Дані Firebase ще завантажуються.' });
      return;
    }
    next();
  });

  // Author guard + raw binary + heavy admin JSON parsers MUST be mounted before global 100kb limit
  registerAuthorMiddlewareAndRawRoutes(app);

  // Explicit upload / long-prose endpoints that legitimately send up to 6 MB base64 images or 250k-char prose.
  // Pre-auth + same-origin guard runs BEFORE parsing large JSON bodies to block anonymous payload floods.
  const requireGuestPreBody = createAuthenticatedGuestPreBodyMiddleware();
  const uploadJsonParser = express.json({ limit: '10mb' });
  const proseSubmissionJsonParser = express.json({ limit: '1mb' });
  app.post('/api/poems/upload-image', requireGuestPreBody, uploadJsonParser);
  app.post('/api/prose/upload-image', requireGuestPreBody, uploadJsonParser);
  app.post('/api/guest/upload-avatar', requireGuestPreBody, uploadJsonParser);
  app.post('/api/prose/submissions', requireGuestPreBody, proseSubmissionJsonParser);
  app.put('/api/prose/submissions/:id', requireGuestPreBody, proseSubmissionJsonParser);

  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );

  // Lazy Cloud SQL PostgreSQL hydration on first incoming API/asset request
  app.use(async (req: Request, res: Response, next) => {
    if (isPostgresActiveRuntime() && (req.path.startsWith('/api') || req.path.startsWith('/uploads'))) {
      try {
        await ensurePostgresDatabaseHydrated();
      } catch (err) {
        reportProductionError('Lazy PostgreSQL hydration failed', err, { path: req.path });
        if (!res.headersSent) {
          res.status(503).json({ error: 'База даних тимчасово недоступна. Спробуйте ще раз.' });
        }
        return;
      }
    }
    next();
  });

  // Enforce site-wide user block across all mutating API requests carrying a session or Firebase token
  app.use(createBlockedAccountGuardMiddleware());

  // Domain route modules
  registerUploadRoutes(app);
  registerTelegramBotRoutes(app, {
    ensureDatabase,
    saveDatabase,
    dataDir: DATA_DIR,
    extractBearerToken,
    onSyncTelegramBotTokenToCloud: async (botToken, adminBearerToken) => {
      if (isPostgresActiveRuntime()) {
        await setPostgresSecret('telegram_bot_token', botToken);
        return true;
      }
      return syncAdminTelegramTokenToFirestore(botToken, adminBearerToken);
    },
    verifySameOrigin,
    checkRateLimit,
    getClientIpHash,
    decodeBase64UrlJson,
  });
  registerAuthRoutes(app, {
    createBadgeLookup,
    getBroadcastGlobalChatRefresh: () => broadcastGlobalChatRefresh,
  });
  registerCatalogRoutes(app);
  registerSongsRoutes(app);
  registerPaymentRoutes(app);
  registerAuthorRoutes(app);
  registerChatRoutes(app);
  registerSeoRoutes(app);

  const httpServer = http.createServer(app);
  attachChatWebSocket(httpServer);

  if (process.env.NODE_ENV !== 'production') {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : { server: httpServer },
        ...(hmrDisabled ? { ws: false } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    registerProductionFrontend(app, distPath);
  }

  app.use((err: unknown, req: Request, res: Response, _next: express.NextFunction) => {
    const errObj = err as { type?: string; status?: number; statusCode?: number } | null;
    const status = Number(errObj?.statusCode || errObj?.status || 0);
    if (errObj?.type === 'entity.too.large' || status === 413) {
      if (!res.headersSent) {
        res.status(413).json({ error: 'Розмір тіла запиту перевищує допустимий ліміт.' });
      }
      return;
    }
    if (errObj?.type === 'entity.parse.failed' || status === 400) {
      if (!res.headersSent) {
        res.status(400).json({ error: 'Некоректний формат JSON у запиті.' });
      }
      return;
    }
    reportProductionError('Unhandled Express request error', err, {
      method: req.method,
      path: req.path,
    });
    if (!res.headersSent) {
      res.status(500).json({ error: 'Внутрішня помилка сервера.' });
    }
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
    void (async () => {
      const db = isPostgresActiveRuntime()
        ? await ensurePostgresDatabaseHydrated()
        : ensureDatabase();
      if (!isPostgresActiveRuntime()) {
        await ensureAllPublicStateHydrated(db);
        await hydratePaymentIntentsStateFromCloud();
        schedulePaymentStateFirestoreSync();
        if (db.songs.length === 0 && db.songCollections.length === 0) {
          const supplementedSongs = await hydrateSongsSliceIfEmptyFromFirestore(db);
          if (supplementedSongs) {
            reconcileSongLikesFromAccounts(db);
            bumpSongsResponseVersion();
            saveDatabase(db, { slices: ['songs'] });
          }
        }
        if (!cloudSyncState.adminSecretsHydrated && !isFirestoreQuotaBlocked()) {
          const cachedAdminToken = getCachedAdminToken()?.token;
          const [
            secretsHydrated,
            ordersHydrated,
            donationsHydrated,
            songSubsHydrated,
            poemSubsHydrated,
            proseSubsHydrated,
            feedbackHydrated,
          ] = await Promise.all([
            hydrateAdminSecretsFromFirestore(db, cachedAdminToken, {
              onTelegramBotToken: applyCloudTelegramBotToken,
            }),
            hydrateAdminOrdersFromFirestore(db, cachedAdminToken),
            hydrateAdminDonationsFromFirestore(db, cachedAdminToken),
            hydrateAdminSongSubmissionsFromFirestore(db, cachedAdminToken || ''),
            hydrateAdminPoemSubmissionsFromFirestore(db, cachedAdminToken || ''),
            hydrateAdminProseSubmissionsFromFirestore(db, cachedAdminToken || ''),
            hydrateAdminSiteFeedbackFromFirestore(db, cachedAdminToken || ''),
          ]);
          if (
            secretsHydrated ||
            ordersHydrated ||
            donationsHydrated ||
            songSubsHydrated ||
            poemSubsHydrated ||
            proseSubsHydrated ||
            feedbackHydrated
          ) {
            const dirtySlices: Array<'meta' | 'poems' | 'prose' | 'products' | 'community' | 'songs'> = [];
            if (secretsHydrated) dirtySlices.push('meta', 'prose', 'products');
            if (poemSubsHydrated && !dirtySlices.includes('poems')) dirtySlices.push('poems');
            if (proseSubsHydrated && !dirtySlices.includes('prose')) dirtySlices.push('prose');
            if (donationsHydrated || feedbackHydrated) dirtySlices.push('community');
            if (songSubsHydrated) dirtySlices.push('songs');
            saveDatabase(db, {
              bumpCatalogRevision: false,
              slices: dirtySlices,
              ordersDirty: ordersHydrated,
            });
          }
        }
        const flushToken =
          getCachedAdminToken()?.token || (await getServerFirestoreAccessToken()) || '';
        if (flushToken && db.pendingFirestoreSync && !isFirestoreQuotaBlocked()) {
          const flushRes = await syncPendingDonationsAndOrdersToFirestore(db, flushToken).catch(
            () => null
          );
          if (flushRes?.flushedAny) {
            clearFlushedPendingFirestoreSync(db, {
              slices: flushRes.flushedSlices,
              donationIds: flushRes.flushedDonationIds,
              deletedDonationIds: flushRes.flushedDeletedDonationIds,
              songSubmissionIds: flushRes.flushedSongSubmissionIds,
              deletedSongSubmissionIds: flushRes.flushedDeletedSongSubmissionIds,
              poemSubmissionIds: flushRes.flushedPoemSubmissionIds,
              deletedPoemSubmissionIds: flushRes.flushedDeletedPoemSubmissionIds,
              proseSubmissionIds: flushRes.flushedProseSubmissionIds,
              deletedProseSubmissionIds: flushRes.flushedDeletedProseSubmissionIds,
              feedbackIds: flushRes.flushedFeedbackIds,
              deletedFeedbackIds: flushRes.flushedDeletedFeedbackIds,
              monobankDirty: flushRes.flushedMonobank,
              orderCodes: flushRes.flushedOrderCodes,
            });
          }
        }
      }
      if (
        process.env.NODE_ENV === 'production' &&
        isFirestorePersistenceActive() &&
        cloudSyncState.publicHydrated &&
        cloudSyncState.communityHydrated
      ) {
        firebaseStateReady = true;
      } else if (process.env.NODE_ENV === 'production') {
        throw new Error('Firebase state hydration did not complete; refusing to serve local-only data.');
      }
      await ensureAvailableAuthorPhotos(db);
      if (!isPostgresActiveRuntime() && isFirestorePersistenceActive()) {
        const mediaSyncToken = (await getServerFirestoreAccessToken().catch(() => '')) ||
          getCachedAdminToken()?.token || '';
        await backupReferencedLocalMediaToFirestore(db, mediaSyncToken, DATA_DIR);
      }
      const initialWeekly = ensureWeeklyWinnersUpToDate(db);
      if (initialWeekly.changed) {
        saveDatabase(db, { slices: ['poems', 'prose'] });
      }
      await refreshMonobankAcquiringCapability();
      await ensurePersonalWebhookRegistered(db);
      await reconcileMonobankJarIfConfigured(db, {
        autoFinalizePurchases: true,
        autoCreditDonations: true,
      });
    })().catch((err) => {
      reportProductionError('Initial public state hydration failed', err);
    });
    const jarReconcileTimer = setInterval(() => {
      void (async () => {
        const db = isPostgresActiveRuntime()
          ? await ensurePostgresDatabaseHydrated()
          : ensureDatabase();
        await reconcileMonobankJarIfConfigured(db, {
          autoFinalizePurchases: true,
          autoCreditDonations: true,
        });
      })().catch(() => {});
    }, 25_000);
    jarReconcileTimer.unref();
    const photoCheckTimer = setInterval(() => {
      void (async () => {
        const db = isPostgresActiveRuntime()
          ? await ensurePostgresDatabaseHydrated()
          : ensureDatabase();
        await ensureAvailableAuthorPhotos(db);
      })().catch((err) => {
        reportProductionError('Periodic author photo check failed', err);
      });
    }, 15 * 60 * 1000);
    photoCheckTimer.unref();
    const weeklyTimer = setInterval(() => {
      void (async () => {
        const db = isPostgresActiveRuntime()
          ? await ensurePostgresDatabaseHydrated()
          : ensureDatabase();
        const weeklyRes = ensureWeeklyWinnersUpToDate(db);
        if (weeklyRes.changed) {
          saveDatabase(db, { slices: ['poems', 'prose'] });
        }
      })().catch((err) => {
        reportProductionError('Periodic weekly rollover check failed', err);
      });
    }, 60 * 60 * 1000);
    weeklyTimer.unref();
  });
}

process.on('uncaughtException', (err) => {
  emitProductionAlert({
    alertType: 'UNHANDLED_SERVER_ERROR',
    severity: 'CRITICAL',
    message: 'Uncaught server exception',
    error: err,
  });
});

process.on('unhandledRejection', (reason) => {
  emitProductionAlert({
    alertType: 'UNHANDLED_SERVER_ERROR',
    severity: 'ERROR',
    message: 'Unhandled promise rejection',
    error: reason,
  });
});

startServer().catch((err) => {
  emitProductionAlert({
    alertType: 'UNHANDLED_SERVER_ERROR',
    severity: 'CRITICAL',
    message: 'Failed to start server',
    error: err,
  });
  process.exit(1);
});
