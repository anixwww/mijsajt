import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import {
  DEFAULT_AUTHOR_PHOTO_URL,
  DEFAULT_MONOBANK_CARD_LABEL,
  DEFAULT_MONOBANK_EMPTY_TEXT,
  DEFAULT_MONOBANK_MODAL_SUBTITLE,
  DEFAULT_MONOBANK_MODAL_TEXT,
  DEFAULT_MONOBANK_MODAL_TITLE,
  DEFAULT_SOCIAL_LINKS,
  type DonorRecord,
  type FeedbackRecord,
  type PoemSubmissionRecord,
  type RawBlogPost,
  type RawPoem,
  type RawProseWork,
  type RawStoreProduct,
  type SiteDatabase,
} from './seedData.ts';
import {
  normalizeHomeMarqueeConfig,
  normalizeHomeRepeatersConfig,
  type AdminNotificationItem,
  type AdminNotificationsResponse,
  type AdminSiteUserSummary,
  type AuthorAnalyticsReport,
  type InterviewLinkItem,
  type OrderRecord,
  type ProseAccessMode,
  type ProseChapter,
  type ProseStatus,
  type ProseTag,
  type ProseTagColor,
  type ProseWork,
  type SocialLinkItem,
} from '../src/types.ts';
import { computeProseWorkPages, countProseWords } from '../src/utils/prosePagination.ts';
import {
  getFirstFormattedExcerptLine,
  preserveFormattedText,
} from '../src/utils/textFormatting.ts';
import {
  extractYouTubeVideoId,
  getYouTubeThumbnailUrl,
  getYouTubeWatchUrl,
  isValidBlogPhotoUrl,
  stripBlogMediaTokens,
} from '../src/utils/blogMedia.ts';
import { applyCloudTelegramBotToken } from '../src/api/telegramBot.ts';
import { buildVisitStatisticsReport } from '../src/api/visitAnalytics.ts';
import { getWeekPeriodForDate } from './weeklyHighlights.ts';
import { broadcastChatEvent } from './chat.ts';
import {
  backupReferencedLocalMediaToFirestore,
  cloudSyncState,
  deleteDonationInFirestore,
  deletePoemSubmissionInFirestore,
  deletePrivateMediaAssetFromFirestore,
  deleteProseSubmissionInFirestore,
  deleteReviewsForTargetInFirestore,
  deleteSiteFeedbackInFirestore,
  deleteWeeklyHighlightInFirestore,
  getFirestoreSyncStatus,
  getServerFirestoreAccessToken,
  hydrateAnalyticsFromFirestore,
  hydrateAdditiveMissingStateFromFirestore,
  hydrateAdminDonationsFromFirestore,
  hydrateAdminOrdersFromFirestore,
  hydrateAdminPoemSubmissionsFromFirestore,
  hydrateAdminProseSubmissionsFromFirestore,
  hydrateAdminSecretsFromFirestore,
  hydrateAdminSiteFeedbackFromFirestore,
  hydrateAdminSongSubmissionsFromFirestore,
  hydratePublicCatalogFromFirestore,
  isFirestorePersistenceActive,
  isFirestoreQuotaBlocked,
  purgeActivityCollectionsInFirestore,
  purgeLeaderboardCollectionsInFirestore,
  queueDatabaseSyncToFirestore,
  reconcileFullDatabaseWithFirestore,
  reconcileSongLikesFromAccounts,
  saveMediaAssetToFirestore,
  savePrivateMediaAssetToFirestore,
  syncAdminMonobankStateToFirestore,
  syncDatabaseToFirestore,
  syncDonationToFirestore,
  syncPendingDonationsAndOrdersToFirestore,
  syncPoemSubmissionToFirestore,
  syncProseSubmissionToFirestore,
  syncSiteFeedbackToFirestore,
} from './firestoreSync.ts';
import {
  DATA_DIR,
  EBOOKS_DIR,
  PROSE_PDF_DIR,
  UPLOADS_DIR,
  clearFlushedPendingFirestoreSync,
  consumePendingCloudSyncSlices,
  createEmptyAnalytics,
  enqueuePendingFirestoreSync,
  ensureDatabase,
  fetchPinnedImageUrl,
  getCatalogRevision,
  inspectMissingMediaFiles,
  missingUploadCache,
  normalizeProseStatus,
  normalizeProseTagColor,
  recordDeletedEntityId,
  resolveConfinedFilePath,
  resolveProseAccessMode,
  saveDatabase,
  seenAnalyticsSessionsSet,
  shouldHydrateCatalogFromFirestore,
  syncRuntimeSets,
  validateExternalImageUrlForProxy,
  verifySameOrigin,
  visitorIpSet,
} from './db.ts';
import {
  ALL_DB_SLICES,
  resetActivityTablesInSqlite,
  type DbSliceKey,
} from './sqliteStore.ts';
import {
  deleteMediaAssetPostgres,
  isPostgresActiveRuntime,
  resetActivityTablesInPostgres,
  saveMediaAssetPostgres,
} from './postgresStore.ts';
import {
  authenticateAdminRequest,
  cloudPoemLikesByPoemId,
  cloudPoemLikesByUid,
  extractBearerToken,
  getCachedAdminToken,
  isAdminEmailAddress,
  resetLikesRuntimeCache,
} from './auth.ts';
import {
  appendSystemNewsMessage,
  broadcastGlobalChatRefresh,
  disconnectBlockedUserSockets,
  resetChatRuntimeState,
} from './chat.ts';
import {
  decryptOrderPii,
  maskEmailAddress,
  maskPersonName,
  resetPaymentRuntimeCaches,
  verifyOrderReceipt,
} from './payments.ts';
import {
  enrichBlogPost,
  enrichProseForAuthor,
  getValidProseTagIds,
  resetCatalogResponseCaches,
  resolvePoemSoundCloudTracksInput,
  resolveSoundCloudTrackMetadata,
  sanitizePoemImagePalette,
  sanitizePoemImageUrl,
  sanitizePoemSoundCloudTrack,
  sanitizePoemSoundCloudTracks,
} from './catalog.ts';
import { registerAuthorSongsRoutes, resetSongsResponseCache } from './songs.ts';
import { isGifMagicBytes } from './pinterest.ts';

const ALLOWED_EBOOK_EXTS = new Set([
  '.epub',
  '.pdf',
  '.fb2',
  '.mobi',
  '.azw3',
  '.txt',
  '.rtf',
  '.docx',
  '.zip',
]);

/**
 * Registers the Admin guard middleware and raw binary upload endpoints for /api/author/*
 * MUST run BEFORE express.json().
 */
export function registerAuthorMiddlewareAndRawRoutes(app: express.Express): void {
  // Strict Admin-only guard for ALL /api/author/* endpoints (evaluated before body parsing)
  app.use('/api/author', async (req: Request, res: Response, next) => {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.ok) {
      res.status(authResult.status).json({ error: authResult.error });
      return;
    }
    res.locals.adminUid = authResult.claims.uid;
    const token = extractBearerToken(req) || '';
    const db = ensureDatabase();
    if (!isPostgresActiveRuntime() && !cloudSyncState.publicHydrated) {
      if (shouldHydrateCatalogFromFirestore(db)) {
        const hadPublic = await hydratePublicCatalogFromFirestore(db);
        if (hadPublic) {
          saveDatabase(db, { slices: ['meta', 'poems', 'prose', 'blog', 'products', 'songs'] });
        }
      } else {
        const hadAdditive = await hydrateAdditiveMissingStateFromFirestore(db, token);
        const reconciled = hadAdditive ? reconcileSongLikesFromAccounts(db) : false;
        if (hadAdditive || reconciled) {
          saveDatabase(db, {
            bumpCatalogRevision: false,
            slices: ['meta', 'songs', 'community'],
          });
        }
      }
    }
    const activeAdminToken = token || getCachedAdminToken()?.token || undefined;
    if (!isPostgresActiveRuntime() && !cloudSyncState.adminSecretsHydrated && !isFirestoreQuotaBlocked()) {
      const [
        hadSecrets,
        hadDonations,
        hadSongSubs,
        hadOrders,
        hadPoemSubs,
        hadProseSubs,
        hadFeedback,
      ] = await Promise.all([
        hydrateAdminSecretsFromFirestore(db, activeAdminToken, {
          onTelegramBotToken: applyCloudTelegramBotToken,
        }),
        hydrateAdminDonationsFromFirestore(db, activeAdminToken),
        hydrateAdminSongSubmissionsFromFirestore(db, activeAdminToken || ''),
        hydrateAdminOrdersFromFirestore(db, activeAdminToken),
        hydrateAdminPoemSubmissionsFromFirestore(db, activeAdminToken || ''),
        hydrateAdminProseSubmissionsFromFirestore(db, activeAdminToken || ''),
        hydrateAdminSiteFeedbackFromFirestore(db, activeAdminToken || ''),
      ]);
      if (
        hadSecrets ||
        hadDonations ||
        hadSongSubs ||
        hadOrders ||
        hadPoemSubs ||
        hadProseSubs ||
        hadFeedback
      ) {
        const dirtySlices: DbSliceKey[] = [];
        if (hadSecrets) dirtySlices.push('meta', 'prose', 'products');
        if (hadDonations || hadFeedback) dirtySlices.push('community');
        if (hadSongSubs) dirtySlices.push('songs');
        if (hadPoemSubs) dirtySlices.push('poems');
        if (hadProseSubs) dirtySlices.push('prose');
        saveDatabase(db, {
          bumpCatalogRevision: false,
          ...(dirtySlices.length > 0 ? { slices: Array.from(new Set(dirtySlices)) } : {}),
          ...(hadOrders ? { ordersDirty: true } : {}),
        });
      }
    }

    const activeSyncToken = token || getCachedAdminToken()?.token || '';
    const pendingSyncState = db.pendingFirestoreSync;
    const hasPendingQueue = Boolean(
      pendingSyncState &&
        (pendingSyncState.monobankDirty ||
          (pendingSyncState.slices?.length || 0) > 0 ||
          (pendingSyncState.donationIds?.length || 0) > 0 ||
          (pendingSyncState.deletedDonationIds?.length || 0) > 0 ||
          (pendingSyncState.orderCodes?.length || 0) > 0 ||
          (pendingSyncState.songSubmissionIds?.length || 0) > 0 ||
          (pendingSyncState.deletedSongSubmissionIds?.length || 0) > 0 ||
          (pendingSyncState.poemSubmissionIds?.length || 0) > 0 ||
          (pendingSyncState.deletedPoemSubmissionIds?.length || 0) > 0 ||
          (pendingSyncState.proseSubmissionIds?.length || 0) > 0 ||
          (pendingSyncState.deletedProseSubmissionIds?.length || 0) > 0 ||
          (pendingSyncState.feedbackIds?.length || 0) > 0 ||
          (pendingSyncState.deletedFeedbackIds?.length || 0) > 0)
    );
    if (
      !isPostgresActiveRuntime() &&
      activeSyncToken &&
      hasPendingQueue &&
      !isFirestoreQuotaBlocked()
    ) {
      void syncPendingDonationsAndOrdersToFirestore(db, activeSyncToken)
        .then((resPending) => {
          if (resPending.flushedAny) {
            clearFlushedPendingFirestoreSync(db, {
              slices: resPending.flushedSlices,
              donationIds: resPending.flushedDonationIds,
              deletedDonationIds: resPending.flushedDeletedDonationIds,
              songSubmissionIds: resPending.flushedSongSubmissionIds,
              deletedSongSubmissionIds: resPending.flushedDeletedSongSubmissionIds,
              poemSubmissionIds: resPending.flushedPoemSubmissionIds,
              deletedPoemSubmissionIds: resPending.flushedDeletedPoemSubmissionIds,
              proseSubmissionIds: resPending.flushedProseSubmissionIds,
              deletedProseSubmissionIds: resPending.flushedDeletedProseSubmissionIds,
              feedbackIds: resPending.flushedFeedbackIds,
              deletedFeedbackIds: resPending.flushedDeletedFeedbackIds,
              orderCodes: resPending.flushedOrderCodes,
              monobankDirty: resPending.flushedMonobank,
            });
            saveDatabase(db, { bumpCatalogRevision: false, slices: ['meta'] });
          }
        })
        .catch(() => {});
    }

    const revBefore = getCatalogRevision();
    res.on('finish', () => {
      if (isPostgresActiveRuntime()) return;
      if (req.method !== 'GET' && req.method !== 'HEAD' && res.statusCode < 400) {
        const syncToken = token || getCachedAdminToken()?.token || '';
        const currentDb = ensureDatabase();
        if (
          !res.locals.skipAutoCloudSync &&
          (getCatalogRevision() !== revBefore ||
            cloudSyncState.cloudConfigVerification === 'verified_absent')
        ) {
          const dirtySlices = consumePendingCloudSyncSlices();
          if (syncToken && !isFirestoreQuotaBlocked()) {
            queueDatabaseSyncToFirestore(
              currentDb,
              syncToken,
              authResult.claims.uid,
              cloudSyncState.cloudConfigVerification !== 'verified_absent' && dirtySlices.length > 0
                ? dirtySlices
                : undefined,
              { flushImmediate: dirtySlices.includes('songs') || dirtySlices.includes('meta') }
            );
          } else if (isFirestorePersistenceActive() && dirtySlices.length > 0) {
            enqueuePendingFirestoreSync(currentDb, { slices: dirtySlices }, { persistMeta: true });
          }
        }
        if (!isFirestoreQuotaBlocked()) {
          void backupReferencedLocalMediaToFirestore(
            currentDb,
            syncToken || undefined,
            DATA_DIR
          ).catch(() => {});
        }
      }
    });
    next();
  });

  // Allow up to 10 MB JSON bodies ONLY on admin routes that accept large literary texts,
  // multiple chapters, rich settings/interviews, or base64 cover images (post admin-auth guard).
  const largeAuthorJsonParser = express.json({ limit: '10mb' });
  app.post('/api/author/upload-cover', largeAuthorJsonParser);
  app.post('/api/author/publish', largeAuthorJsonParser);
  app.put('/api/author/works/poem/:id', largeAuthorJsonParser);
  app.put('/api/author/works/blog/:id', largeAuthorJsonParser);
  app.put('/api/author/works/prose/:id', largeAuthorJsonParser);
  app.post('/api/author/works/prose/:id/chapters', largeAuthorJsonParser);
  app.put('/api/author/poem-submissions/:id', largeAuthorJsonParser);
  app.put('/api/author/prose-submissions/:id', largeAuthorJsonParser);
  app.post('/api/author/products', largeAuthorJsonParser);
  app.put('/api/author/products/:id', largeAuthorJsonParser);
  app.post('/api/author/song-collections', largeAuthorJsonParser);
  app.put('/api/author/song-collections/:id', largeAuthorJsonParser);
  app.put('/api/author/settings', largeAuthorJsonParser);

  // Raw binary upload for e-book files into database storage (up to 40 MB)
  app.post(
    '/api/author/upload-ebook',
    express.raw({ type: '*/*', limit: '40mb' }),
    async (req: Request, res: Response) => {
      const db = ensureDatabase();
      const rawNameHeader = req.headers['x-file-name'];
      const rawMimeHeader = req.headers['x-file-type'];
      const productIdHeader = req.headers['x-product-id'];

      const decodedName =
        typeof rawNameHeader === 'string' && rawNameHeader.trim()
          ? decodeURIComponent(rawNameHeader).replace(/[/\\?%*:|"<>]/g, '_')
          : 'ebook.epub';
      const ext = path.extname(decodedName).toLowerCase();
      if (!ALLOWED_EBOOK_EXTS.has(ext)) {
        res.status(400).json({
          error: 'Підтримуються формати: EPUB, PDF, FB2, MOBI, AZW3, TXT, RTF, DOCX або ZIP.',
        });
        return;
      }

      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
      if (buffer.byteLength === 0) {
        res.status(400).json({ error: 'Файл електронної книги порожній.' });
        return;
      }

      const storageKey = `ebook-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
      await fs.promises.writeFile(path.join(EBOOKS_DIR, storageKey), buffer);

      const mimeType =
        typeof rawMimeHeader === 'string' && rawMimeHeader.trim()
          ? rawMimeHeader.trim()
          : 'application/octet-stream';
      const syncToken = isPostgresActiveRuntime()
        ? ''
        : extractBearerToken(req) ||
          getCachedAdminToken()?.token ||
          (await getServerFirestoreAccessToken()) ||
          '';
      let fsSynced = false;
      if (isPostgresActiveRuntime()) {
        await saveMediaAssetPostgres('ebooks', storageKey, buffer, mimeType, decodedName);
        fsSynced = true;
      } else {
        fsSynced = await savePrivateMediaAssetToFirestore('ebook', storageKey, mimeType, buffer, syncToken, {
          fileName: decodedName,
        });
      }
      if (!fsSynced) {
        await fs.promises.unlink(path.join(EBOOKS_DIR, storageKey)).catch(() => {});
        res.status(503).json({ error: 'Не вдалося зберегти файл книги у Firebase. Файл не опубліковано.' });
        return;
      }
      const fileSize = buffer.byteLength;

      let updatedProduct: RawStoreProduct | undefined;
      const targetProductId = typeof productIdHeader === 'string' ? productIdHeader.trim() : '';
      if (targetProductId) {
        const idx = db.products.findIndex((p) => p.id === targetProductId);
        if (idx !== -1) {
          const existing = db.products[idx];
          if (existing.ebookStorageKey) {
            const oldPath = path.join(EBOOKS_DIR, path.basename(existing.ebookStorageKey));
            await fs.promises.unlink(oldPath).catch(() => {});
            if (isPostgresActiveRuntime()) {
              await deleteMediaAssetPostgres('ebooks', existing.ebookStorageKey);
            } else {
              await deletePrivateMediaAssetFromFirestore('ebook', existing.ebookStorageKey, syncToken);
            }
          }
          const nextProduct: RawStoreProduct = {
            ...existing,
            ebookFileName: decodedName,
            ebookMimeType: mimeType,
            ebookFileSize: fileSize,
            ebookStorageKey: storageKey,
            formats: existing.formats || ext.replace('.', '').toUpperCase(),
          };
          db.products[idx] = nextProduct;
          db.orders = db.orders.map((order) => ({
            ...order,
            items: order.items.map((item) =>
              item.productId === targetProductId
                ? { ...item, ebookFileName: decodedName, ebookFileSize: fileSize }
                : item
            ),
          }));
          saveDatabase(db, { slices: ['products'], ordersDirty: true });
          updatedProduct = nextProduct;
          const adminUid = getCachedAdminToken()?.uid || '';
          if (!isPostgresActiveRuntime() && syncToken && adminUid) {
            queueDatabaseSyncToFirestore(db, syncToken, adminUid, ['products'], {
              flushImmediate: true,
            });
          }
        }
      }

      res.status(201).json({
        fileName: decodedName,
        mimeType,
        fileSize,
        storageKey,
        fsSynced,
        cloudSynced: fsSynced,
        product: updatedProduct,
      });
    }
  );

  // Raw binary upload for paid prose PDF documents (Admin-only, up to 40 MB)
  app.post(
    '/api/author/upload-prose-pdf',
    express.raw({ type: '*/*', limit: '40mb' }),
    async (req: Request, res: Response) => {
      const db = ensureDatabase();
      const rawNameHeader = req.headers['x-file-name'];
      const proseIdHeader = req.headers['x-prose-id'];

      const decodedName =
        typeof rawNameHeader === 'string' && rawNameHeader.trim()
          ? decodeURIComponent(rawNameHeader).replace(/[/\\?%*:|"<>]/g, '_')
          : 'story.pdf';
      const ext = path.extname(decodedName).toLowerCase();
      if (ext !== '.pdf') {
        res.status(400).json({ error: 'Дозволено завантажувати лише PDF-документи (.pdf).' });
        return;
      }

      const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
      if (buffer.byteLength < 8 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
        res.status(400).json({ error: 'Файл не є дійсним PDF-документом.' });
        return;
      }

      const storageKey = `prose-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.pdf`;
      const destPath = resolveConfinedFilePath(PROSE_PDF_DIR, storageKey);
      if (!destPath) {
        res.status(400).json({ error: 'Некоректний шлях збереження.' });
        return;
      }
      await fs.promises.writeFile(destPath, buffer);
      const syncToken = isPostgresActiveRuntime()
        ? ''
        : extractBearerToken(req) ||
          getCachedAdminToken()?.token ||
          (await getServerFirestoreAccessToken()) ||
          '';
      let fsSynced = false;
      if (isPostgresActiveRuntime()) {
        await saveMediaAssetPostgres('prose-pdfs', storageKey, buffer, 'application/pdf', decodedName);
        fsSynced = true;
      } else {
        fsSynced = await savePrivateMediaAssetToFirestore(
          'prose_pdf',
          storageKey,
          'application/pdf',
          buffer,
          syncToken,
          { fileName: decodedName }
        );
      }
      if (!fsSynced) {
        await fs.promises.unlink(destPath).catch(() => {});
        res.status(503).json({ error: 'Не вдалося зберегти PDF у Firebase. Файл не опубліковано.' });
        return;
      }

      const fileSize = buffer.byteLength;
      let updatedProse: ProseWork | undefined;
      const targetProseId = typeof proseIdHeader === 'string' ? proseIdHeader.trim() : '';

      if (targetProseId) {
        const idx = db.prose.findIndex((p) => p.id === targetProseId);
        if (idx !== -1) {
          const existing = db.prose[idx];
          if (existing.pdfStorageKey) {
            const oldPath = resolveConfinedFilePath(PROSE_PDF_DIR, existing.pdfStorageKey);
            if (oldPath) {
              await fs.promises.unlink(oldPath).catch(() => {});
            }
            if (isPostgresActiveRuntime()) {
              await deleteMediaAssetPostgres('prose-pdfs', existing.pdfStorageKey);
            } else {
              await deletePrivateMediaAssetFromFirestore('prose_pdf', existing.pdfStorageKey, syncToken);
            }
          }
          const existingMode = resolveProseAccessMode(existing);
          const nextMode: ProseAccessMode = existingMode === 'authorized' ? 'authorized' : 'paid';
          const nextPrice =
            nextMode === 'paid' ? ((existing.priceUah || 0) > 0 ? existing.priceUah : 75) : 0;
          const nextWork: RawProseWork = {
            ...existing,
            accessMode: nextMode,
            requiresAuth: nextMode === 'authorized',
            isPaid: nextMode === 'paid',
            priceUah: nextPrice,
            pdfFileName: decodedName,
            pdfFileSize: fileSize,
            pdfStorageKey: storageKey,
          };
          db.prose[idx] = nextWork;
          db.orders = db.orders.map((order) => ({
            ...order,
            items: order.items.map((item) =>
              item.proseId === targetProseId || item.productId === targetProseId
                ? { ...item, hasPdf: true, pdfFileName: decodedName, pdfFileSize: fileSize }
                : item
            ),
          }));
          saveDatabase(db, { slices: ['prose'], ordersDirty: true });
          updatedProse = enrichProseForAuthor(nextWork, db);
          const adminUid = getCachedAdminToken()?.uid || '';
          if (!isPostgresActiveRuntime() && syncToken && adminUid) {
            queueDatabaseSyncToFirestore(db, syncToken, adminUid, ['prose'], {
              flushImmediate: true,
            });
          }
        }
      }

      res.status(201).json({
        fileName: decodedName,
        fileSize,
        storageKey,
        fsSynced,
        cloudSynced: fsSynced,
        prose: updatedProse,
      });
    }
  );
}

/**
 * Registers all JSON Author Studio / Admin routes (/api/author/*).
 */
export function registerAuthorRoutes(app: express.Express): void {
  // Author studio catalog: includes full fields for editing + decrypted & verified orders for fulfillment
  app.get('/api/author/catalog', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || undefined;
    if (!isPostgresActiveRuntime() && adminToken && shouldHydrateCatalogFromFirestore(db)) {
      const [poemSubsHydrated, proseSubsHydrated, ordersHydrated, feedbackHydrated, donationsHydrated] =
        await Promise.all([
          hydrateAdminPoemSubmissionsFromFirestore(db, adminToken),
          hydrateAdminProseSubmissionsFromFirestore(db, adminToken),
          hydrateAdminOrdersFromFirestore(db, adminToken),
          hydrateAdminSiteFeedbackFromFirestore(db, adminToken),
          hydrateAdminDonationsFromFirestore(db, adminToken),
        ]);
      if (poemSubsHydrated || proseSubsHydrated || ordersHydrated || feedbackHydrated || donationsHydrated) {
        const dirtySlices: DbSliceKey[] = [];
        if (poemSubsHydrated) dirtySlices.push('poems');
        if (proseSubsHydrated) dirtySlices.push('prose');
        if (feedbackHydrated || donationsHydrated) dirtySlices.push('community');
        saveDatabase(db, {
          ...(dirtySlices.length > 0 ? { slices: dirtySlices } : {}),
          ordersDirty: ordersHydrated,
        });
      }
    }
    const adminOrders: OrderRecord[] = db.orders.map((order) => {
      const integrityVerified = order.payment?.receiptSignature ? verifyOrderReceipt(order) : false;
      if (order.encryptedPii) {
        const decrypted = decryptOrderPii(order.encryptedPii, order.orderCode);
        if (decrypted) {
          return {
            ...order,
            buyerName: decrypted.buyerName,
            buyerEmail: decrypted.buyerEmail,
            buyerNameMasked: order.buyerNameMasked || maskPersonName(decrypted.buyerName),
            buyerEmailMasked: order.buyerEmailMasked || maskEmailAddress(decrypted.buyerEmail),
            shipping: decrypted.shipping,
            integrityVerified,
            piiLocked: false,
          };
        }
        return {
          ...order,
          buyerName: order.buyerNameMasked || 'Зашифровано',
          buyerEmail: order.buyerEmailMasked || 'Зашифровано',
          buyerNameMasked: order.buyerNameMasked || 'Зашифровано',
          buyerEmailMasked: order.buyerEmailMasked || 'Зашифровано',
          shipping: undefined,
          integrityVerified,
          piiLocked: true,
        };
      }
      return {
        ...order,
        buyerNameMasked: order.buyerNameMasked || maskPersonName(order.buyerName),
        buyerEmailMasked: order.buyerEmailMasked || maskEmailAddress(order.buyerEmail),
        integrityVerified,
        piiLocked: false,
      };
    });

    const sortedSubmissions = [...(db.poemSubmissions || [])].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    );
    const sortedProseSubmissions = [...(db.proseSubmissions || [])].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    );
    const sortedSongSubmissions = [...(db.songSubmissions || [])].sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
    );
    const pendingPoemSubmissionsCount = sortedSubmissions.filter(
      (s) => s.status === 'pending'
    ).length;
    const pendingProseSubmissionsCount = sortedProseSubmissions.filter(
      (s) => s.status === 'pending'
    ).length;
    const pendingSongSubmissionsCount = sortedSongSubmissions.filter(
      (s) => s.status === 'pending'
    ).length;

    res.json({
      heroLeadText: db.heroLeadText,
      authorAboutText: db.authorAboutText,
      authorPhotoUrl: db.authorPhotoUrl,
      authorPhotos: db.authorPhotos,
      socialLinks: db.socialLinks,
      monobankJarUrl: db.monobankJarUrl,
      monobankModalTitle: db.monobankModalTitle || DEFAULT_MONOBANK_MODAL_TITLE,
      monobankModalSubtitle: db.monobankModalSubtitle ?? DEFAULT_MONOBANK_MODAL_SUBTITLE,
      monobankCardLabel: db.monobankCardLabel ?? DEFAULT_MONOBANK_CARD_LABEL,
      monobankModalText: db.monobankModalText || DEFAULT_MONOBANK_MODAL_TEXT,
      monobankEmptyText: db.monobankEmptyText ?? DEFAULT_MONOBANK_EMPTY_TEXT,
      contactEmail: db.contactEmail,
      interviews: db.interviews,
      homeRepeaters: normalizeHomeRepeatersConfig(db.homeRepeaters),
      homeMarquee: normalizeHomeMarqueeConfig(db.homeMarquee),
      contactMessages: db.contactMessages,
      poems: db.poems,
      poemSubmissions: sortedSubmissions,
      pendingPoemSubmissionsCount,
      proseSubmissions: sortedProseSubmissions,
      pendingProseSubmissionsCount,
      songSubmissions: sortedSongSubmissions,
      pendingSongSubmissionsCount,
      pendingSubmissionsCount: pendingPoemSubmissionsCount + pendingProseSubmissionsCount,
      prose: db.prose.map((p) => enrichProseForAuthor(p, db)),
      proseTags: db.proseTags,
      blog: db.blog,
      products: db.products,
      weeklyCurrentPeriod: getWeekPeriodForDate(),
      orders: adminOrders,
      ordersCount: adminOrders.length,
      siteFeedback: [...(db.feedback || [])].sort(
        (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
      ),
      unreadSiteFeedbackCount: (db.feedback || []).filter(
        (f) => !f.readByAdmin && !f.adminReply
      ).length,
      proseAuthDiscountPercent: db.proseAuthDiscountPercent ?? 0,
      proseTelegramDiscountPercent: db.proseTelegramDiscountPercent ?? 50,
      storeAuthDiscountPercent: 0,
      uniqueVisitors: db.visitorIpHashes.length,
      ...(isPostgresActiveRuntime()
        ? {}
        : {
            missingFiles: await inspectMissingMediaFiles(db, DATA_DIR, adminToken),
            firestoreProtection: (() => {
              const fsStatus = getFirestoreSyncStatus();
              return {
                active: fsStatus.cloudConfigVerification !== 'error',
                verification: fsStatus.cloudConfigVerification,
                lastSyncAt: fsStatus.lastSyncAt,
                lastSyncOk: fsStatus.lastSyncOk,
                lastSyncError: fsStatus.lastSyncError,
                pendingQueued: fsStatus.pendingQueued,
              };
            })(),
          }),
    });
  });

  // Author behavior analytics report (Admin-only)
  app.get('/api/author/analytics', async (_req: Request, res: Response) => {
    const db = ensureDatabase();
    if (!isPostgresActiveRuntime()) {
      const analyticsUpdated = await hydrateAnalyticsFromFirestore(db, { deferSync: true });
      if (analyticsUpdated) {
        syncRuntimeSets(db);
        saveDatabase(db, {
          bumpCatalogRevision: false,
          flushDelayMs: 10_000,
          slices: ['analytics'],
        });
      }
    }
    const { analytics } = db;

    const clicks = Object.values(analytics.clicksByTarget)
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 25);

    const dwell = Object.values(analytics.dwellByTarget)
      .map((item) => ({
        ...item,
        avgSeconds: Math.round(item.totalSeconds / Math.max(1, item.sessionsCount)),
      }))
      .sort((a, b) => b.totalSeconds - a.totalSeconds)
      .slice(0, 25);

    const rawExits = Object.values(analytics.exitsByMoment).sort((a, b) => b.exits - a.exits);
    const totalExits = rawExits.reduce((sum, item) => sum + item.exits, 0);
    const exits = rawExits.slice(0, 25).map((item) => ({
      ...item,
      sharePercent: totalExits > 0 ? Math.round((item.exits / totalExits) * 100) : 0,
    }));

    const avgSessionSeconds =
      analytics.totalSessions > 0
        ? Math.round(analytics.totalTrackedSeconds / analytics.totalSessions)
        : 0;

    const report: AuthorAnalyticsReport = {
      summary: {
        totalSessions: analytics.totalSessions,
        totalClicks: analytics.totalClicks,
        totalTrackedSeconds: analytics.totalTrackedSeconds,
        avgSessionSeconds,
        totalExits,
        topClick: clicks[0] || null,
        topDwell: dwell[0] || null,
        topExit: exits[0] || null,
      },
      visits: buildVisitStatisticsReport(db),
      pwaInstallsCount: analytics.pwaInstallsCount || 0,
      clicks,
      dwell,
      exits,
      recentEvents: analytics.recentEvents.slice(0, 30),
    };

    res.json(report);
  });

  app.post('/api/analytics/pwa-install', (_req: Request, res: Response) => {
    const db = ensureDatabase();
    if (!db.analytics) db.analytics = createEmptyAnalytics();
    db.analytics.pwaInstallsCount = (db.analytics.pwaInstallsCount || 0) + 1;
    saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 5000, slices: ['analytics'] });
    res.json({ ok: true, pwaInstallsCount: db.analytics.pwaInstallsCount });
  });

  app.delete('/api/author/analytics', (_req: Request, res: Response) => {
    const db = ensureDatabase();
    db.analytics = createEmptyAnalytics();
    db.poemViews = {};
    db.proseViews = {};
    db.blogViews = {};
    db.visitorIpHashes = [];
    seenAnalyticsSessionsSet.clear();
    visitorIpSet.clear();
    saveDatabase(db, { flushAsync: true, slices: ['analytics', 'poems', 'prose', 'blog', 'community'] });
    res.json({ ok: true });
  });

  app.post('/api/author/leaderboard/reset-activity', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const nowIso = new Date().toISOString();

    db.activityResetAt = nowIso;
    db.donations = [];
    if (db.monobankJarWatermark) {
      db.monobankJarWatermark = {
        ...db.monobankJarWatermark,
        reconciledAt: nowIso,
      };
    }
    db.reviews = [];
    db.recentRatings = [];
    db.deletedReviewIds = [];
    db.deletedDonationIds = [];
    if (db.pendingFirestoreSync) {
      db.pendingFirestoreSync.donationIds = [];
      db.pendingFirestoreSync.deletedDonationIds = [];
    }
    db.poemVotes = {};
    db.proseVotes = {};
    db.productVotes = {};
    db.songLikes = {};
    db.weeklyVoteLog = [];

    for (const acc of db.guestAccounts) {
      acc.likedPoemIds = [];
      acc.likedSongIds = [];
      acc.likedUpdatedAt = nowIso;
      acc.songLikesUpdatedAt = nowIso;
      acc.purchasesCount = 0;
      acc.totalTimeSeconds = 0;
      delete acc.donorChatText;
      acc.updatedAt = nowIso;
    }

    resetLikesRuntimeCache({ markHydrated: true });
    resetCatalogResponseCaches();
    resetSongsResponseCache();
    broadcastGlobalChatRefresh(db);

    saveDatabase(db, {
      flushDelayMs: 0,
      slices: ['meta', 'poems', 'prose', 'products', 'community', 'songs'],
    });
    res.locals.skipAutoCloudSync = true;
    consumePendingCloudSyncSlices();

    if (isPostgresActiveRuntime()) {
      await resetActivityTablesInPostgres();
      res.json({
        ok: true,
        activityResetAt: db.activityResetAt,
        firestore: { ok: true, deletedDocs: 0, failedCollections: [] },
      });
      return;
    }

    const adminToken =
      extractBearerToken(req) ||
      getCachedAdminToken()?.token ||
      (await getServerFirestoreAccessToken().catch(() => '')) ||
      '';
    const adminUid =
      (typeof res.locals.adminUid === 'string' && res.locals.adminUid) ||
      getCachedAdminToken()?.uid ||
      '';
    const firestore = await purgeLeaderboardCollectionsInFirestore(adminToken || undefined);
    const metaOk =
      adminToken && adminUid
        ? await syncDatabaseToFirestore(db, adminToken, adminUid, ['meta']).catch(() => false)
        : !isFirestorePersistenceActive();
    const monoOk =
      db.monobankJarWatermark || (db.processedMonobankTxIds?.length || 0) > 0
        ? await syncAdminMonobankStateToFirestore(db, adminToken || undefined).catch(() => false)
        : true;

    if (isFirestorePersistenceActive() && (!firestore.ok || !metaOk || !monoOk)) {
      res.status(502).json({
        error: 'Не вдалося повністю оновити стан скидання у Firestore.',
        activityResetAt: db.activityResetAt,
        firestore,
      });
      return;
    }

    res.json({ ok: true, activityResetAt: db.activityResetAt, firestore });
  });

  app.post('/api/author/reset-for-launch', async (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }

    if (req.body?.confirm !== 'RESET_FOR_LAUNCH') {
      res.status(400).json({ error: 'Потрібне явне підтвердження очищення перед запуском.' });
      return;
    }

    const db = ensureDatabase();
    const nowIso = new Date().toISOString();

    db.activityResetAt = nowIso;
    db.chatClearedAt = nowIso;
    db.analytics = createEmptyAnalytics();
    db.poemViews = {};
    db.proseViews = {};
    db.blogViews = {};
    db.visitorIpHashes = [];

    db.poemVotes = {};
    db.proseVotes = {};
    db.productVotes = {};
    db.songLikes = {};
    db.weeklyVoteLog = [];
    db.weeklyPoems = [];
    db.weeklyProse = [];
    db.dismissedWeeklyPoemKeys = [];
    db.dismissedWeeklyProseKeys = [];

    db.reviews = [];
    db.recentRatings = [];
    db.deletedReviewIds = [];
    db.deletedDonationIds = [];
    db.deletedSongSubmissionIds = [];
    if (db.pendingFirestoreSync) {
      db.pendingFirestoreSync.donationIds = [];
      db.pendingFirestoreSync.deletedDonationIds = [];
      db.pendingFirestoreSync.orderCodes = [];
      db.pendingFirestoreSync.songSubmissionIds = [];
      db.pendingFirestoreSync.deletedSongSubmissionIds = [];
    }

    db.donations = [];
    if (db.monobankJarWatermark) {
      db.monobankJarWatermark = {
        ...db.monobankJarWatermark,
        reconciledAt: nowIso,
      };
    }

    db.orders = [];
    db.feedback = [];
    db.contactMessages = [];
    db.poemSubmissions = [];
    db.proseSubmissions = [];
    db.songSubmissions = [];
    db.chatMessages = [];
    db.chatReports = [];
    db.chatMeta = {
      pinnedMessage: null,
      slowModeSeconds: 0,
      adminOnly: false,
      mutedUsers: {},
    };
    db.adminNotificationState = { readIds: [], deletedIds: [] };
    db.userReadNotificationIds = {};
    db.userDeletedNotificationIds = {};

    db.guestAccounts = db.guestAccounts
      .filter((acc) => isAdminEmailAddress(acc.email))
      .map((acc) => {
        const {
          donorChatText: _dropDonorText,
          likedUpdatedAt: _dropLikedAt,
          songLikesUpdatedAt: _dropSongLikedAt,
          ...rest
        } = acc;
        return {
          ...rest,
          likedPoemIds: [],
          likedSongIds: [],
          purchasesCount: 0,
          totalTimeSeconds: 0,
        };
      });

    seenAnalyticsSessionsSet.clear();
    visitorIpSet.clear();
    missingUploadCache.clear();
    if (isPostgresActiveRuntime()) {
      await resetActivityTablesInPostgres();
    } else {
      resetActivityTablesInSqlite();
    }
    resetLikesRuntimeCache({ markHydrated: true });
    resetChatRuntimeState(db);
    resetPaymentRuntimeCaches();
    resetCatalogResponseCaches();
    resetSongsResponseCache();

    saveDatabase(db, {
      flushDelayMs: 0,
      slices: [...ALL_DB_SLICES],
      ordersDirty: true,
    });
    res.locals.skipAutoCloudSync = true;
    consumePendingCloudSyncSlices();

    if (isPostgresActiveRuntime()) {
      res.json({
        ok: true,
        activityResetAt: nowIso,
        firestore: { ok: true, deletedDocs: 0, failedCollections: [] },
      });
      return;
    }

    const adminToken =
      extractBearerToken(req) ||
      getCachedAdminToken()?.token ||
      (await getServerFirestoreAccessToken().catch(() => '')) ||
      '';
    const adminUid =
      (typeof res.locals.adminUid === 'string' && res.locals.adminUid) ||
      getCachedAdminToken()?.uid ||
      '';
    const firestore = await purgeActivityCollectionsInFirestore(adminToken || undefined);
    const metaOk =
      adminToken && adminUid
        ? await syncDatabaseToFirestore(db, adminToken, adminUid, ['meta']).catch(() => false)
        : !isFirestorePersistenceActive();
    const monoOk =
      db.monobankJarWatermark || (db.processedMonobankTxIds?.length || 0) > 0
        ? await syncAdminMonobankStateToFirestore(db, adminToken || undefined).catch(() => false)
        : true;

    if (isFirestorePersistenceActive() && (!firestore.ok || !metaOk || !monoOk)) {
      res.status(502).json({
        error: 'Не вдалося повністю оновити стан очищення у Firestore.',
        activityResetAt: nowIso,
        firestore,
      });
      return;
    }

    res.json({
      ok: true,
      activityResetAt: nowIso,
      firestore,
    });
  });

  // Author Studio: List recorded donations & registered users for donor leaderboard
  app.get('/api/author/donations', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const adminToken =
      extractBearerToken(req) ||
      getCachedAdminToken()?.token ||
      (await getServerFirestoreAccessToken().catch(() => '')) ||
      '';
    if (!isPostgresActiveRuntime() && !isFirestoreQuotaBlocked()) {
      const hydrated = await hydrateAdminDonationsFromFirestore(db, adminToken || undefined);
      if (hydrated) {
        saveDatabase(db, { bumpCatalogRevision: false, flushDelayMs: 3500, slices: ['community'] });
      }
    }
    const users = [...db.guestAccounts]
      .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0))
      .map((acc) => ({
        uid: acc.uid,
        displayName: acc.displayName,
        photoUrl: acc.photoUrl,
        createdAt: acc.createdAt,
      }));
    res.json({
      donations: db.donations,
      users,
    });
  });

  const toAdminSiteUserSummary = (
    acc: SiteDatabase['guestAccounts'][number]
  ): AdminSiteUserSummary => ({
    uid: acc.uid,
    ...(acc.googleUid ? { googleUid: acc.googleUid } : {}),
    displayName: acc.displayName || 'Читач',
    email: acc.email || '',
    ...(acc.photoUrl || acc.googlePhotoUrl
      ? { photoUrl: acc.photoUrl || acc.googlePhotoUrl }
      : {}),
    createdAt: acc.createdAt,
    ...(acc.lastSeenAt ? { lastSeenAt: acc.lastSeenAt } : {}),
    totalTimeSeconds: Math.max(0, Math.round(Number(acc.totalTimeSeconds) || 0)),
    purchasesCount: Math.max(0, Math.round(Number(acc.purchasesCount) || 0)),
    isAdmin: isAdminEmailAddress(acc.email),
    blocked: Boolean(acc.blocked) && !isAdminEmailAddress(acc.email),
    ...(acc.blocked && acc.blockedAt ? { blockedAt: acc.blockedAt } : {}),
    ...(acc.blocked && acc.blockedReason ? { blockedReason: acc.blockedReason } : {}),
  });

  // Author Studio: List all registered users for site-wide moderation
  app.get('/api/author/users', (_req: Request, res: Response) => {
    const db = ensureDatabase();
    const users = [...db.guestAccounts]
      .sort((a, b) => {
        const blockDiff = Number(Boolean(b.blocked)) - Number(Boolean(a.blocked));
        if (blockDiff !== 0) return blockDiff;
        const seenDiff =
          (Date.parse(b.lastSeenAt || b.createdAt) || 0) -
          (Date.parse(a.lastSeenAt || a.createdAt) || 0);
        return seenDiff;
      })
      .map(toAdminSiteUserSummary);

    res.json({ users });
  });

  // Author Studio: Block or unblock a user across the entire site
  app.post('/api/author/users/:uid/block', (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит із стороннього джерела заблоковано.' });
      return;
    }
    const db = ensureDatabase();
    const cleanUid = (req.params.uid || '').trim();
    if (!cleanUid) {
      res.status(400).json({ error: 'Не вказано користувача.' });
      return;
    }
    const account = db.guestAccounts.find(
      (acc) => acc.uid === cleanUid || acc.googleUid === cleanUid
    );
    if (!account) {
      res.status(404).json({ error: 'Користувача не знайдено.' });
      return;
    }
    if (isAdminEmailAddress(account.email)) {
      res.status(400).json({ error: 'Неможливо заблокувати адміністратора сайту.' });
      return;
    }

    const body = req.body as { blocked?: unknown; reason?: unknown } | undefined;
    const shouldBlock = typeof body?.blocked === 'boolean' ? body.blocked : true;
    const cleanReason =
      typeof body?.reason === 'string'
        ? body.reason.replace(/\s+/g, ' ').trim().slice(0, 240)
        : '';

    const nowIso = new Date().toISOString();
    if (shouldBlock) {
      account.blocked = true;
      account.blockedAt = nowIso;
      if (cleanReason) {
        account.blockedReason = cleanReason;
      } else {
        delete account.blockedReason;
      }
      account.updatedAt = nowIso;
      disconnectBlockedUserSockets(account.uid, account.googleUid, account.blockedReason);
    } else {
      delete account.blocked;
      delete account.blockedAt;
      delete account.blockedReason;
      account.updatedAt = nowIso;
    }

    saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['community'] });
    res.json({
      ok: true,
      user: toAdminSiteUserSummary(account),
    });
  });

  // Author Studio: Add a verified donor entry (linked to a registered user or standalone donor name)
  app.post('/api/author/donations', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { guestUid, displayName, amountUah, note, donatedAt } = req.body as {
      guestUid?: string;
      displayName?: string;
      amountUah?: number;
      note?: string;
      donatedAt?: string;
    };

    const parsedAmount = Math.round(Number(amountUah) || 0);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 1 || parsedAmount > 10_000_000) {
      res.status(400).json({ error: 'Вкажіть коректну суму донату від 1 ₴.' });
      return;
    }

    const cleanGuestUid = typeof guestUid === 'string' ? guestUid.trim() : '';
    const linkedAccount = cleanGuestUid
      ? db.guestAccounts.find((a) => a.uid === cleanGuestUid)
      : undefined;

    const cleanName = (
      (typeof displayName === 'string' && displayName.trim()) ||
      linkedAccount?.displayName ||
      ''
    )
      .trim()
      .slice(0, 80);

    if (cleanName.length < 1) {
      res.status(400).json({ error: 'Вкажіть ім’я донатера або оберіть користувача.' });
      return;
    }

    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 200) : '';
    const parsedDateMs =
      typeof donatedAt === 'string' && donatedAt.trim() ? Date.parse(donatedAt) : NaN;
    const resolvedDate = Number.isFinite(parsedDateMs)
      ? new Date(parsedDateMs).toISOString()
      : new Date().toISOString();

    const record: DonorRecord = {
      id: `don_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      ...(linkedAccount ? { guestUid: linkedAccount.uid } : {}),
      displayName: cleanName,
      ...(linkedAccount?.photoUrl ? { photoUrl: linkedAccount.photoUrl } : {}),
      amountUah: parsedAmount,
      ...(cleanNote ? { note: cleanNote } : {}),
      donatedAt: resolvedDate,
    };

    const prevDonations = [...db.donations];
    db.donations.unshift(record);
    res.locals.skipAutoCloudSync = true;
    consumePendingCloudSyncSlices();

    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      const adminToken =
        extractBearerToken(req) ||
        getCachedAdminToken()?.token ||
        (await getServerFirestoreAccessToken().catch(() => '')) ||
        '';
      const ok = adminToken
        ? await syncDonationToFirestore(record, adminToken).catch(() => false)
        : false;
      if (!ok) {
        db.donations = prevDonations;
        res.status(503).json({
          error: 'Не вдалося зберегти донат у Firestore. Спробуйте ще раз.',
        });
        return;
      }
      clearFlushedPendingFirestoreSync(db, { donationIds: [record.id] });
    }

    saveDatabase(db, {
      flushAsync: true,
      slices: ['community'],
    });
    const donorLabel = record.isAnonymous ? 'Анонім' : record.displayName || 'Анонім';
    appendSystemNewsMessage(db, {
      systemKind: 'donation',
      dedupeKey: `donation:${record.id}`,
      text: `${donorLabel} підтримав(ла) проєкт донатом на ${record.amountUah.toLocaleString('uk-UA')} ₴`,
      createdAt: record.donatedAt,
    });
    consumePendingCloudSyncSlices();
    res.status(201).json({ donation: record });
  });

  // Author Studio: Delete a donation entry
  app.delete('/api/author/donations/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const removed = db.donations.find((d) => d.id === id);
    if (!removed) {
      res.status(404).json({ error: 'Запис про донат не знайдено.' });
      return;
    }

    const prevDonations = [...db.donations];
    const prevDeletedDonationIds = [...(db.deletedDonationIds || [])];
    const prevProcessedTxIds = Array.isArray(db.processedMonobankTxIds)
      ? [...db.processedMonobankTxIds]
      : undefined;
    const prevPending = db.pendingFirestoreSync
      ? structuredClone(db.pendingFirestoreSync)
      : undefined;

    db.donations = db.donations.filter((d) => d.id !== id);
    recordDeletedEntityId(db, 'donation', id);
    if (removed.monobankTxId) {
      const nextTxIds = Array.from(
        new Set([...(db.processedMonobankTxIds || []), removed.monobankTxId])
      ).slice(-500);
      db.processedMonobankTxIds = nextTxIds;
    }

    res.locals.skipAutoCloudSync = true;
    consumePendingCloudSyncSlices();

    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      const adminToken =
        extractBearerToken(req) ||
        getCachedAdminToken()?.token ||
        (await getServerFirestoreAccessToken().catch(() => '')) ||
        '';
      const adminUid =
        (typeof res.locals.adminUid === 'string' && res.locals.adminUid) ||
        getCachedAdminToken()?.uid ||
        '';
      const [delOk, metaOk, monoOk] = adminToken
        ? await Promise.all([
            deleteDonationInFirestore(id, adminToken).catch(() => false),
            syncDatabaseToFirestore(db, adminToken, adminUid, ['meta']).catch(() => false),
            removed.monobankTxId
              ? syncAdminMonobankStateToFirestore(db, adminToken).catch(() => false)
              : Promise.resolve(true),
          ])
        : [false, false, false];
      if (!delOk || !metaOk || !monoOk) {
        db.donations = prevDonations;
        db.deletedDonationIds = prevDeletedDonationIds;
        db.processedMonobankTxIds = prevProcessedTxIds;
        db.pendingFirestoreSync = prevPending;
        res.status(503).json({
          error: 'Не вдалося видалити донат у Firestore. Спробуйте ще раз.',
        });
        return;
      }
      clearFlushedPendingFirestoreSync(db, {
        donationIds: [id],
        deletedDonationIds: [id],
        slices: ['meta'],
        ...(removed.monobankTxId ? { monobankDirty: true } : {}),
      });
    }

    saveDatabase(db, { flushDelayMs: 0, slices: ['community', 'meta'] });
    consumePendingCloudSyncSlices();
    res.json({ deletedId: id });
  });

  // Author Studio: Get list of user feedbacks
  app.get('/api/author/feedback', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (adminToken && shouldHydrateCatalogFromFirestore(db) && !isFirestoreQuotaBlocked()) {
      const hydrated = await hydrateAdminSiteFeedbackFromFirestore(db, adminToken);
      if (hydrated) saveDatabase(db, { flushDelayMs: 3500, slices: ['community'] });
    }
    const sorted = [...(db.feedback || [])].sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
    );
    res.json({ feedback: sorted });
  });

  // Author Studio: Reply directly to a user feedback message
  const handleAuthorFeedbackReply = async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const { reply } = req.body as { reply?: string };
    const items = db.feedback || [];
    const targetIndex = items.findIndex((f) => f.id === id);
    if (targetIndex < 0) {
      res.status(404).json({ error: 'Відгук не знайдено.' });
      return;
    }

    const cleanReply = typeof reply === 'string' ? reply.trim().slice(0, 2000) : '';
    const nowIso = new Date().toISOString();
    const current = items[targetIndex];
    const updated: FeedbackRecord = {
      ...current,
      readByAdmin: true,
      updatedAt: nowIso,
      ...(cleanReply
        ? {
            adminReply: cleanReply,
            adminReplyAt: nowIso,
            adminReplyAuthorName: 'Андрій Даньків',
            readByUser: false,
          }
        : {
            readByUser: true,
          }),
    };
    if (!cleanReply) {
      delete updated.adminReply;
      delete updated.adminReplyAt;
      delete updated.adminReplyAuthorName;
    }

    items[targetIndex] = updated;
    db.feedback = items;
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { feedbackIds: [updated.id] }, { persistMeta: false });
    }
    saveDatabase(db, { flushAsync: true, slices: ['community', 'meta'] });

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const synced = await syncSiteFeedbackToFirestore(updated, adminToken).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { feedbackIds: [updated.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ record: updated });
  };
  app.post('/api/author/feedback/:id/reply', handleAuthorFeedbackReply);
  app.put('/api/author/feedback/:id/reply', handleAuthorFeedbackReply);

  // Author Studio: Mark site feedback as read by admin
  app.patch('/api/author/feedback/:id/read', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const items = db.feedback || [];
    const targetIndex = items.findIndex((f) => f.id === id);
    if (targetIndex < 0) {
      res.status(404).json({ error: 'Відгук не знайдено.' });
      return;
    }
    const updated: FeedbackRecord = {
      ...items[targetIndex],
      readByAdmin: true,
      updatedAt: new Date().toISOString(),
    };
    items[targetIndex] = updated;
    db.feedback = items;
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { feedbackIds: [updated.id] }, { persistMeta: false });
    }
    saveDatabase(db, { flushAsync: true, slices: ['community', 'meta'] });

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const synced = await syncSiteFeedbackToFirestore(updated, adminToken).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { feedbackIds: [updated.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ record: updated });
  });

  // Author Studio: Delete a feedback item
  app.delete('/api/author/feedback/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const before = (db.feedback || []).length;
    db.feedback = (db.feedback || []).filter((f) => f.id !== id);
    if (db.feedback.length === before) {
      res.status(404).json({ error: 'Відгук не знайдено.' });
      return;
    }
    recordDeletedEntityId(db, 'feedback', id);
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { deletedFeedbackIds: [id] }, { persistMeta: false });
    }
    saveDatabase(db, { flushAsync: true, slices: ['community', 'meta'] });
    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const delOk = await deleteSiteFeedbackInFirestore(id, adminToken).catch(() => false);
      if (delOk) {
        clearFlushedPendingFirestoreSync(db, { deletedFeedbackIds: [id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }
    res.json({ deletedId: id });
  });

  // Delete a weekly highlight snapshot (Вірш тижня або Проза тижня) from author studio or public card (Admin-only)
  app.delete('/api/author/weekly-highlights/:kind/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { kind, id } = req.params;
    const cleanId = (id || '').trim();
    if (!cleanId || (kind !== 'poem' && kind !== 'prose')) {
      res.status(400).json({ error: 'Некоректний запит на видалення.' });
      return;
    }

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    const syncWeeklyDismissal = async (
      targetKind: 'poem' | 'prose',
      weekKey: string | undefined,
      dismissedKeys: string[]
    ): Promise<boolean> => {
      const poemDismissals = targetKind === 'poem' ? dismissedKeys : (db.dismissedWeeklyPoemKeys || []);
      const proseDismissals = targetKind === 'prose' ? dismissedKeys : (db.dismissedWeeklyProseKeys || []);
      if (process.env.NODE_ENV !== 'production') {
        db.dismissedWeeklyPoemKeys = poemDismissals;
        db.dismissedWeeklyProseKeys = proseDismissals;
        return true;
      }
      if (!isFirestorePersistenceActive() || !adminToken) return false;
      const adminUid = typeof res.locals.adminUid === 'string' ? res.locals.adminUid : undefined;
      const configSynced = await syncDatabaseToFirestore(
        { ...db, dismissedWeeklyPoemKeys: poemDismissals, dismissedWeeklyProseKeys: proseDismissals },
        adminToken,
        adminUid,
        ['meta']
      ).catch(() => false);
      if (!configSynced) return false;
      const highlight = targetKind === 'poem'
        ? (db.weeklyPoems || []).find((item) => item.weekKey === weekKey)
        : (db.weeklyProse || []).find((item) => item.weekKey === weekKey);
      if (highlight && !(await deleteWeeklyHighlightInFirestore(highlight.id, adminToken))) return false;
      db.dismissedWeeklyPoemKeys = poemDismissals;
      db.dismissedWeeklyProseKeys = proseDismissals;
      return true;
    };

    if (kind === 'poem') {
      const list = Array.isArray(db.weeklyPoems) ? db.weeklyPoems : [];
      const index = list.findIndex((item) => item.id === cleanId || item.weekKey === cleanId);
      if (index === -1) {
        res.status(404).json({ error: 'Вірш тижня не знайдено.' });
        return;
      }
      const removed = list[index];
      const prevDismissed = Array.isArray(db.dismissedWeeklyPoemKeys)
        ? db.dismissedWeeklyPoemKeys
        : [];
      const nextDismissed = removed.weekKey
        ? Array.from(new Set([...prevDismissed, removed.weekKey])).slice(-200)
        : prevDismissed;
      if (!(await syncWeeklyDismissal('poem', removed.weekKey, nextDismissed))) {
        res.status(503).json({ error: 'Не вдалося підтвердити зміни «Вірша тижня» у Firebase.' });
        return;
      }
      list.splice(index, 1);
      db.weeklyPoems = list;
      saveDatabase(db, { flushAsync: true, slices: ['meta', 'poems'] });
      res.json({
        deletedId: removed.id,
        weekKey: removed.weekKey,
        weeklyPoems: db.weeklyPoems,
      });
      return;
    }

    const list = Array.isArray(db.weeklyProse) ? db.weeklyProse : [];
    const index = list.findIndex((item) => item.id === cleanId || item.weekKey === cleanId);
    if (index === -1) {
      res.status(404).json({ error: 'Прозу тижня не знайдено.' });
      return;
    }
    const removed = list[index];
    const prevDismissed = Array.isArray(db.dismissedWeeklyProseKeys)
      ? db.dismissedWeeklyProseKeys
      : [];
    const nextDismissed = removed.weekKey
      ? Array.from(new Set([...prevDismissed, removed.weekKey])).slice(-200)
      : prevDismissed;
    if (!(await syncWeeklyDismissal('prose', removed.weekKey, nextDismissed))) {
      res.status(503).json({ error: 'Не вдалося підтвердити зміни «Прози тижня» у Firebase.' });
      return;
    }
    list.splice(index, 1);
    db.weeklyProse = list;
    saveDatabase(db, { flushAsync: true, slices: ['meta', 'prose'] });
    res.json({
      deletedId: removed.id,
      weekKey: removed.weekKey,
      weeklyProse: db.weeklyProse,
    });
  });

  // Delete a literary work (poem, prose, or blog post) from author studio
  app.delete('/api/author/works/:kind/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { kind, id } = req.params;
    if (kind === 'poem') {
      const before = db.poems.length;
      db.poems = db.poems.filter((p) => p.id !== id);
      if (db.poems.length === before) {
        res.status(404).json({ error: 'Вірш не знайдено.' });
        return;
      }
      delete db.poemViews[id];
      delete db.poemVotes[id];
      db.reviews = db.reviews.filter((r) => !(r.targetType === 'poem' && r.targetId === id));
      if (Array.isArray(db.recentRatings)) {
        db.recentRatings = db.recentRatings.filter(
          (r) => !(r.targetType === 'poem' && r.targetId === id)
        );
      }
      cloudPoemLikesByPoemId.delete(id);
      for (const uidSet of cloudPoemLikesByUid.values()) {
        uidSet.delete(id);
      }
      db.guestAccounts = db.guestAccounts.map((acc) => ({
        ...acc,
        likedPoemIds: Array.isArray(acc.likedPoemIds)
          ? acc.likedPoemIds.filter((pid) => pid !== id)
          : [],
      }));
      saveDatabase(db, { slices: ['poems', 'products', 'community'] });
      const adminToken = extractBearerToken(req);
      if (adminToken) {
        void deleteReviewsForTargetInFirestore('poem', id, adminToken);
      }
      res.json({ deletedId: id });
      return;
    }
    if (kind === 'prose') {
      const target = db.prose.find((p) => p.id === id);
      if (!target) {
        res.status(404).json({ error: 'Твір не знайдено.' });
        return;
      }
      const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || undefined;
      if (target.pdfStorageKey) {
        const pdfPath = resolveConfinedFilePath(PROSE_PDF_DIR, target.pdfStorageKey);
        if (pdfPath) {
          await fs.promises.unlink(pdfPath).catch(() => {});
        }
        if (isPostgresActiveRuntime()) {
          await deleteMediaAssetPostgres('prose-pdfs', target.pdfStorageKey);
        } else {
          await deletePrivateMediaAssetFromFirestore('prose_pdf', target.pdfStorageKey, adminToken);
        }
      }
      db.prose = db.prose.filter((p) => p.id !== id);
      delete db.proseViews[id];
      delete db.proseVotes[id];
      db.reviews = db.reviews.filter((r) => !(r.targetType === 'prose' && r.targetId === id));
      if (Array.isArray(db.recentRatings)) {
        db.recentRatings = db.recentRatings.filter(
          (r) => !(r.targetType === 'prose' && r.targetId === id)
        );
      }
      saveDatabase(db, { slices: ['prose', 'products'] });
      if (adminToken) {
        void deleteReviewsForTargetInFirestore('prose', id, adminToken);
      }
      res.json({ deletedId: id });
      return;
    }
    if (kind === 'blog') {
      const before = db.blog.length;
      db.blog = db.blog.filter((p) => p.id !== id);
      if (db.blog.length === before) {
        res.status(404).json({ error: 'Допис не знайдено.' });
        return;
      }
      delete db.blogViews[id];
      saveDatabase(db, { slices: ['blog'] });
      res.json({ deletedId: id });
      return;
    }
    res.status(400).json({ error: 'Невідомий розділ.' });
  });

  // Update an existing poem (title, cycle, content, note, typesetting options)
  app.put('/api/author/works/poem/:id', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const poem = db.poems.find((p) => p.id === id);
    if (!poem) {
      res.status(404).json({ error: 'Вірш не знайдено.' });
      return;
    }
    const {
      title,
      cycle,
      excerpt,
      content,
      note,
      fontSize,
      textAlign,
      lineSpacing,
      textColor,
      backgroundColor,
      imageUrl,
      imagePalette,
      soundcloudTrack,
      soundcloudTracks,
      authorName,
      isCommunity,
      year,
      workStatus,
    } = req.body as {
      title?: unknown;
      cycle?: unknown;
      excerpt?: unknown;
      content?: unknown;
      note?: unknown;
      fontSize?: unknown;
      textAlign?: unknown;
      lineSpacing?: unknown;
      textColor?: unknown;
      backgroundColor?: unknown;
      imageUrl?: unknown;
      imagePalette?: unknown;
      soundcloudTrack?: unknown;
      soundcloudTracks?: unknown;
      authorName?: unknown;
      isCommunity?: unknown;
      year?: unknown;
      workStatus?: unknown;
    };

    if (year !== undefined) {
      const parsedYear = Math.round(Number(year));
      if (!Number.isFinite(parsedYear) || parsedYear < 1900 || parsedYear > 2200) {
        res.status(400).json({ error: 'Рік написання має бути в межах 1900–2200.' });
        return;
      }
      poem.year = parsedYear;
    }
    if (workStatus === 'completed' || workStatus === 'in_progress') {
      poem.workStatus = workStatus;
    } else if (workStatus === null || workStatus === 'none') {
      poem.workStatus = undefined;
    }

    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 240) {
        res.status(400).json({ error: 'Заголовок має містити від 1 до 240 символів.' });
        return;
      }
      poem.title = title.trim();
    }
    if (cycle !== undefined) {
      poem.cycle = typeof cycle === 'string' && cycle.trim() ? cycle.trim() : 'Нові вірші';
    }
    if (content !== undefined) {
      const cleanPoemContent = typeof content === 'string' ? preserveFormattedText(content) : '';
      if (!cleanPoemContent) {
        res.status(400).json({ error: 'Текст вірша не може бути порожнім.' });
        return;
      }
      poem.content = cleanPoemContent;
      poem.excerpt =
        typeof excerpt === 'string' && excerpt.trim()
          ? excerpt.trim()
          : getFirstFormattedExcerptLine(cleanPoemContent, 140) + '...';
    } else if (excerpt !== undefined) {
      poem.excerpt = typeof excerpt === 'string' ? excerpt.trim() : poem.excerpt;
    }
    if (note !== undefined) {
      poem.note = typeof note === 'string' && note.trim() ? note.trim() : undefined;
    }
    if (fontSize !== undefined) {
      poem.fontSize = ['sm', 'base', 'lg', 'xl', '2xl'].includes(String(fontSize))
        ? (fontSize as 'sm' | 'base' | 'lg' | 'xl' | '2xl')
        : undefined;
    }
    if (textAlign !== undefined) {
      poem.textAlign = ['left', 'center', 'right'].includes(String(textAlign))
        ? (textAlign as 'left' | 'center' | 'right')
        : undefined;
    }
    if (lineSpacing !== undefined) {
      poem.lineSpacing = ['tight', 'normal', 'relaxed', 'loose'].includes(String(lineSpacing))
        ? (lineSpacing as 'tight' | 'normal' | 'relaxed' | 'loose')
        : undefined;
    }
    if (textColor !== undefined) {
      poem.textColor =
        typeof textColor === 'string' && textColor.trim()
          ? textColor.trim().slice(0, 32)
          : undefined;
    }
    if (backgroundColor !== undefined) {
      poem.backgroundColor =
        typeof backgroundColor === 'string' && backgroundColor.trim()
          ? backgroundColor.trim().slice(0, 32)
          : undefined;
    }
    if (imageUrl !== undefined) {
      if (imageUrl === null || imageUrl === '') {
        poem.imageUrl = undefined;
        poem.imagePalette = undefined;
      } else {
        const cleanImageUrl = sanitizePoemImageUrl(imageUrl);
        if (!cleanImageUrl) {
          res.status(400).json({ error: 'Некоректне посилання на фото для вірша.' });
          return;
        }
        poem.imageUrl = cleanImageUrl;
      }
    }
    if (imagePalette !== undefined) {
      if (imagePalette === null || !poem.imageUrl) {
        poem.imagePalette = undefined;
      } else {
        const cleanPalette = sanitizePoemImagePalette(imagePalette);
        if (cleanPalette) {
          poem.imagePalette = cleanPalette;
        }
      }
    }
    if (soundcloudTracks !== undefined) {
      if (
        soundcloudTracks === null ||
        (Array.isArray(soundcloudTracks) && soundcloudTracks.length === 0)
      ) {
        poem.soundcloudTracks = undefined;
        poem.soundcloudTrack = undefined;
      } else if (!Array.isArray(soundcloudTracks)) {
        res.status(400).json({ error: 'Некоректний список SoundCloud-треків для вірша.' });
        return;
      } else {
        const cleanTracks = sanitizePoemSoundCloudTracks(soundcloudTracks);
        if (cleanTracks.length === 0) {
          res.status(400).json({ error: 'Некоректні дані SoundCloud-треків для вірша.' });
          return;
        }
        poem.soundcloudTracks = cleanTracks;
        poem.soundcloudTrack = cleanTracks[0];
      }
    } else if (soundcloudTrack !== undefined) {
      if (soundcloudTrack === null) {
        poem.soundcloudTrack = undefined;
        poem.soundcloudTracks = undefined;
      } else {
        const cleanTrack = sanitizePoemSoundCloudTrack(soundcloudTrack);
        if (!cleanTrack) {
          res.status(400).json({ error: 'Некоректні дані SoundCloud-треку для вірша.' });
          return;
        }
        poem.soundcloudTrack = cleanTrack;
        poem.soundcloudTracks = [cleanTrack];
      }
    }

    if (typeof isCommunity === 'boolean') {
      poem.isCommunity = isCommunity || undefined;
    }
    if (typeof authorName === 'string') {
      poem.authorName = authorName.trim() ? authorName.trim().slice(0, 80) : undefined;
    }

    saveDatabase(db, { slices: ['poems'] });
    res.json({ item: poem });
  });

  // Author Studio: Reorder poems display sequence
  app.put('/api/author/poems/reorder', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { orderedIds } = req.body as { orderedIds?: unknown };
    if (!Array.isArray(orderedIds)) {
      res.status(400).json({ error: 'Очікується масив ідентифікаторів віршів.' });
      return;
    }

    const byId = new Map(db.poems.map((p) => [p.id, p]));
    const seen = new Set<string>();
    const reordered: RawPoem[] = [];

    for (const rawId of orderedIds) {
      if (typeof rawId !== 'string') continue;
      const cleanId = rawId.trim();
      if (!cleanId || seen.has(cleanId)) continue;
      const found = byId.get(cleanId);
      if (found) {
        seen.add(cleanId);
        reordered.push(found);
      }
    }

    for (const poem of db.poems) {
      if (!seen.has(poem.id)) {
        reordered.push(poem);
      }
    }

    db.poems = reordered;
    saveDatabase(db, { slices: ['poems'] });
    res.json({ poems: db.poems });
  });

  // Author Studio: List all reader poem submissions
  app.get('/api/author/poem-submissions', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (adminToken && shouldHydrateCatalogFromFirestore(db) && !isFirestoreQuotaBlocked()) {
      const hydrated = await hydrateAdminPoemSubmissionsFromFirestore(db, adminToken);
      if (hydrated) saveDatabase(db, { slices: ['poems'] });
    }
    const items = [...(db.poemSubmissions || [])].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    );
    res.json({ submissions: items });
  });

  // Author Studio: Edit a reader's poem submission before or alongside moderation
  app.put('/api/author/poem-submissions/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const submission = (db.poemSubmissions || []).find((s) => s.id === id);
    if (!submission) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const prevModerationNote = submission.moderationNote || '';

    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 200) {
        res.status(400).json({ error: 'Назва вірша має містити від 1 до 200 символів.' });
        return;
      }
      submission.title = body.title.trim();
    }
    if (body.cycle !== undefined) {
      submission.cycle = typeof body.cycle === 'string' ? body.cycle.trim().slice(0, 160) : '';
    }
    if (body.authorName !== undefined) {
      if (typeof body.authorName === 'string' && body.authorName.trim()) {
        submission.authorName = body.authorName.trim().slice(0, 80);
      }
    }
    if (body.content !== undefined) {
      const cleanSubContent =
        typeof body.content === 'string' ? preserveFormattedText(body.content) : '';
      if (!cleanSubContent || cleanSubContent.length > 50000) {
        res.status(400).json({ error: 'Текст вірша має містити від 1 до 50 000 символів.' });
        return;
      }
      submission.content = cleanSubContent;
    }
    if (body.workStatus === 'completed' || body.workStatus === 'in_progress') {
      submission.workStatus = body.workStatus;
    }
    if (body.note !== undefined) {
      submission.note =
        typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 1000) : undefined;
    }
    if (body.moderationNote !== undefined) {
      submission.moderationNote =
        typeof body.moderationNote === 'string' && body.moderationNote.trim()
          ? body.moderationNote.trim().slice(0, 1000)
          : undefined;
    }
    if (body.fontSize !== undefined) {
      submission.fontSize = ['sm', 'base', 'lg', 'xl', '2xl'].includes(String(body.fontSize))
        ? (body.fontSize as PoemSubmissionRecord['fontSize'])
        : undefined;
    }
    if (body.textAlign !== undefined) {
      submission.textAlign = ['left', 'center', 'right'].includes(String(body.textAlign))
        ? (body.textAlign as PoemSubmissionRecord['textAlign'])
        : undefined;
    }
    if (body.lineSpacing !== undefined) {
      submission.lineSpacing = ['tight', 'normal', 'relaxed', 'loose'].includes(
        String(body.lineSpacing)
      )
        ? (body.lineSpacing as PoemSubmissionRecord['lineSpacing'])
        : undefined;
    }
    if (body.textColor !== undefined) {
      submission.textColor =
        typeof body.textColor === 'string' && body.textColor.trim()
          ? body.textColor.trim().slice(0, 32)
          : undefined;
    }
    if (body.backgroundColor !== undefined) {
      submission.backgroundColor =
        typeof body.backgroundColor === 'string' && body.backgroundColor.trim()
          ? body.backgroundColor.trim().slice(0, 32)
          : undefined;
    }
    if (body.imageUrl !== undefined) {
      if (body.imageUrl === null || body.imageUrl === '') {
        submission.imageUrl = undefined;
        submission.imagePalette = undefined;
      } else {
        const cleanImageUrl = sanitizePoemImageUrl(body.imageUrl);
        if (!cleanImageUrl) {
          res.status(400).json({ error: 'Некоректне посилання на фото.' });
          return;
        }
        submission.imageUrl = cleanImageUrl;
      }
    }
    if (body.imagePalette !== undefined) {
      if (body.imagePalette === null || !submission.imageUrl) {
        submission.imagePalette = undefined;
      } else {
        const cleanPalette = sanitizePoemImagePalette(body.imagePalette);
        if (cleanPalette) {
          submission.imagePalette = cleanPalette;
        }
      }
    }
    if (body.soundcloudTracks !== undefined) {
      if (
        body.soundcloudTracks === null ||
        (Array.isArray(body.soundcloudTracks) && body.soundcloudTracks.length === 0)
      ) {
        submission.soundcloudTracks = undefined;
        submission.soundcloudTrack = undefined;
      } else if (!Array.isArray(body.soundcloudTracks)) {
        res.status(400).json({ error: 'Некоректний список SoundCloud-треків.' });
        return;
      } else {
        const cleanTracks = sanitizePoemSoundCloudTracks(body.soundcloudTracks);
        if (cleanTracks.length === 0) {
          res.status(400).json({ error: 'Некоректні дані SoundCloud-треків.' });
          return;
        }
        submission.soundcloudTracks = cleanTracks;
        submission.soundcloudTrack = cleanTracks[0];
      }
    } else if (body.soundcloudTrack !== undefined) {
      if (body.soundcloudTrack === null) {
        submission.soundcloudTrack = undefined;
        submission.soundcloudTracks = undefined;
      } else {
        const cleanTrack = sanitizePoemSoundCloudTrack(body.soundcloudTrack);
        if (!cleanTrack) {
          res.status(400).json({ error: 'Некоректні дані SoundCloud-треку.' });
          return;
        }
        submission.soundcloudTrack = cleanTrack;
        submission.soundcloudTracks = [cleanTrack];
      }
    }

    const nowIso = new Date().toISOString();
    submission.updatedAt = nowIso;
    if ((submission.moderationNote || '') !== prevModerationNote && Boolean(submission.moderationNote?.trim())) {
      submission.userNotifiedAt = nowIso;
      submission.readByAuthorUser = false;
    }

    if (submission.publishedPoemId && submission.status === 'approved') {
      const published = db.poems.find((p) => p.id === submission.publishedPoemId);
      if (published) {
        published.title = submission.title;
        published.cycle = submission.cycle || 'Вірші читачів';
        published.content = submission.content;
        published.excerpt = getFirstFormattedExcerptLine(submission.content, 140) + '...';
        published.note = submission.note;
        published.workStatus = submission.workStatus;
        published.fontSize = submission.fontSize;
        published.textAlign = submission.textAlign;
        published.lineSpacing = submission.lineSpacing;
        published.textColor = submission.textColor;
        published.backgroundColor = submission.backgroundColor;
        published.imageUrl = submission.imageUrl;
        published.imagePalette = submission.imagePalette;
        published.soundcloudTracks = submission.soundcloudTracks;
        published.soundcloudTrack = submission.soundcloudTracks?.[0] || submission.soundcloudTrack;
        published.authorName = submission.authorName;
      }
    }

    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { poemSubmissionIds: [submission.id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['poems', 'meta'] });
    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const synced = await syncPoemSubmissionToFirestore(submission, adminToken, {
        isAdmin: true,
      }).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { poemSubmissionIds: [submission.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ submission });
  });

  // Author Studio: Approve (with optional last-mile edits) & publish a reader's poem submission
  app.post('/api/author/poem-submissions/:id/approve', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const submission = (db.poemSubmissions || []).find((s) => s.id === id);
    if (!submission) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.title === 'string' && body.title.trim()) {
      submission.title = body.title.trim().slice(0, 200);
    }
    if (typeof body.cycle === 'string') {
      submission.cycle = body.cycle.trim().slice(0, 160);
    }
    if (typeof body.authorName === 'string' && body.authorName.trim()) {
      submission.authorName = body.authorName.trim().slice(0, 80);
    }
    if (typeof body.content === 'string') {
      const cleanApproveContent = preserveFormattedText(body.content).slice(0, 50000);
      if (cleanApproveContent) submission.content = cleanApproveContent;
    }
    if (body.workStatus === 'completed' || body.workStatus === 'in_progress') {
      submission.workStatus = body.workStatus;
    }
    if (body.note !== undefined) {
      submission.note =
        typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 1000) : undefined;
    }
    if (body.moderationNote !== undefined) {
      submission.moderationNote =
        typeof body.moderationNote === 'string' && body.moderationNote.trim()
          ? body.moderationNote.trim().slice(0, 1000)
          : undefined;
    }
    if (body.fontSize !== undefined) {
      submission.fontSize = ['sm', 'base', 'lg', 'xl', '2xl'].includes(String(body.fontSize))
        ? (body.fontSize as PoemSubmissionRecord['fontSize'])
        : undefined;
    }
    if (body.textAlign !== undefined) {
      submission.textAlign = ['left', 'center', 'right'].includes(String(body.textAlign))
        ? (body.textAlign as PoemSubmissionRecord['textAlign'])
        : undefined;
    }
    if (body.lineSpacing !== undefined) {
      submission.lineSpacing = ['tight', 'normal', 'relaxed', 'loose'].includes(
        String(body.lineSpacing)
      )
        ? (body.lineSpacing as PoemSubmissionRecord['lineSpacing'])
        : undefined;
    }
    if (body.textColor !== undefined) {
      submission.textColor =
        typeof body.textColor === 'string' && body.textColor.trim()
          ? body.textColor.trim().slice(0, 32)
          : undefined;
    }
    if (body.backgroundColor !== undefined) {
      submission.backgroundColor =
        typeof body.backgroundColor === 'string' && body.backgroundColor.trim()
          ? body.backgroundColor.trim().slice(0, 32)
          : undefined;
    }
    if (body.imageUrl !== undefined) {
      if (body.imageUrl === null || body.imageUrl === '') {
        submission.imageUrl = undefined;
        submission.imagePalette = undefined;
      } else {
        const cleanImageUrl = sanitizePoemImageUrl(body.imageUrl);
        if (cleanImageUrl) submission.imageUrl = cleanImageUrl;
      }
    }
    if (body.imagePalette !== undefined) {
      if (body.imagePalette === null || !submission.imageUrl) {
        submission.imagePalette = undefined;
      } else {
        const cleanPalette = sanitizePoemImagePalette(body.imagePalette);
        if (cleanPalette) submission.imagePalette = cleanPalette;
      }
    }
    if (body.soundcloudTracks !== undefined) {
      if (
        body.soundcloudTracks === null ||
        (Array.isArray(body.soundcloudTracks) && body.soundcloudTracks.length === 0)
      ) {
        submission.soundcloudTracks = undefined;
        submission.soundcloudTrack = undefined;
      } else if (Array.isArray(body.soundcloudTracks)) {
        const cleanTracks = sanitizePoemSoundCloudTracks(body.soundcloudTracks);
        if (cleanTracks.length > 0) {
          submission.soundcloudTracks = cleanTracks;
          submission.soundcloudTrack = cleanTracks[0];
        }
      }
    } else if (body.soundcloudTrack !== undefined) {
      if (body.soundcloudTrack === null) {
        submission.soundcloudTrack = undefined;
        submission.soundcloudTracks = undefined;
      } else {
        const cleanTrack = sanitizePoemSoundCloudTrack(body.soundcloudTrack);
        if (cleanTrack) {
          submission.soundcloudTrack = cleanTrack;
          submission.soundcloudTracks = [cleanTrack];
        }
      }
    }

    const excerpt = getFirstFormattedExcerptLine(submission.content, 140) + '...';

    let publishedPoem = submission.publishedPoemId
      ? db.poems.find((p) => p.id === submission.publishedPoemId)
      : undefined;
    const isNewlyPublishedPoem = !publishedPoem;

    const resolvedSubTracks =
      Array.isArray(submission.soundcloudTracks) && submission.soundcloudTracks.length > 0
        ? submission.soundcloudTracks
        : submission.soundcloudTrack
          ? [submission.soundcloudTrack]
          : [];

    if (!publishedPoem) {
      publishedPoem = {
        id:
          submission.publishedPoemId ||
          `poem-comm-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
        title: submission.title,
        cycle: submission.cycle || 'Вірші читачів',
        year: submission.year || new Date().getFullYear() || 2026,
        excerpt,
        content: submission.content,
        note: submission.note,
        workStatus: submission.workStatus || 'completed',
        fontSize: submission.fontSize,
        textAlign: submission.textAlign,
        lineSpacing: submission.lineSpacing,
        textColor: submission.textColor,
        backgroundColor: submission.backgroundColor,
        ...(submission.imageUrl ? { imageUrl: submission.imageUrl } : {}),
        ...(submission.imageUrl && submission.imagePalette
          ? { imagePalette: submission.imagePalette }
          : {}),
        ...(resolvedSubTracks.length > 0
          ? {
              soundcloudTrack: resolvedSubTracks[0],
              soundcloudTracks: resolvedSubTracks,
            }
          : {}),
        isCommunity: true,
        authorUid: submission.authorUid,
        authorName: submission.authorName,
        ...(submission.authorPhotoUrl ? { authorPhotoUrl: submission.authorPhotoUrl } : {}),
        submissionId: submission.id,
      };
      db.poems.unshift(publishedPoem);
    } else {
      publishedPoem.title = submission.title;
      publishedPoem.cycle = submission.cycle || 'Вірші читачів';
      publishedPoem.excerpt = excerpt;
      publishedPoem.content = submission.content;
      publishedPoem.note = submission.note;
      publishedPoem.workStatus = submission.workStatus || 'completed';
      publishedPoem.fontSize = submission.fontSize;
      publishedPoem.textAlign = submission.textAlign;
      publishedPoem.lineSpacing = submission.lineSpacing;
      publishedPoem.textColor = submission.textColor;
      publishedPoem.backgroundColor = submission.backgroundColor;
      publishedPoem.imageUrl = submission.imageUrl;
      publishedPoem.imagePalette = submission.imageUrl ? submission.imagePalette : undefined;
      publishedPoem.soundcloudTracks = resolvedSubTracks.length > 0 ? resolvedSubTracks : undefined;
      publishedPoem.soundcloudTrack = resolvedSubTracks[0];
      publishedPoem.isCommunity = true;
      publishedPoem.authorUid = submission.authorUid;
      publishedPoem.authorName = submission.authorName;
      publishedPoem.authorPhotoUrl = submission.authorPhotoUrl;
      publishedPoem.submissionId = submission.id;
    }

    const nowIso = new Date().toISOString();
    submission.status = 'approved';
    submission.publishedPoemId = publishedPoem.id;
    submission.userNotifiedAt = nowIso;
    submission.readByAuthorUser = false;
    submission.updatedAt = nowIso;
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { poemSubmissionIds: [submission.id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['poems', 'meta'] });

    if (isNewlyPublishedPoem) {
      appendSystemNewsMessage(db, {
        systemKind: 'new_poem',
        dedupeKey: `new_poem:${publishedPoem.id}`,
        text: `Новий вірш у спільноті від ${publishedPoem.authorName || 'автора'}: «${publishedPoem.title}»`,
        attachment: {
          type: 'poem',
          id: publishedPoem.id,
          title: publishedPoem.title.slice(0, 160),
          subtitle: (publishedPoem.cycle || 'Вірші читачів').slice(0, 100),
        },
      });
    }

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (isPostgresActiveRuntime()) {
      if (publishedPoem.imageUrl?.startsWith('/uploads/')) {
        const filename = path.basename(publishedPoem.imageUrl.slice('/uploads/'.length).split('?')[0]);
        const localFile = resolveConfinedFilePath(UPLOADS_DIR, filename);
        if (localFile) {
          try {
            const buf = await fs.promises.readFile(localFile);
            const ext = path.extname(filename).toLowerCase();
            const mime =
              ext === '.png'
                ? 'image/png'
                : ext === '.webp'
                  ? 'image/webp'
                  : ext === '.gif'
                    ? 'image/gif'
                    : 'image/jpeg';
            await saveMediaAssetPostgres('uploads', filename, buf, mime);
          } catch {
            // Non-fatal media asset sync
          }
        }
      }
    } else if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      if (publishedPoem.imageUrl?.startsWith('/uploads/')) {
        const filename = path.basename(publishedPoem.imageUrl.slice('/uploads/'.length).split('?')[0]);
        const localFile = resolveConfinedFilePath(UPLOADS_DIR, filename);
        if (localFile) {
          try {
            const buf = await fs.promises.readFile(localFile);
            const ext = path.extname(filename).toLowerCase();
            const mime =
              ext === '.png'
                ? 'image/png'
                : ext === '.webp'
                  ? 'image/webp'
                  : ext === '.gif'
                    ? 'image/gif'
                    : 'image/jpeg';
            await saveMediaAssetToFirestore(filename, mime, buf, adminToken);
          } catch {
            // Non-fatal media asset sync
          }
        }
      }
      const synced = await syncPoemSubmissionToFirestore(submission, adminToken, {
        isAdmin: true,
      }).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { poemSubmissionIds: [submission.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ submission, poem: publishedPoem });
  });

  // Author Studio: Reject a reader's poem submission
  app.post('/api/author/poem-submissions/:id/reject', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const submission = (db.poemSubmissions || []).find((s) => s.id === id);
    if (!submission) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }

    const body = (req.body || {}) as { moderationNote?: unknown };
    if (typeof body.moderationNote === 'string') {
      submission.moderationNote = body.moderationNote.trim()
        ? body.moderationNote.trim().slice(0, 1000)
        : undefined;
    }
    const nowIso = new Date().toISOString();
    submission.status = 'rejected';
    submission.userNotifiedAt = nowIso;
    submission.readByAuthorUser = false;
    submission.updatedAt = nowIso;
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { poemSubmissionIds: [submission.id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['poems', 'meta'] });

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const synced = await syncPoemSubmissionToFirestore(submission, adminToken, {
        isAdmin: true,
      }).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { poemSubmissionIds: [submission.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ submission });
  });

  // Author Studio: Delete a reader's poem submission
  app.delete('/api/author/poem-submissions/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const before = (db.poemSubmissions || []).length;
    db.poemSubmissions = (db.poemSubmissions || []).filter((s) => s.id !== id);
    if (db.poemSubmissions.length === before) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }
    recordDeletedEntityId(db, 'poemSubmission', id);
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { deletedPoemSubmissionIds: [id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['poems', 'meta'] });

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const delOk = await deletePoemSubmissionInFirestore(id, adminToken).catch(() => false);
      if (delOk) {
        clearFlushedPendingFirestoreSync(db, { deletedPoemSubmissionIds: [id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ deletedId: id });
  });

  // Author Studio: List all reader prose submissions
  app.get('/api/author/prose-submissions', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (adminToken && shouldHydrateCatalogFromFirestore(db) && !isFirestoreQuotaBlocked()) {
      const hydrated = await hydrateAdminProseSubmissionsFromFirestore(db, adminToken);
      if (hydrated) saveDatabase(db, { slices: ['prose'] });
    }
    const items = [...(db.proseSubmissions || [])].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    );
    res.json({ submissions: items });
  });

  // Author Studio: Edit a reader's prose submission before or alongside moderation
  app.put('/api/author/prose-submissions/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const submission = (db.proseSubmissions || []).find((s) => s.id === id);
    if (!submission) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const prevModerationNote = submission.moderationNote || '';

    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || !body.title.trim() || body.title.trim().length > 240) {
        res.status(400).json({ error: 'Назва твору має містити від 1 до 240 символів.' });
        return;
      }
      submission.title = body.title.trim();
    }
    if (body.genre !== undefined) {
      submission.genre =
        typeof body.genre === 'string' && body.genre.trim()
          ? body.genre.trim().slice(0, 120)
          : 'Оповідання';
    }
    if (body.authorName !== undefined) {
      if (typeof body.authorName === 'string' && body.authorName.trim()) {
        submission.authorName = body.authorName.trim().slice(0, 80);
      }
    }
    if (body.slogan !== undefined) {
      submission.slogan =
        typeof body.slogan === 'string' && body.slogan.trim()
          ? body.slogan.trim().slice(0, 500)
          : undefined;
    }
    if (body.excerpt !== undefined) {
      submission.excerpt =
        typeof body.excerpt === 'string' && body.excerpt.trim()
          ? body.excerpt.trim().slice(0, 2000)
          : undefined;
    }
    if (body.content !== undefined) {
      const cleanProseSubContent =
        typeof body.content === 'string' ? preserveFormattedText(body.content) : '';
      if (!cleanProseSubContent || cleanProseSubContent.length > 250000) {
        res.status(400).json({ error: 'Текст твору має містити від 1 до 250 000 символів.' });
        return;
      }
      submission.content = cleanProseSubContent;
    }
    if (body.workStatus === 'completed' || body.workStatus === 'in_progress') {
      submission.workStatus = body.workStatus;
    }
    if (body.moderationNote !== undefined) {
      submission.moderationNote =
        typeof body.moderationNote === 'string' && body.moderationNote.trim()
          ? body.moderationNote.trim().slice(0, 1000)
          : undefined;
    }
    if (body.moodboardUrls !== undefined) {
      if (
        body.moodboardUrls === null ||
        (Array.isArray(body.moodboardUrls) && body.moodboardUrls.length === 0)
      ) {
        submission.moodboardUrls = undefined;
      } else if (Array.isArray(body.moodboardUrls)) {
        const cleaned = Array.from(
          new Set(
            body.moodboardUrls
              .map((item) => sanitizePoemImageUrl(item))
              .filter((item): item is string => Boolean(item))
          )
        ).slice(0, 8);
        submission.moodboardUrls = cleaned.length > 0 ? cleaned : undefined;
      }
    }

    const nowIso = new Date().toISOString();
    submission.pages = computeProseWorkPages({ content: submission.content, fallbackPages: 1 });
    submission.totalWords = countProseWords(submission.content);
    submission.updatedAt = nowIso;
    if ((submission.moderationNote || '') !== prevModerationNote && Boolean(submission.moderationNote?.trim())) {
      submission.userNotifiedAt = nowIso;
      submission.readByAuthorUser = false;
    }

    if (submission.publishedProseId && submission.status === 'approved') {
      const published = db.prose.find((p) => p.id === submission.publishedProseId);
      if (published) {
        published.title = submission.title;
        published.genre = submission.genre || 'Оповідання';
        published.slogan = submission.slogan || '';
        published.excerpt =
          submission.excerpt || getFirstFormattedExcerptLine(submission.content, 240);
        published.content = submission.content;
        published.status = submission.workStatus || published.status || 'completed';
        published.pages = computeProseWorkPages({
          content: submission.content,
          chapters: published.chapters,
          hasPdf: Boolean(published.pdfStorageKey),
          fallbackPages: 1,
        });
        published.moodboardUrls = submission.moodboardUrls ? [...submission.moodboardUrls] : [];
        published.authorName = submission.authorName;
      }
    }

    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { proseSubmissionIds: [submission.id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['prose', 'meta'] });
    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const synced = await syncProseSubmissionToFirestore(submission, adminToken, {
        isAdmin: true,
      }).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { proseSubmissionIds: [submission.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ submission });
  });

  // Author Studio: Approve (with optional last-mile edits) & publish a reader's prose submission
  app.post('/api/author/prose-submissions/:id/approve', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const submission = (db.proseSubmissions || []).find((s) => s.id === id);
    if (!submission) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.title === 'string' && body.title.trim()) {
      submission.title = body.title.trim().slice(0, 240);
    }
    if (typeof body.genre === 'string') {
      submission.genre = body.genre.trim() ? body.genre.trim().slice(0, 120) : 'Оповідання';
    }
    if (typeof body.authorName === 'string' && body.authorName.trim()) {
      submission.authorName = body.authorName.trim().slice(0, 80);
    }
    if (body.slogan !== undefined) {
      submission.slogan =
        typeof body.slogan === 'string' && body.slogan.trim()
          ? body.slogan.trim().slice(0, 500)
          : undefined;
    }
    if (body.excerpt !== undefined) {
      submission.excerpt =
        typeof body.excerpt === 'string' && body.excerpt.trim()
          ? body.excerpt.trim().slice(0, 2000)
          : undefined;
    }
    if (typeof body.content === 'string') {
      const cleanProseApprove = preserveFormattedText(body.content).slice(0, 250000);
      if (cleanProseApprove) submission.content = cleanProseApprove;
    }
    if (body.workStatus === 'completed' || body.workStatus === 'in_progress') {
      submission.workStatus = body.workStatus;
    }
    if (body.moderationNote !== undefined) {
      submission.moderationNote =
        typeof body.moderationNote === 'string' && body.moderationNote.trim()
          ? body.moderationNote.trim().slice(0, 1000)
          : undefined;
    }
    if (body.moodboardUrls !== undefined) {
      if (
        body.moodboardUrls === null ||
        (Array.isArray(body.moodboardUrls) && body.moodboardUrls.length === 0)
      ) {
        submission.moodboardUrls = undefined;
      } else if (Array.isArray(body.moodboardUrls)) {
        const cleaned = Array.from(
          new Set(
            body.moodboardUrls
              .map((item) => sanitizePoemImageUrl(item))
              .filter((item): item is string => Boolean(item))
          )
        ).slice(0, 8);
        submission.moodboardUrls = cleaned.length > 0 ? cleaned : undefined;
      }
    }

    const computedPages = computeProseWorkPages({ content: submission.content, fallbackPages: 1 });
    const computedWords = countProseWords(submission.content);
    submission.pages = computedPages;
    submission.totalWords = computedWords;

    const resolvedExcerpt =
      submission.excerpt || getFirstFormattedExcerptLine(submission.content, 240);

    const publishedAtLabel = new Date().toLocaleDateString('uk-UA', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    const isNewlyPublishedProse =
      submission.status !== 'approved' &&
      !(submission.publishedProseId && db.prose.some((p) => p.id === submission.publishedProseId));

    let publishedProse = submission.publishedProseId
      ? db.prose.find((p) => p.id === submission.publishedProseId)
      : undefined;

    if (!publishedProse) {
      publishedProse = {
        id:
          submission.publishedProseId ||
          `prose-comm-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
        title: submission.title,
        genre: submission.genre || 'Оповідання',
        pages: computedPages,
        publishedAt: publishedAtLabel,
        slogan: submission.slogan || '',
        excerpt: resolvedExcerpt,
        content: submission.content,
        chapters: [],
        tagIds: [],
        status: submission.workStatus || 'completed',
        accessMode: 'public',
        requiresAuth: false,
        isPaid: false,
        priceUah: 0,
        moodboardUrls: submission.moodboardUrls ? [...submission.moodboardUrls] : [],
        isCommunity: true,
        authorUid: submission.authorUid,
        authorName: submission.authorName,
        ...(submission.authorPhotoUrl ? { authorPhotoUrl: submission.authorPhotoUrl } : {}),
        submissionId: submission.id,
      };
      db.prose.unshift(publishedProse);
    } else {
      publishedProse.title = submission.title;
      publishedProse.genre = submission.genre || 'Оповідання';
      publishedProse.pages = computeProseWorkPages({
        content: submission.content,
        chapters: publishedProse.chapters,
        hasPdf: Boolean(publishedProse.pdfStorageKey),
        fallbackPages: 1,
      });
      publishedProse.slogan = submission.slogan || '';
      publishedProse.excerpt = resolvedExcerpt;
      publishedProse.content = submission.content;
      publishedProse.status = submission.workStatus || publishedProse.status || 'completed';
      publishedProse.accessMode = 'public';
      publishedProse.requiresAuth = false;
      publishedProse.isPaid = false;
      publishedProse.priceUah = 0;
      publishedProse.moodboardUrls = submission.moodboardUrls ? [...submission.moodboardUrls] : [];
      publishedProse.isCommunity = true;
      publishedProse.authorUid = submission.authorUid;
      publishedProse.authorName = submission.authorName;
      publishedProse.authorPhotoUrl = submission.authorPhotoUrl;
      publishedProse.submissionId = submission.id;
    }

    const nowIso = new Date().toISOString();
    submission.status = 'approved';
    submission.publishedProseId = publishedProse.id;
    submission.userNotifiedAt = nowIso;
    submission.readByAuthorUser = false;
    submission.updatedAt = nowIso;
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { proseSubmissionIds: [submission.id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['prose', 'meta'] });

    if (isNewlyPublishedProse) {
      appendSystemNewsMessage(db, {
        systemKind: 'new_prose',
        dedupeKey: `new_prose:${publishedProse.id}`,
        text: `Нова проза у спільноті від ${publishedProse.authorName || 'автора'}: «${publishedProse.title}»`,
        attachment: {
          type: 'prose',
          id: publishedProse.id,
          title: publishedProse.title.slice(0, 160),
          subtitle: (publishedProse.genre || 'Проза читачів').slice(0, 100),
        },
      });
    }

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (isPostgresActiveRuntime()) {
      for (const mediaUrl of publishedProse.moodboardUrls || []) {
        if (mediaUrl.startsWith('/uploads/')) {
          const filename = path.basename(mediaUrl.slice('/uploads/'.length).split('?')[0]);
          const localFile = resolveConfinedFilePath(UPLOADS_DIR, filename);
          if (localFile) {
            try {
              const buf = await fs.promises.readFile(localFile);
              const ext = path.extname(filename).toLowerCase();
              const mime =
                ext === '.png'
                  ? 'image/png'
                  : ext === '.webp'
                    ? 'image/webp'
                    : ext === '.gif'
                      ? 'image/gif'
                      : 'image/jpeg';
              await saveMediaAssetPostgres('uploads', filename, buf, mime);
            } catch {
              // Non-fatal media asset sync
            }
          }
        }
      }
    } else if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      for (const mediaUrl of publishedProse.moodboardUrls || []) {
        if (mediaUrl.startsWith('/uploads/')) {
          const filename = path.basename(mediaUrl.slice('/uploads/'.length).split('?')[0]);
          const localFile = resolveConfinedFilePath(UPLOADS_DIR, filename);
          if (localFile) {
            try {
              const buf = await fs.promises.readFile(localFile);
              const ext = path.extname(filename).toLowerCase();
              const mime =
                ext === '.png'
                  ? 'image/png'
                  : ext === '.webp'
                    ? 'image/webp'
                    : ext === '.gif'
                      ? 'image/gif'
                      : 'image/jpeg';
              await saveMediaAssetToFirestore(filename, mime, buf, adminToken);
            } catch {
              // Non-fatal media asset sync
            }
          }
        }
      }
      const synced = await syncProseSubmissionToFirestore(submission, adminToken, {
        isAdmin: true,
      }).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { proseSubmissionIds: [submission.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ submission, prose: enrichProseForAuthor(publishedProse, db) });
  });

  // Author Studio: Reject a reader's prose submission
  app.post('/api/author/prose-submissions/:id/reject', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const submission = (db.proseSubmissions || []).find((s) => s.id === id);
    if (!submission) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }

    const body = (req.body || {}) as { moderationNote?: unknown };
    if (typeof body.moderationNote === 'string') {
      submission.moderationNote = body.moderationNote.trim()
        ? body.moderationNote.trim().slice(0, 1000)
        : undefined;
    }
    const nowIso = new Date().toISOString();
    submission.status = 'rejected';
    submission.userNotifiedAt = nowIso;
    submission.readByAuthorUser = false;
    submission.updatedAt = nowIso;
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { proseSubmissionIds: [submission.id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['prose', 'meta'] });

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const synced = await syncProseSubmissionToFirestore(submission, adminToken, {
        isAdmin: true,
      }).catch(() => false);
      if (synced) {
        clearFlushedPendingFirestoreSync(db, { proseSubmissionIds: [submission.id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ submission });
  });

  // Author Studio: Delete a reader's prose submission
  app.delete('/api/author/prose-submissions/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const before = (db.proseSubmissions || []).length;
    db.proseSubmissions = (db.proseSubmissions || []).filter((s) => s.id !== id);
    if (db.proseSubmissions.length === before) {
      res.status(404).json({ error: 'Заявку не знайдено.' });
      return;
    }
    recordDeletedEntityId(db, 'proseSubmission', id);
    const shouldSyncCloud = !isPostgresActiveRuntime() && isFirestorePersistenceActive();
    if (shouldSyncCloud) {
      enqueuePendingFirestoreSync(db, { deletedProseSubmissionIds: [id] }, { persistMeta: false });
    }
    saveDatabase(db, { slices: ['prose', 'meta'] });

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || '';
    if (shouldSyncCloud && adminToken && !isFirestoreQuotaBlocked()) {
      const delOk = await deleteProseSubmissionInFirestore(id, adminToken).catch(() => false);
      if (delOk) {
        clearFlushedPendingFirestoreSync(db, { deletedProseSubmissionIds: [id] });
        saveDatabase(db, { bumpCatalogRevision: false, flushAsync: true, slices: ['meta'] });
      }
    }

    res.json({ deletedId: id });
  });

  // Update an existing blog post (title, category, excerpt, content with embedded photos & SoundCloud tracks)
  app.put('/api/author/works/blog/:id', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const post = db.blog.find((b) => b.id === id);
    if (!post) {
      res.status(404).json({ error: 'Допис не знайдено.' });
      return;
    }
    const { title, category, excerpt, content, coverImage } = req.body as {
      title?: unknown;
      category?: unknown;
      excerpt?: unknown;
      content?: unknown;
      coverImage?: unknown;
    };

    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 240) {
        res.status(400).json({ error: 'Заголовок має містити від 1 до 240 символів.' });
        return;
      }
      post.title = title.trim();
    }

    if (category !== undefined && typeof category === 'string') {
      post.category = category.trim().slice(0, 120) || 'Авторське кіно';
    }

    if (coverImage !== undefined) {
      if (coverImage === null || (typeof coverImage === 'string' && !coverImage.trim())) {
        delete post.coverImage;
      } else if (isValidBlogPhotoUrl(coverImage)) {
        post.coverImage = coverImage.trim();
      }
    }

    if (content !== undefined) {
      if (typeof content !== 'string' || !content.trim() || content.length > 200000) {
        res.status(400).json({ error: 'Текст допису не може бути порожнім.' });
        return;
      }
      post.content = content.trim();
      const plainText = stripBlogMediaTokens(post.content);
      const words = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
      post.readingMinutes = Math.max(1, Math.ceil(words / 180));
    }

    if (excerpt !== undefined && typeof excerpt === 'string') {
      const trimmedExcerpt = excerpt.trim().slice(0, 2000);
      if (trimmedExcerpt) {
        post.excerpt = trimmedExcerpt;
      } else {
        const plainText = stripBlogMediaTokens(post.content);
        post.excerpt =
          (plainText.split('\n').find((line) => line.trim().length > 0)?.slice(0, 140) ||
            post.title) + '...';
      }
    }

    saveDatabase(db, { slices: ['blog'] });
    res.json({ item: enrichBlogPost(post, db) });
  });

  // Resolve SoundCloud track metadata for embedding inside blog posts (Admin-only)
  app.post('/api/author/blog/resolve-soundcloud', async (req: Request, res: Response) => {
    const body = req.body as { url?: unknown; urls?: unknown };
    const candidateInputs: string[] = [];

    if (typeof body.url === 'string' && body.url.trim()) {
      for (const part of body.url.split(/[\r\n]+/)) {
        const clean = part.trim();
        if (clean) candidateInputs.push(clean);
      }
    }
    if (Array.isArray(body.urls)) {
      for (const item of body.urls) {
        if (typeof item === 'string' && item.trim()) {
          candidateInputs.push(item.trim());
        }
      }
    }

    const uniqueInputs = Array.from(new Set(candidateInputs)).slice(0, 15);
    if (uniqueInputs.length === 0) {
      res.status(400).json({ error: 'Вставте посилання на пісню або трек у SoundCloud.' });
      return;
    }

    const tracks: Array<{
      id: string;
      kind: 'track';
      title: string;
      artist: string;
      soundcloudUrl: string;
      embedTargetUrl: string;
      artworkUrl?: string;
    }> = [];

    for (const rawUrl of uniqueInputs) {
      const resolved = await resolveSoundCloudTrackMetadata(rawUrl);
      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }
      tracks.push({
        id: `blog_sc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        kind: 'track',
        title: resolved.track.title,
        artist: resolved.track.artist,
        soundcloudUrl: resolved.track.soundcloudUrl,
        embedTargetUrl: resolved.track.embedTargetUrl || resolved.track.soundcloudUrl,
        ...(resolved.track.artworkUrl ? { artworkUrl: resolved.track.artworkUrl } : {}),
      });
    }

    res.json({ tracks });
  });

  // Resolve YouTube video metadata for embedding inside blog (БДК) posts (Admin-only)
  app.post('/api/author/blog/resolve-youtube', async (req: Request, res: Response) => {
    const body = req.body as { url?: unknown; urls?: unknown };
    const candidateInputs: string[] = [];

    if (typeof body.url === 'string' && body.url.trim()) {
      for (const part of body.url.split(/[\r\n]+/)) {
        const clean = part.trim();
        if (clean) candidateInputs.push(clean);
      }
    }
    if (Array.isArray(body.urls)) {
      for (const item of body.urls) {
        if (typeof item === 'string' && item.trim()) {
          candidateInputs.push(item.trim());
        }
      }
    }

    const uniqueInputs = Array.from(new Set(candidateInputs)).slice(0, 15);
    if (uniqueInputs.length === 0) {
      res.status(400).json({ error: 'Вставте посилання на відео з YouTube.' });
      return;
    }

    const videos: Array<{
      id: string;
      kind: 'youtube';
      videoId: string;
      youtubeUrl: string;
      title: string;
      authorName?: string;
      thumbnailUrl: string;
    }> = [];

    for (const rawUrl of uniqueInputs) {
      const videoId = extractYouTubeVideoId(rawUrl);
      if (!videoId) {
        res.status(400).json({
          error:
            'Не вдалося розпізнати посилання на YouTube. Використовуйте формат youtube.com/watch?v=..., youtu.be/... або youtube.com/shorts/...',
        });
        return;
      }

      const watchUrl = getYouTubeWatchUrl(videoId);
      const fallbackThumb = getYouTubeThumbnailUrl(videoId);
      let title = 'Відео з YouTube';
      let authorName: string | undefined;
      let thumbnailUrl = fallbackThumb;

      try {
        const oembedRes = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'User-Agent': 'andrii-dankiv-writer-app/1.0',
            },
            signal: AbortSignal.timeout(7000),
          }
        );
        if (oembedRes.ok) {
          const data = (await oembedRes.json()) as {
            title?: unknown;
            author_name?: unknown;
            thumbnail_url?: unknown;
          };
          if (typeof data.title === 'string' && data.title.trim()) {
            title = data.title.trim().slice(0, 200);
          }
          if (typeof data.author_name === 'string' && data.author_name.trim()) {
            authorName = data.author_name.trim().slice(0, 140);
          }
          if (
            typeof data.thumbnail_url === 'string' &&
            /^https?:\/\//i.test(data.thumbnail_url.trim())
          ) {
            thumbnailUrl = data.thumbnail_url
              .trim()
              .replace(/^http:\/\//i, 'https://')
              .slice(0, 500);
          }
        }
      } catch {
        // Fallback metadata already prepared above
      }

      videos.push({
        id: `blog_yt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        kind: 'youtube',
        videoId,
        youtubeUrl: watchUrl,
        title,
        ...(authorName ? { authorName } : {}),
        thumbnailUrl,
      });
    }

    res.json({ videos });
  });

  // Resolve one or multiple SoundCloud tracks for attaching to a poem (Admin-only)
  app.post('/api/author/poem/resolve-soundcloud', async (req: Request, res: Response) => {
    const body = req.body as { url?: unknown; urls?: unknown };
    const resolved = await resolvePoemSoundCloudTracksInput(body);
    if (!resolved.ok) {
      res.status(400).json({ error: resolved.error });
      return;
    }
    res.json({ track: resolved.tracks[0], tracks: resolved.tracks });
  });

  // SSRF-protected pinned-IP image proxy for extracting color palette from external poem image URLs (Admin-only)
  app.get('/api/author/image-proxy', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Потрібен параметр url.' });
      return;
    }

    let currentValid = await validateExternalImageUrlForProxy(rawUrl);
    if (!currentValid) {
      res.status(400).json({ error: 'Недозволений або небезпечний URL зображення.' });
      return;
    }

    try {
      let response: { status: number; headers: Map<string, string>; buffer: Buffer } | null = null;
      for (let hop = 0; hop < 4; hop += 1) {
        const resHop = await fetchPinnedImageUrl(currentValid.url, currentValid.pinIp, 5 * 1024 * 1024);
        if (!resHop) {
          res.status(502).json({ error: 'Не вдалося завантажити зовнішнє зображення.' });
          return;
        }
        if (resHop.status >= 300 && resHop.status < 400) {
          const location = resHop.headers.get('location');
          if (!location) {
            res.status(400).json({ error: 'Не вдалося обробити перенаправлення зображення.' });
            return;
          }
          const nextTarget = new URL(location, currentValid.url).toString();
          const validatedNext = await validateExternalImageUrlForProxy(nextTarget);
          if (!validatedNext) {
            res.status(400).json({ error: 'Перенаправлення веде на недозволену адресу.' });
            return;
          }
          currentValid = validatedNext;
          continue;
        }

        response = resHop;
        break;
      }

      if (!response || response.status < 200 || response.status >= 300) {
        res.status(502).json({ error: 'Не вдалося завантажити зовнішнє зображення.' });
        return;
      }

      const contentType = (response.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const allowedImageTypes = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
      if (!allowedImageTypes.has(contentType)) {
        res.status(400).json({ error: 'Дозволені лише зображення форматів PNG, JPEG, WEBP або GIF.' });
        return;
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self' data:;");
      res.send(response.buffer);
    } catch {
      res.status(502).json({ error: 'Не вдалося завантажити зображення для аналізу палітри.' });
    }
  });

  // Remove attached PDF from a prose work (Admin-only)
  app.delete('/api/author/works/prose/:id/pdf', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const index = db.prose.findIndex((p) => p.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }
    const existing = db.prose[index];
    if (existing.pdfStorageKey) {
      const pdfPath = resolveConfinedFilePath(PROSE_PDF_DIR, existing.pdfStorageKey);
      if (pdfPath) {
        await fs.promises.unlink(pdfPath).catch(() => {});
      }
      if (isPostgresActiveRuntime()) {
        await deleteMediaAssetPostgres('prose-pdfs', existing.pdfStorageKey);
      } else {
        await deletePrivateMediaAssetFromFirestore(
          'prose_pdf',
          existing.pdfStorageKey,
          extractBearerToken(req) || getCachedAdminToken()?.token || undefined
        ).catch(() => false);
      }
    }
    const { pdfFileName: _n, pdfFileSize: _s, pdfStorageKey: _k, ...rest } = existing;
    db.prose[index] = { ...rest };
    saveDatabase(db, { slices: ['prose'] });
    res.json({ item: enrichProseForAuthor(db.prose[index], db) });
  });

  // Update paid access pricing and/or collection/book tags on an existing prose work (Admin-only)
  app.put('/api/author/works/prose/:id', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const index = db.prose.findIndex((p) => p.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }
    const body = req.body as {
      accessMode?: ProseAccessMode;
      requiresAuth?: boolean;
      isPaid?: boolean;
      priceUah?: number;
      tagIds?: string[];
      status?: ProseStatus | null | 'none';
      moodboardUrls?: string[];
    };
    const current = db.prose[index];
    const currentMode = resolveProseAccessMode(current);
    let nextAccessMode: ProseAccessMode = currentMode;
    if (body.accessMode === 'public' || body.accessMode === 'authorized' || body.accessMode === 'paid') {
      nextAccessMode = body.accessMode;
    } else if (body.requiresAuth === true) {
      nextAccessMode = 'authorized';
    } else if (body.isPaid !== undefined) {
      nextAccessMode = body.isPaid ? 'paid' : 'public';
    }

    const nextIsPaid = nextAccessMode === 'paid';
    const nextRequiresAuth = nextAccessMode === 'authorized';
    const nextPrice = nextIsPaid
      ? Math.max(10, Math.round(Number(body.priceUah) || current.priceUah || 75))
      : 0;
    const nextTagIds =
      body.tagIds !== undefined
        ? getValidProseTagIds(body.tagIds, db)
        : getValidProseTagIds(current.tagIds, db);
    const nextStatus =
      body.status === undefined
        ? current.status
        : body.status === null || body.status === 'none'
          ? ('none' as unknown as ProseStatus)
          : normalizeProseStatus(body.status);
    const validPhotoUrlPattern = /^(\/src\/assets\/|\/uploads\/|\/assets\/|https?:\/\/)/i;
    const nextMoodboardUrls =
      body.moodboardUrls !== undefined && Array.isArray(body.moodboardUrls)
        ? Array.from(
            new Set(
              body.moodboardUrls
                .filter((item): item is string => typeof item === 'string' && validPhotoUrlPattern.test(item.trim()))
                .map((item) => item.trim())
            )
          ).slice(0, 20)
        : current.moodboardUrls;

    db.prose[index] = {
      ...current,
      accessMode: nextAccessMode,
      requiresAuth: nextRequiresAuth,
      isPaid: nextIsPaid,
      priceUah: nextPrice,
      tagIds: nextTagIds,
      status: nextStatus,
      moodboardUrls: nextMoodboardUrls,
    };
    saveDatabase(db, { slices: ['prose'] });
    res.json({ item: enrichProseForAuthor(db.prose[index], db) });
  });

  // Add a new chapter into a prose card folder (Admin-only)
  app.post('/api/author/works/prose/:id/chapters', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const index = db.prose.findIndex((p) => p.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const { title, content, publishedAt } = req.body as {
      title?: string;
      content?: string;
      publishedAt?: string;
    };
    const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 140) : '';
    const cleanContent = typeof content === 'string' ? preserveFormattedText(content) : '';
    if (cleanTitle.length < 2) {
      res.status(400).json({ error: 'Назва розділу має містити щонайменше 2 символи.' });
      return;
    }
    if (cleanContent.length < 2) {
      res.status(400).json({ error: 'Додайте текст нового розділу.' });
      return;
    }

    const rawDateStr = typeof publishedAt === 'string' ? publishedAt.trim() : '';
    let formattedPublishedAt = new Date().toLocaleDateString('uk-UA', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    if (rawDateStr) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawDateStr)) {
        const [y, m, d] = rawDateStr.split('-').map(Number);
        const parsedDate = new Date(y, m - 1, d);
        if (!Number.isNaN(parsedDate.getTime())) {
          formattedPublishedAt = parsedDate.toLocaleDateString('uk-UA', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          });
        }
      } else {
        formattedPublishedAt = rawDateStr;
      }
    }

    const newChapter: ProseChapter = {
      id: `chap-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      title: cleanTitle,
      content: cleanContent,
      publishedAt: formattedPublishedAt,
    };

    const existingChapters = Array.isArray(db.prose[index].chapters) ? db.prose[index].chapters! : [];
    const nextChapters = [...existingChapters, newChapter];
    db.prose[index] = {
      ...db.prose[index],
      chapters: nextChapters,
      pages: computeProseWorkPages({
        content: db.prose[index].content,
        chapters: nextChapters,
        hasPdf: Boolean(db.prose[index].pdfStorageKey),
        fallbackPages: db.prose[index].pages,
      }),
    };
    saveDatabase(db, { slices: ['prose'] });
    appendSystemNewsMessage(db, {
      systemKind: 'new_prose',
      dedupeKey: `new_prose_chapter:${newChapter.id}`,
      text: `Новий розділ прози «${db.prose[index].title}»: «${newChapter.title}»`,
      attachment: {
        type: 'prose',
        id: db.prose[index].id,
        title: db.prose[index].title.slice(0, 160),
        subtitle: (db.prose[index].genre || 'Проза').slice(0, 100),
      },
    });
    res.status(201).json({ chapter: newChapter, item: enrichProseForAuthor(db.prose[index], db) });
  });

  // Delete a chapter from a prose card folder (Admin-only)
  app.delete('/api/author/works/prose/:id/chapters/:chapterId', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id, chapterId } = req.params;
    const index = db.prose.findIndex((p) => p.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Твір не знайдено.' });
      return;
    }

    const existingChapters = Array.isArray(db.prose[index].chapters) ? db.prose[index].chapters! : [];
    const nextChapters = existingChapters.filter((ch) => ch.id !== chapterId);
    if (nextChapters.length === existingChapters.length) {
      res.status(404).json({ error: 'Розділ не знайдено.' });
      return;
    }

    db.prose[index] = {
      ...db.prose[index],
      chapters: nextChapters,
      pages: computeProseWorkPages({
        content: db.prose[index].content,
        chapters: nextChapters,
        hasPdf: Boolean(db.prose[index].pdfStorageKey),
        fallbackPages: db.prose[index].pages,
      }),
    };
    saveDatabase(db, { slices: ['prose'] });
    res.json({ item: enrichProseForAuthor(db.prose[index], db) });
  });

  // Create a manual bright collection/book tag for prose (Admin-only)
  app.post('/api/author/prose-tags', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { label, color } = req.body as { label?: string; color?: ProseTagColor };
    const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 60) : '';
    if (cleanLabel.length < 2) {
      res.status(400).json({ error: 'Назва тегу має містити щонайменше 2 символи.' });
      return;
    }
    if (db.proseTags.some((t) => t.label.toLowerCase() === cleanLabel.toLowerCase())) {
      res.status(409).json({ error: 'Такий тег збірки чи книги вже існує.' });
      return;
    }
    const safeColor: ProseTagColor = normalizeProseTagColor(color);
    const newTag: ProseTag = {
      id: `tag-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      label: cleanLabel,
      color: safeColor,
    };
    db.proseTags.push(newTag);
    saveDatabase(db, { slices: ['prose'] });
    res.status(201).json({ tag: newTag, proseTags: db.proseTags });
  });

  // Update color or label of an existing prose tag (Admin-only)
  app.put('/api/author/prose-tags/:id', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const index = db.proseTags.findIndex((t) => t.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Тег не знайдено.' });
      return;
    }
    const { label, color } = req.body as { label?: string; color?: ProseTagColor };
    const current = db.proseTags[index];
    const nextLabel =
      typeof label === 'string' && label.trim().length >= 2
        ? label.trim().slice(0, 60)
        : current.label;
    const nextColor = color !== undefined ? normalizeProseTagColor(color) : current.color;

    db.proseTags[index] = {
      ...current,
      label: nextLabel,
      color: nextColor,
    };
    saveDatabase(db, { slices: ['prose'] });
    res.json({ tag: db.proseTags[index], proseTags: db.proseTags });
  });

  // Delete a prose collection/book tag and unlink from all works (Admin-only)
  app.delete('/api/author/prose-tags/:id', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const before = db.proseTags.length;
    db.proseTags = db.proseTags.filter((t) => t.id !== id);
    if (db.proseTags.length === before) {
      res.status(404).json({ error: 'Тег не знайдено.' });
      return;
    }
    db.prose = db.prose.map((work) => ({
      ...work,
      tagIds: (work.tagIds || []).filter((tid) => tid !== id),
    }));
    saveDatabase(db, { slices: ['prose'] });
    res.json({ deletedId: id, proseTags: db.proseTags });
  });

  // Update homepage hero lead block text, author profile, Monobank, interviews & social links
  app.put('/api/author/settings', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const {
      heroLeadText,
      authorAboutText,
      authorPhotoUrl,
      authorPhotos,
      socialLinks,
      monobankJarUrl,
      monobankModalTitle,
      monobankModalSubtitle,
      monobankCardLabel,
      monobankModalText,
      monobankEmptyText,
      contactEmail,
      interviews,
      homeActionAboutTitle,
      homeActionContactTitle,
      homeActionMonobankTitle,
      homeActionInterviewsTitle,
      homeRepeaters,
      homeMarquee,
      proseAuthDiscountPercent,
      proseTelegramDiscountPercent,
      showVisitorCounter,
    } = req.body as {
      heroLeadText?: string;
      authorAboutText?: string;
      authorPhotoUrl?: string;
      authorPhotos?: string[];
      socialLinks?: SocialLinkItem[];
      monobankJarUrl?: string;
      monobankModalTitle?: string;
      monobankModalSubtitle?: string;
      monobankCardLabel?: string;
      monobankModalText?: string;
      monobankEmptyText?: string;
      contactEmail?: string;
      interviews?: InterviewLinkItem[];
      homeActionAboutTitle?: string;
      homeActionContactTitle?: string;
      homeActionMonobankTitle?: string;
      homeActionInterviewsTitle?: string;
      homeRepeaters?: unknown;
      homeMarquee?: unknown;
      proseAuthDiscountPercent?: number;
      proseTelegramDiscountPercent?: number;
      showVisitorCounter?: boolean;
    };

    if (proseAuthDiscountPercent !== undefined) {
      const parsedDiscount = Number(proseAuthDiscountPercent);
      if (!Number.isFinite(parsedDiscount)) {
        res.status(400).json({ error: 'Вкажіть коректний відсоток знижки (від 0 до 90%).' });
        return;
      }
      db.proseAuthDiscountPercent = Math.max(0, Math.min(90, Math.round(parsedDiscount)));
    }

    if (proseTelegramDiscountPercent !== undefined) {
      const parsedTgDiscount = Number(proseTelegramDiscountPercent);
      if (!Number.isFinite(parsedTgDiscount)) {
        res.status(400).json({
          error: 'Вкажіть коректний відсоток знижки в Прозі для Telegram (від 0 до 90%).',
        });
        return;
      }
      db.proseTelegramDiscountPercent = Math.max(0, Math.min(90, Math.round(parsedTgDiscount)));
    }

    if (showVisitorCounter !== undefined) {
      db.showVisitorCounter = Boolean(showVisitorCounter);
    }

    if (homeActionAboutTitle !== undefined) {
      if (
        typeof homeActionAboutTitle !== 'string' ||
        homeActionAboutTitle.trim().length === 0 ||
        homeActionAboutTitle.trim().length > 60
      ) {
        res.status(400).json({ error: 'Некоректна назва кнопки (до 60 символів).' });
        return;
      }
      db.homeActionAboutTitle = homeActionAboutTitle.trim();
    }

    if (homeActionContactTitle !== undefined) {
      if (
        typeof homeActionContactTitle !== 'string' ||
        homeActionContactTitle.trim().length === 0 ||
        homeActionContactTitle.trim().length > 60
      ) {
        res.status(400).json({ error: 'Некоректна назва кнопки (до 60 символів).' });
        return;
      }
      db.homeActionContactTitle = homeActionContactTitle.trim();
    }

    if (homeActionMonobankTitle !== undefined) {
      if (
        typeof homeActionMonobankTitle !== 'string' ||
        homeActionMonobankTitle.trim().length === 0 ||
        homeActionMonobankTitle.trim().length > 60
      ) {
        res.status(400).json({ error: 'Некоректна назва кнопки (до 60 символів).' });
        return;
      }
      db.homeActionMonobankTitle = homeActionMonobankTitle.trim();
    }

    if (homeActionInterviewsTitle !== undefined) {
      if (
        typeof homeActionInterviewsTitle !== 'string' ||
        homeActionInterviewsTitle.trim().length === 0 ||
        homeActionInterviewsTitle.trim().length > 60
      ) {
        res.status(400).json({ error: 'Некоректна назва кнопки (до 60 символів).' });
        return;
      }
      db.homeActionInterviewsTitle = homeActionInterviewsTitle.trim();
    }

    if (homeRepeaters !== undefined) {
      db.homeRepeaters = normalizeHomeRepeatersConfig(homeRepeaters);
    }

    let marqueeUpdated = false;
    if (homeMarquee !== undefined) {
      db.homeMarquee = normalizeHomeMarqueeConfig(homeMarquee);
      marqueeUpdated = true;
    }

    if (heroLeadText !== undefined) {
      if (typeof heroLeadText !== 'string' || heroLeadText.trim().length > 500) {
        res.status(400).json({ error: 'Текст опису не може перевищувати 500 символів.' });
        return;
      }
      db.heroLeadText = heroLeadText.trim();
    }

    if (authorAboutText !== undefined) {
      if (typeof authorAboutText !== 'string' || authorAboutText.trim().length > 2500) {
        res.status(400).json({ error: 'Текст блоку «Про мене» не може перевищувати 2500 символів.' });
        return;
      }
      db.authorAboutText = authorAboutText.trim();
    }

    const validPhotoUrlPattern = /^(\/src\/assets\/|\/uploads\/|\/assets\/|https?:\/\/)/i;

    if (authorPhotos !== undefined) {
      if (!Array.isArray(authorPhotos)) {
        res.status(400).json({ error: 'Некоректний формат галереї фото автора.' });
        return;
      }
      const nextPhotos = Array.from(
        new Set(
          authorPhotos
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean)
        )
      ).slice(0, 20);

      for (const photo of nextPhotos) {
        if (!validPhotoUrlPattern.test(photo)) {
          res.status(400).json({
            error: 'Кожне фото автора повинно бути завантажене або мати валідну URL-адресу.',
          });
          return;
        }
      }

      db.authorPhotos = nextPhotos.length > 0 ? nextPhotos : [DEFAULT_AUTHOR_PHOTO_URL];
      db.authorPhotoUrl = db.authorPhotos[0];
    } else if (authorPhotoUrl !== undefined) {
      if (typeof authorPhotoUrl !== 'string') {
        res.status(400).json({ error: 'Некоректне посилання на фото автора.' });
        return;
      }
      const trimmedPhoto = authorPhotoUrl.trim();
      if (!trimmedPhoto) {
        db.authorPhotoUrl = DEFAULT_AUTHOR_PHOTO_URL;
      } else if (!validPhotoUrlPattern.test(trimmedPhoto)) {
        res.status(400).json({
          error: 'Фото автора повинно бути завантажене або мати валідну URL-адресу.',
        });
        return;
      } else {
        db.authorPhotoUrl = trimmedPhoto;
      }
      const rest = (db.authorPhotos || []).filter((url) => url !== db.authorPhotoUrl);
      db.authorPhotos = [db.authorPhotoUrl, ...rest].slice(0, 20);
    }

    if (socialLinks !== undefined) {
      if (!Array.isArray(socialLinks)) {
        res.status(400).json({ error: 'Некоректний формат списку соціальних мереж.' });
        return;
      }
      const incomingMap = new Map(
        socialLinks
          .filter((item): item is SocialLinkItem => Boolean(item && typeof item.platform === 'string'))
          .map((item) => [item.platform, item])
      );

      const nextSocialLinks: SocialLinkItem[] = [];
      for (const seed of DEFAULT_SOCIAL_LINKS) {
        const incoming = incomingMap.get(seed.platform);
        if (!incoming) {
          const current = db.socialLinks.find((s) => s.platform === seed.platform);
          nextSocialLinks.push(current ? { ...current } : { ...seed });
          continue;
        }
        const rawUrl = typeof incoming.url === 'string' ? incoming.url.trim() : '';
        const normalizedUrl =
          rawUrl && !/^https?:\/\//i.test(rawUrl) && !/^[a-z]+:/i.test(rawUrl)
            ? `https://${rawUrl}`
            : rawUrl;
        if (normalizedUrl && !/^https?:\/\/\S+$/i.test(normalizedUrl)) {
          res.status(400).json({
            error: `Некоректне посилання для ${seed.label}. Використовуйте адресу http:// або https://.`,
          });
          return;
        }
        const enabled = Boolean(incoming.enabled) && Boolean(normalizedUrl);
        nextSocialLinks.push({
          platform: seed.platform,
          label: seed.label,
          url: normalizedUrl,
          enabled,
        });
      }
      db.socialLinks = nextSocialLinks;
    }

    if (monobankJarUrl !== undefined) {
      if (typeof monobankJarUrl !== 'string') {
        res.status(400).json({ error: 'Некоректне посилання на банку Монобанку.' });
        return;
      }
      const rawJar = monobankJarUrl.trim();
      const normalizedJar =
        rawJar && !/^https?:\/\//i.test(rawJar) && !/^[a-z]+:/i.test(rawJar)
          ? `https://${rawJar}`
          : rawJar;
      if (normalizedJar && !/^https?:\/\/\S+$/i.test(normalizedJar)) {
        res.status(400).json({
          error: 'Посилання на Монобанку повинно починатися з https:// або http://.',
        });
        return;
      }
      db.monobankJarUrl = normalizedJar;
    }

    if (monobankModalTitle !== undefined) {
      if (
        typeof monobankModalTitle !== 'string' ||
        monobankModalTitle.trim().length === 0 ||
        monobankModalTitle.trim().length > 120
      ) {
        res.status(400).json({ error: 'Заголовок вікна Монобанки має містити від 1 до 120 символів.' });
        return;
      }
      db.monobankModalTitle = monobankModalTitle.trim();
    }

    if (monobankModalSubtitle !== undefined) {
      if (typeof monobankModalSubtitle !== 'string' || monobankModalSubtitle.trim().length > 300) {
        res.status(400).json({
          error: 'Підзаголовок вікна Монобанки не може перевищувати 300 символів.',
        });
        return;
      }
      db.monobankModalSubtitle = monobankModalSubtitle.trim();
    }

    if (monobankCardLabel !== undefined) {
      if (typeof monobankCardLabel !== 'string' || monobankCardLabel.trim().length > 80) {
        res.status(400).json({ error: 'Підпис картки Монобанки не може перевищувати 80 символів.' });
        return;
      }
      db.monobankCardLabel = monobankCardLabel.trim();
    }

    if (monobankModalText !== undefined) {
      if (typeof monobankModalText !== 'string' || monobankModalText.trim().length > 1500) {
        res.status(400).json({
          error: 'Основний текст вікна Монобанки не може перевищувати 1500 символів.',
        });
        return;
      }
      db.monobankModalText = monobankModalText.trim();
    }

    if (monobankEmptyText !== undefined) {
      if (typeof monobankEmptyText !== 'string' || monobankEmptyText.trim().length > 1000) {
        res.status(400).json({
          error: 'Текст про відсутність посилання на банку не може перевищувати 1000 символів.',
        });
        return;
      }
      db.monobankEmptyText = monobankEmptyText.trim();
    }

    if (contactEmail !== undefined) {
      if (typeof contactEmail !== 'string') {
        res.status(400).json({ error: 'Некоректна адреса електронної пошти.' });
        return;
      }
      const trimmedEmail = contactEmail.trim();
      if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        res.status(400).json({
          error: 'Вкажіть коректний контактний email або залиште поле порожнім.',
        });
        return;
      }
      db.contactEmail = trimmedEmail;
    }

    if (interviews !== undefined) {
      if (!Array.isArray(interviews)) {
        res.status(400).json({ error: 'Некоректний формат списку розмов.' });
        return;
      }
      const nextInterviews: InterviewLinkItem[] = [];
      for (const item of interviews) {
        if (!item || typeof item !== 'object') continue;
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        const outlet = typeof item.outlet === 'string' ? item.outlet.trim() : '';
        const dateLabel = typeof item.dateLabel === 'string' ? item.dateLabel.trim() : '';
        const content = typeof item.content === 'string' ? item.content.trim() : '';
        const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
        const normalizedUrl =
          rawUrl && !/^https?:\/\//i.test(rawUrl) && !/^[a-z]+:/i.test(rawUrl)
            ? `https://${rawUrl}`
            : rawUrl;
        if (!title || (!content && !normalizedUrl)) {
          res.status(400).json({ error: 'Кожна розмова повинна містити назву та текст або посилання.' });
          return;
        }
        if (normalizedUrl && !/^https?:\/\/\S+$/i.test(normalizedUrl)) {
          res.status(400).json({
            error: `Некоректне посилання для розмови «${title}». Використовуйте https:// або http://.`,
          });
          return;
        }
        nextInterviews.push({
          id:
            typeof item.id === 'string' && item.id.trim()
              ? item.id.trim()
              : `interview-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
          title,
          outlet,
          dateLabel,
          ...(content ? { content: content.slice(0, 100000) } : {}),
          ...(normalizedUrl ? { url: normalizedUrl } : {}),
        });
      }
      db.interviews = nextInterviews;
    }

    saveDatabase(db, { slices: ['meta'] });
    const normalizedMarquee = normalizeHomeMarqueeConfig(db.homeMarquee);
    if (marqueeUpdated) {
      broadcastChatEvent({ type: 'site:marquee', homeMarquee: normalizedMarquee });
    }
    res.json({
      heroLeadText: db.heroLeadText,
      authorAboutText: db.authorAboutText,
      authorPhotoUrl: db.authorPhotoUrl,
      authorPhotos: db.authorPhotos,
      socialLinks: db.socialLinks,
      monobankJarUrl: db.monobankJarUrl,
      monobankModalTitle: db.monobankModalTitle || DEFAULT_MONOBANK_MODAL_TITLE,
      monobankModalSubtitle: db.monobankModalSubtitle ?? DEFAULT_MONOBANK_MODAL_SUBTITLE,
      monobankCardLabel: db.monobankCardLabel ?? DEFAULT_MONOBANK_CARD_LABEL,
      monobankModalText: db.monobankModalText || DEFAULT_MONOBANK_MODAL_TEXT,
      monobankEmptyText: db.monobankEmptyText ?? DEFAULT_MONOBANK_EMPTY_TEXT,
      contactEmail: db.contactEmail,
      interviews: db.interviews,
      homeActionAboutTitle: db.homeActionAboutTitle || 'Про мене',
      homeActionContactTitle:
        db.homeActionContactTitle &&
        db.homeActionContactTitle !== 'Зв’язатися з автором' &&
        db.homeActionContactTitle !== "Зв'язатися з автором"
          ? db.homeActionContactTitle
          : 'Зв’язок',
      homeActionMonobankTitle:
        db.homeActionMonobankTitle &&
        db.homeActionMonobankTitle !== 'Підтримати через Монобанк' &&
        db.homeActionMonobankTitle !== 'Підтримати через монобанк'
          ? db.homeActionMonobankTitle
          : 'Підтримати',
      homeActionInterviewsTitle: db.homeActionInterviewsTitle || 'Розмови',
      homeRepeaters: normalizeHomeRepeatersConfig(db.homeRepeaters),
      homeMarquee: normalizedMarquee,
      proseAuthDiscountPercent: db.proseAuthDiscountPercent,
      proseTelegramDiscountPercent: db.proseTelegramDiscountPercent ?? 50,
      storeAuthDiscountPercent: 0,
      showVisitorCounter: db.showVisitorCounter ?? false,
    });
  });

  // Dedicated Admin endpoint to update discounts for paid prose (authorized & Telegram subscribers)
  app.put('/api/author/prose-discount', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { discountPercent, proseAuthDiscountPercent, proseTelegramDiscountPercent } = req.body as {
      discountPercent?: number;
      proseAuthDiscountPercent?: number;
      proseTelegramDiscountPercent?: number;
    };

    if (
      proseTelegramDiscountPercent !== undefined &&
      proseAuthDiscountPercent === undefined &&
      discountPercent === undefined
    ) {
      const numeric = Number(proseTelegramDiscountPercent);
      if (!Number.isFinite(numeric)) {
        res.status(400).json({ error: 'Вкажіть коректне значення знижки від 0 до 90%.' });
        return;
      }
      const clamped = Math.max(0, Math.min(90, Math.round(numeric)));
      db.proseTelegramDiscountPercent = clamped;
      saveDatabase(db, { slices: ['meta'] });
      res.json({ proseTelegramDiscountPercent: clamped });
      return;
    }

    const raw = proseAuthDiscountPercent ?? discountPercent;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric)) {
      res.status(400).json({ error: 'Вкажіть коректне значення знижки від 0 до 90%.' });
      return;
    }
    const clamped = Math.max(0, Math.min(90, Math.round(numeric)));
    db.proseAuthDiscountPercent = clamped;
    if (
      proseTelegramDiscountPercent !== undefined &&
      Number.isFinite(Number(proseTelegramDiscountPercent))
    ) {
      db.proseTelegramDiscountPercent = Math.max(
        0,
        Math.min(90, Math.round(Number(proseTelegramDiscountPercent)))
      );
    }
    saveDatabase(db, { slices: ['meta'] });
    res.json({
      proseAuthDiscountPercent: db.proseAuthDiscountPercent,
      proseTelegramDiscountPercent: db.proseTelegramDiscountPercent ?? 50,
    });
  });

  // Dedicated Admin endpoint to update Telegram discount for Prose
  app.put('/api/author/prose-telegram-discount', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { discountPercent, proseTelegramDiscountPercent } = req.body as {
      discountPercent?: number;
      proseTelegramDiscountPercent?: number;
    };
    const raw = proseTelegramDiscountPercent ?? discountPercent;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric)) {
      res.status(400).json({ error: 'Вкажіть коректне значення знижки від 0 до 90%.' });
      return;
    }
    const clamped = Math.max(0, Math.min(90, Math.round(numeric)));
    db.proseTelegramDiscountPercent = clamped;
    saveDatabase(db, { slices: ['meta'] });
    res.json({ proseTelegramDiscountPercent: clamped });
  });

  app.patch('/api/author/messages/:id/read', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const msg = db.contactMessages.find((m) => m.id === id);
    if (!msg) {
      res.status(404).json({ error: 'Повідомлення не знайдено.' });
      return;
    }
    msg.read = true;
    saveDatabase(db, { slices: ['community'] });
    res.json({ contactMessages: db.contactMessages });
  });

  app.delete('/api/author/messages/:id', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const before = db.contactMessages.length;
    db.contactMessages = db.contactMessages.filter((m) => m.id !== id);
    if (db.contactMessages.length === before) {
      res.status(404).json({ error: 'Повідомлення не знайдено.' });
      return;
    }
    saveDatabase(db, { slices: ['community'] });
    res.json({ contactMessages: db.contactMessages });
  });

  // Upload a custom cover image from admin computer
  app.post('/api/author/upload-cover', async (req: Request, res: Response) => {
    ensureDatabase();
    const { dataUrl } = req.body as { dataUrl?: string };
    if (!dataUrl || typeof dataUrl !== 'string') {
      res.status(400).json({ error: 'Файл зображення не передано.' });
      return;
    }

    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
    if (!match) {
      res.status(400).json({ error: 'Підтримуються лише зображення PNG, JPG, WEBP або GIF.' });
      return;
    }

    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.byteLength > 6 * 1024 * 1024) {
      res.status(400).json({ error: 'Розмір зображення не повинен перевищувати 6 МБ.' });
      return;
    }

    const isAnimatedGif = match[1].toLowerCase() === 'gif' && isGifMagicBytes(buffer);
    let processedBuffer = buffer;
    let convertedToWebp = false;
    if (!isAnimatedGif) {
      try {
        processedBuffer = await sharp(buffer)
          .resize({ width: 1600, withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer();
        convertedToWebp = true;
      } catch {
        processedBuffer = buffer;
      }
    }

    const sourceFormat = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const outputFormat = isAnimatedGif ? 'gif' : convertedToWebp ? 'webp' : sourceFormat;
    const filename = `cover-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${outputFormat}`;
    const destPath = resolveConfinedFilePath(UPLOADS_DIR, filename);
    if (!destPath) {
      res.status(500).json({ error: 'Не вдалося зберегти зображення.' });
      return;
    }
    await fs.promises.writeFile(destPath, processedBuffer);
    missingUploadCache.delete(filename);

    const mime = isAnimatedGif
      ? 'image/gif'
      : convertedToWebp
        ? 'image/webp'
        : `image/${sourceFormat === 'jpg' ? 'jpeg' : sourceFormat}`;
    let cloudSynced = false;
    if (isPostgresActiveRuntime()) {
      await saveMediaAssetPostgres('uploads', filename, processedBuffer, mime);
      cloudSynced = true;
    } else {
      const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || undefined;
      try {
        cloudSynced = await saveMediaAssetToFirestore(filename, mime, processedBuffer, adminToken, {
          ownerUid: getCachedAdminToken()?.uid,
        });
      } catch {
        // Non-fatal Firestore media upload failure
      }
    }

    if (!cloudSynced) {
      await fs.promises.unlink(destPath).catch(() => {});
      res.status(503).json({ error: 'Не вдалося зберегти зображення у Firebase.' });
      return;
    }

    res.status(201).json({ url: `/uploads/${filename}`, cloudSynced });
  });

  // Full store product customization for admin
  app.put('/api/author/products/:id', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const index = db.products.findIndex((p) => p.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Товар не знайдено.' });
      return;
    }

    const existing = db.products[index];
    const body = req.body as Partial<RawStoreProduct>;

    const parsedDiscount =
      typeof body.discountPercent === 'number'
        ? Math.max(0, Math.min(90, Math.round(body.discountPercent)))
        : (existing.discountPercent ?? 0);

    const validTypes = ['ebook', 'paper_book', 'wip_gdoc', 'poem_frame', 'painting'] as const;
    const nextType = validTypes.includes(body.type as (typeof validTypes)[number])
      ? (body.type as (typeof validTypes)[number])
      : existing.type;

    const updated: RawStoreProduct = {
      ...existing,
      type: nextType,
      title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : existing.title,
      subtitle:
        typeof body.subtitle === 'string' && body.subtitle.trim()
          ? body.subtitle.trim()
          : existing.subtitle,
      priceUah:
        typeof body.priceUah === 'number' && body.priceUah > 0
          ? Math.round(body.priceUah)
          : existing.priceUah,
      discountPercent: parsedDiscount,
      promoActive:
        typeof body.promoActive === 'boolean' ? body.promoActive : Boolean(existing.promoActive),
      promoLabel:
        typeof body.promoLabel === 'string' ? body.promoLabel.trim() : (existing.promoLabel ?? ''),
      coverImage:
        typeof body.coverImage === 'string' && body.coverImage.trim()
          ? body.coverImage.trim()
          : existing.coverImage,
      description:
        typeof body.description === 'string' && body.description.trim()
          ? body.description.trim()
          : existing.description,
      sampleExcerpt:
        typeof body.sampleExcerpt === 'string'
          ? body.sampleExcerpt.trim()
          : existing.sampleExcerpt,
      formats: typeof body.formats === 'string' ? body.formats.trim() : existing.formats,
      pages:
        typeof body.pages === 'number' && body.pages > 0 ? Math.round(body.pages) : existing.pages,
      year:
        typeof body.year === 'number' && body.year > 0 ? Math.round(body.year) : existing.year,
      binding: typeof body.binding === 'string' ? body.binding.trim() : existing.binding,
      dimensions:
        typeof body.dimensions === 'string' ? body.dimensions.trim() : existing.dimensions,
      material: typeof body.material === 'string' ? body.material.trim() : existing.material,
      ebookFullText:
        typeof body.ebookFullText === 'string' ? body.ebookFullText : existing.ebookFullText,
      ebookFileName:
        typeof body.ebookFileName === 'string' ? body.ebookFileName.trim() : existing.ebookFileName,
      ebookMimeType:
        typeof body.ebookMimeType === 'string' ? body.ebookMimeType.trim() : existing.ebookMimeType,
      ebookFileSize:
        typeof body.ebookFileSize === 'number' ? body.ebookFileSize : existing.ebookFileSize,
      ebookStorageKey:
        typeof body.ebookStorageKey === 'string'
          ? body.ebookStorageKey.trim()
          : existing.ebookStorageKey,
      progressLabel:
        typeof body.progressLabel === 'string' ? body.progressLabel.trim() : existing.progressLabel,
      wordCount:
        typeof body.wordCount === 'number' && body.wordCount >= 0
          ? Math.round(body.wordCount)
          : existing.wordCount,
      lastUpdated:
        typeof body.lastUpdated === 'string' && body.lastUpdated.trim()
          ? body.lastUpdated.trim()
          : existing.lastUpdated,
      gdocGuestUrl:
        typeof body.gdocGuestUrl === 'string' ? body.gdocGuestUrl.trim() : existing.gdocGuestUrl,
    };

    db.products[index] = updated;

    db.orders = db.orders.map((order) => ({
      ...order,
      items: order.items.map((item) =>
        item.productId === id
          ? {
              ...item,
              title: updated.title,
              ebookFileName: updated.type === 'ebook' ? updated.ebookFileName : item.ebookFileName,
              ebookFileSize: updated.type === 'ebook' ? updated.ebookFileSize : item.ebookFileSize,
              gdocGuestUrl: updated.type === 'wip_gdoc' ? updated.gdocGuestUrl : item.gdocGuestUrl,
              progressLabel: updated.type === 'wip_gdoc' ? updated.progressLabel : item.progressLabel,
            }
          : item
      ),
    }));

    saveDatabase(db, { slices: ['products'], ordersDirty: true });
    res.json({ product: updated });
  });

  app.delete('/api/author/products/:id/ebook', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const index = db.products.findIndex((p) => p.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Товар не знайдено.' });
      return;
    }

    const existing = db.products[index];
    if (existing.ebookStorageKey) {
      const filePath = path.join(EBOOKS_DIR, path.basename(existing.ebookStorageKey));
      await fs.promises.unlink(filePath).catch(() => {});
      if (isPostgresActiveRuntime()) {
        await deleteMediaAssetPostgres('ebooks', existing.ebookStorageKey);
      } else {
        const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || undefined;
        await deletePrivateMediaAssetFromFirestore('ebook', existing.ebookStorageKey, adminToken);
      }
    }

    const updated: RawStoreProduct = {
      ...existing,
      ebookFileName: undefined,
      ebookMimeType: undefined,
      ebookFileSize: undefined,
      ebookStorageKey: undefined,
    };
    db.products[index] = updated;
    saveDatabase(db, { slices: ['products'] });
    res.json({ product: updated });
  });

  app.delete('/api/author/products/:id', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { id } = req.params;
    const target = db.products.find((p) => p.id === id);
    const before = db.products.length;
    db.products = db.products.filter((p) => p.id !== id);
    if (db.products.length === before) {
      res.status(404).json({ error: 'Товар не знайдено.' });
      return;
    }
    if (target?.ebookStorageKey) {
      const filePath = path.join(EBOOKS_DIR, path.basename(target.ebookStorageKey));
      await fs.promises.unlink(filePath).catch(() => {});
      if (isPostgresActiveRuntime()) {
        await deleteMediaAssetPostgres('ebooks', target.ebookStorageKey);
      } else {
        const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || undefined;
        await deletePrivateMediaAssetFromFirestore('ebook', target.ebookStorageKey, adminToken);
      }
    }
    delete db.productVotes[id];
    db.reviews = db.reviews.filter((r) => !(r.targetType === 'product' && r.targetId === id));
    if (Array.isArray(db.recentRatings)) {
      db.recentRatings = db.recentRatings.filter(
        (r) => !(r.targetType === 'product' && r.targetId === id)
      );
    }
    saveDatabase(db, { slices: ['products'] });
    res.json({ deletedId: id });
  });

  app.post('/api/author/products', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const body = req.body as Partial<RawStoreProduct>;
    const validTypes = ['ebook', 'paper_book', 'wip_gdoc', 'poem_frame', 'painting'] as const;
    if (!body.title?.trim() || !body.type || !validTypes.includes(body.type) || !body.priceUah) {
      res.status(400).json({ error: 'Вкажіть назву, коректний тип і ціну.' });
      return;
    }

    const id = `${body.type}-${Date.now()}`;
    const discountPercent = Math.max(0, Math.min(90, Math.round(Number(body.discountPercent) || 0)));

    const defaultSubtitle =
      body.type === 'wip_gdoc'
        ? 'Роман у роботі · Гостьовий доступ до Google Документа'
        : body.type === 'paper_book'
          ? 'Паперова книга · Друковане видання'
          : body.type === 'poem_frame'
            ? 'Скляна антирамка · Тіло вірша'
            : 'Електронна книга · Авторське видання';

    const newProduct: RawStoreProduct = {
      id,
      type: body.type,
      title: body.title.trim(),
      subtitle: body.subtitle?.trim() || defaultSubtitle,
      priceUah: Math.max(1, Math.round(Number(body.priceUah))),
      discountPercent,
      promoActive: Boolean(body.promoActive),
      promoLabel: body.promoLabel?.trim() || '',
      coverImage:
        body.coverImage?.trim() ||
        (body.type === 'wip_gdoc'
          ? '/src/assets/images/wip_manuscript_novel_1795025674997.webp'
          : '/src/assets/images/ebook_cover_silence_1795025673857.webp'),
      description: body.description?.trim() || 'Нове видання Андрія Даньківа.',
      sampleExcerpt: body.sampleExcerpt?.trim() || 'Уривок буде додано автором найближчим часом.',
      ...(body.type === 'wip_gdoc'
        ? {
            progressLabel: body.progressLabel?.trim() || 'Розділи 1–2',
            wordCount: Number(body.wordCount) || 8500,
            lastUpdated: new Date().toLocaleDateString('uk-UA', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            }),
            gdocGuestUrl: body.gdocGuestUrl?.trim() || 'https://docs.google.com/document/d/example/view',
          }
        : body.type === 'paper_book'
          ? {
              binding: body.binding?.trim() || 'Тверда палітурка',
              pages: Number(body.pages) || 200,
              year: Number(body.year) || 2026,
            }
          : body.type === 'poem_frame'
            ? {
                dimensions: body.dimensions?.trim() || '21 × 30 см (А4)',
                material:
                  body.material?.trim() ||
                  'Загартоване скло, металеві кліпси, бавовняний папір',
                year: Number(body.year) || 2026,
              }
            : {
                formats: body.formats?.trim() || 'EPUB · PDF · TXT',
                pages: Number(body.pages) || 160,
                year: Number(body.year) || 2026,
                ebookFileName: body.ebookFileName?.trim() || undefined,
                ebookMimeType: body.ebookMimeType?.trim() || undefined,
                ebookFileSize: typeof body.ebookFileSize === 'number' ? body.ebookFileSize : undefined,
                ebookStorageKey: body.ebookStorageKey?.trim() || undefined,
                ebookFullText:
                  body.ebookFullText?.trim() ||
                  `${body.title.trim()}\nАвтор: Андрій Даньків\n\n${body.description?.trim() || ''}`,
              }),
    };

    db.products.unshift(newProduct);
    saveDatabase(db, { slices: ['products'] });
    appendSystemNewsMessage(db, {
      systemKind: 'new_product',
      dedupeKey: `new_product:${newProduct.id}`,
      text: `Новинка у крамниці: «${newProduct.title}» (${newProduct.priceUah.toLocaleString('uk-UA')} ₴)`,
      attachment: {
        type: 'product',
        id: newProduct.id,
        title: newProduct.title.slice(0, 160),
        subtitle: `${newProduct.priceUah} ₴ · ${newProduct.subtitle}`.slice(0, 100),
      },
    });
    res.status(201).json({ product: newProduct });
  });

  app.post('/api/author/publish', (req: Request, res: Response) => {
    const db = ensureDatabase();
    const { kind, payload } = req.body as {
      kind: 'poem' | 'prose' | 'blog';
      payload: Record<string, string | number | boolean | string[]>;
    };

    if (!payload?.title) {
      res.status(400).json({ error: 'Вкажіть заголовок твору.' });
      return;
    }

    const hasAttachedPdf =
      kind === 'prose' &&
      typeof payload.pdfStorageKey === 'string' &&
      payload.pdfStorageKey.trim().length > 0;

    if (!payload?.content && !hasAttachedPdf) {
      res.status(400).json({ error: 'Заповніть текст твору або прикріть PDF-документ.' });
      return;
    }

    const contentStr = preserveFormattedText(String(payload.content || ''));
    const plainContentForSummary = kind === 'blog' ? stripBlogMediaTokens(contentStr) : contentStr;
    const excerptStr =
      String(payload.excerpt || '').trim() ||
      (plainContentForSummary
        ? getFirstFormattedExcerptLine(plainContentForSummary, 140) + '...'
        : kind === 'blog'
          ? String(payload.title).trim()
          : `Повний текст у форматі PDF (${String(payload.title).trim()}).`);

    if (kind === 'poem') {
      const validFontSize = ['sm', 'base', 'lg', 'xl', '2xl'].includes(String(payload.fontSize))
        ? (payload.fontSize as 'sm' | 'base' | 'lg' | 'xl' | '2xl')
        : undefined;
      const validTextAlign = ['left', 'center', 'right'].includes(String(payload.textAlign))
        ? (payload.textAlign as 'left' | 'center' | 'right')
        : undefined;
      const validLineSpacing = ['tight', 'normal', 'relaxed', 'loose'].includes(
        String(payload.lineSpacing)
      )
        ? (payload.lineSpacing as 'tight' | 'normal' | 'relaxed' | 'loose')
        : undefined;

      const validTextColor =
        typeof payload.textColor === 'string' && payload.textColor.trim()
          ? payload.textColor.trim().slice(0, 32)
          : undefined;
      const validBackgroundColor =
        typeof payload.backgroundColor === 'string' && payload.backgroundColor.trim()
          ? payload.backgroundColor.trim().slice(0, 32)
          : undefined;
      const validImageUrl = sanitizePoemImageUrl(payload.imageUrl);
      const validImagePalette = validImageUrl
        ? sanitizePoemImagePalette(payload.imagePalette)
        : undefined;
      const validSoundCloudTracks = sanitizePoemSoundCloudTracks(
        payload.soundcloudTracks,
        payload.soundcloudTrack
      );

      const parsedYear = Number(payload.year);
      const validYear =
        Number.isFinite(parsedYear) && parsedYear >= 1900 && parsedYear <= 2200
          ? Math.round(parsedYear)
          : new Date().getFullYear();

      const validWorkStatus: ProseStatus | undefined =
        payload.workStatus === 'completed' || payload.workStatus === 'in_progress'
          ? payload.workStatus
          : undefined;

      const poem: RawPoem = {
        id: `poem-${Date.now()}`,
        title: String(payload.title).trim(),
        cycle: String(payload.cycle || 'Нові вірші').trim(),
        year: validYear,
        excerpt: excerptStr,
        content: contentStr,
        note: payload.note ? String(payload.note).trim() : undefined,
        ...(validWorkStatus ? { workStatus: validWorkStatus } : {}),
        fontSize: validFontSize,
        textAlign: validTextAlign,
        lineSpacing: validLineSpacing,
        textColor: validTextColor,
        backgroundColor: validBackgroundColor,
        ...(validImageUrl ? { imageUrl: validImageUrl } : {}),
        ...(validImagePalette ? { imagePalette: validImagePalette } : {}),
        ...(validSoundCloudTracks.length > 0
          ? {
              soundcloudTrack: validSoundCloudTracks[0],
              soundcloudTracks: validSoundCloudTracks,
            }
          : {}),
      };

      const requestedPos = payload.position;
      const requestedInsertIdx = Number(payload.insertIndex);
      if (requestedPos === 'end') {
        db.poems.push(poem);
      } else if (Number.isFinite(requestedInsertIdx) && requestedInsertIdx >= 0) {
        const clampedIdx = Math.max(0, Math.min(db.poems.length, Math.round(requestedInsertIdx)));
        db.poems.splice(clampedIdx, 0, poem);
      } else {
        db.poems.unshift(poem);
      }

      saveDatabase(db, { slices: ['poems'] });
      const poemAuthor =
        typeof poem.authorName === 'string' && poem.authorName.trim()
          ? poem.authorName.trim()
          : 'Андрій Даньків';
      appendSystemNewsMessage(db, {
        systemKind: 'new_poem',
        dedupeKey: `new_poem:${poem.id}`,
        text: `Опубліковано новий вірш: «${poem.title}» — ${poemAuthor}`,
        attachment: {
          type: 'poem',
          id: poem.id,
          title: poem.title.slice(0, 160),
          subtitle: (poem.cycle || String(poem.year || 'Поезія')).slice(0, 100),
        },
      });
      res.status(201).json({ item: poem });
      return;
    }

    if (kind === 'prose') {
      let requestedAccessMode: ProseAccessMode = 'public';
      if (
        payload.accessMode === 'authorized' ||
        payload.accessMode === 'paid' ||
        payload.accessMode === 'public'
      ) {
        requestedAccessMode = payload.accessMode;
      } else if (payload.requiresAuth === true || payload.requiresAuth === 'true') {
        requestedAccessMode = 'authorized';
      } else if (hasAttachedPdf || payload.isPaid === true || payload.isPaid === 'true') {
        requestedAccessMode = 'paid';
      }
      if (hasAttachedPdf && requestedAccessMode === 'public') {
        requestedAccessMode = 'paid';
      }
      const requestedPaid = requestedAccessMode === 'paid';
      const parsedPrice = requestedPaid ? Math.max(10, Math.round(Number(payload.priceUah) || 75)) : 0;
      const explicitPages = Number(payload.pages);
      const rawDateStr = typeof payload.publishedAt === 'string' ? payload.publishedAt.trim() : '';
      let formattedPublishedAt = new Date().toLocaleDateString('uk-UA', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
      if (rawDateStr) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawDateStr)) {
          const [y, m, d] = rawDateStr.split('-').map(Number);
          const parsedDate = new Date(y, m - 1, d);
          if (!Number.isNaN(parsedDate.getTime())) {
            formattedPublishedAt = parsedDate.toLocaleDateString('uk-UA', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            });
          }
        } else {
          formattedPublishedAt = rawDateStr;
        }
      }
      const requestedTagIds = Array.isArray(payload.tagIds)
        ? getValidProseTagIds(payload.tagIds as string[], db)
        : [];
      const requestedMoodboardUrls = Array.isArray(payload.moodboardUrls)
        ? Array.from(
            new Set(
              payload.moodboardUrls
                .filter(
                  (item): item is string =>
                    typeof item === 'string' &&
                    /^(\/src\/assets\/|\/uploads\/|\/assets\/|https?:\/\/)/i.test(item.trim())
                )
                .map((item) => item.trim())
            )
          ).slice(0, 20)
        : [];
      const computedPages = computeProseWorkPages({
        content: contentStr,
        chapters: [],
        hasPdf: hasAttachedPdf,
        fallbackPages: Number.isFinite(explicitPages) && explicitPages > 0 ? Math.round(explicitPages) : 1,
      });
      const prose: RawProseWork = {
        id: `prose-${Date.now()}`,
        title: String(payload.title).trim(),
        genre: String(payload.genre || 'Оповідання').trim(),
        pages: computedPages,
        publishedAt: formattedPublishedAt,
        slogan: String(payload.slogan || '').trim(),
        excerpt: excerptStr,
        content: contentStr,
        chapters: [],
        tagIds: requestedTagIds,
        status: normalizeProseStatus(payload.status),
        accessMode: requestedAccessMode,
        requiresAuth: requestedAccessMode === 'authorized',
        isPaid: requestedPaid && parsedPrice > 0,
        priceUah: parsedPrice,
        moodboardUrls: requestedMoodboardUrls,
        ...(hasAttachedPdf
          ? {
              pdfStorageKey: String(payload.pdfStorageKey).trim(),
              pdfFileName: String(payload.pdfFileName || 'story.pdf').trim(),
              pdfFileSize: Number(payload.pdfFileSize) || undefined,
            }
          : {}),
      };
      db.prose.unshift(prose);
      saveDatabase(db, { slices: ['prose'] });
      const proseAuthor =
        typeof prose.authorName === 'string' && prose.authorName.trim()
          ? prose.authorName.trim()
          : 'Андрій Даньків';
      appendSystemNewsMessage(db, {
        systemKind: 'new_prose',
        dedupeKey: `new_prose:${prose.id}`,
        text: `Опубліковано нову прозу: «${prose.title}» — ${proseAuthor}`,
        attachment: {
          type: 'prose',
          id: prose.id,
          title: prose.title.slice(0, 160),
          subtitle: (prose.genre || 'Проза').slice(0, 100),
        },
      });
      res.status(201).json({ item: enrichProseForAuthor(prose, db) });
      return;
    }

    if (kind === 'blog') {
      const plainText = stripBlogMediaTokens(contentStr);
      const words = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
      const validCoverImage = isValidBlogPhotoUrl(payload.coverImage)
        ? String(payload.coverImage).trim()
        : undefined;
      const post: RawBlogPost = {
        id: `blog-${Date.now()}`,
        title: String(payload.title).trim(),
        category: String(payload.category || 'Авторське кіно').trim(),
        publishedAt: new Date().toLocaleDateString('uk-UA', {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        }),
        readingMinutes: Math.max(1, Math.ceil(words / 180)),
        ...(validCoverImage ? { coverImage: validCoverImage } : {}),
        excerpt: excerptStr,
        content: contentStr,
      };
      db.blog.unshift(post);
      saveDatabase(db, { slices: ['blog'] });
      appendSystemNewsMessage(db, {
        systemKind: 'new_blog',
        dedupeKey: `new_blog:${post.id}`,
        text: `Опубліковано новий допис: «${post.title}»`,
        attachment: {
          type: 'blog',
          id: post.id,
          title: post.title.slice(0, 160),
          subtitle: (post.category || 'Авторське кіно').slice(0, 100),
        },
      });
      res.status(201).json({ item: enrichBlogPost(post, db) });
      return;
    }

    res.status(400).json({ error: 'Невідомий тип публікації.' });
  });

  let lastAdminNotifHydrateMs = 0;

  // Author Studio: Admin Notification Bell feed (Prose purchase = yellow, Store purchase = red, Pending submissions = white)
  app.get('/api/author/notifications', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    const forceRefresh = req.query.refresh === '1';
    const adminToken = extractBearerToken(req);
    const nowMs = Date.now();

    if (
      adminToken &&
      shouldHydrateCatalogFromFirestore(db) &&
      (forceRefresh || nowMs - lastAdminNotifHydrateMs > 45_000)
    ) {
      lastAdminNotifHydrateMs = nowMs;
      const [ordersHydrated, poemsHydrated, proseHydrated] = await Promise.all([
        hydrateAdminOrdersFromFirestore(db, adminToken).catch(() => false),
        hydrateAdminPoemSubmissionsFromFirestore(db, adminToken).catch(() => false),
        hydrateAdminProseSubmissionsFromFirestore(db, adminToken).catch(() => false),
      ]);
      const dirtySlices: Array<'poems' | 'prose'> = [];
      if (poemsHydrated) dirtySlices.push('poems');
      if (proseHydrated) dirtySlices.push('prose');
      if (ordersHydrated || dirtySlices.length > 0) {
        saveDatabase(db, {
          flushDelayMs: 3500,
          ...(dirtySlices.length > 0 ? { slices: dirtySlices } : {}),
          ...(ordersHydrated ? { dirtyOrderCodes: 'all' } : {}),
        });
      }
    }

    res.json(buildAdminNotificationsPayload(db, nowMs));
  });

  app.post('/api/author/notifications/read', (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит з іншого домену відхилено.' });
      return;
    }

    const db = ensureDatabase();
    const body = (req.body || {}) as {
      ids?: unknown;
      markAll?: unknown;
      upToIso?: unknown;
    };

    if (!db.adminNotificationState) {
      db.adminNotificationState = { readIds: [] };
    }
    const existingSet = new Set(
      Array.isArray(db.adminNotificationState.readIds) ? db.adminNotificationState.readIds : []
    );

    if (Array.isArray(body.ids)) {
      for (const rawId of body.ids.slice(0, 200)) {
        if (typeof rawId === 'string') {
          const clean = rawId.trim().slice(0, 160);
          if (clean) existingSet.add(clean);
        }
      }
    }

    if (body.markAll === true) {
      const candidateIso =
        typeof body.upToIso === 'string' && Number.isFinite(Date.parse(body.upToIso))
          ? new Date(Date.parse(body.upToIso)).toISOString()
          : new Date().toISOString();
      const prevMs = db.adminNotificationState.readAllBefore
        ? Date.parse(db.adminNotificationState.readAllBefore)
        : 0;
      if (!Number.isFinite(prevMs) || Date.parse(candidateIso) > prevMs) {
        db.adminNotificationState.readAllBefore = candidateIso;
      }
    }

    db.adminNotificationState.readIds = Array.from(existingSet).slice(-300);
    saveDatabase(db, { flushAsync: true, slices: ['meta'] });
    res.json({ ok: true, state: db.adminNotificationState });
  });

  app.post('/api/author/notifications/delete', (req: Request, res: Response) => {
    if (!verifySameOrigin(req)) {
      res.status(403).json({ error: 'Запит з іншого домену відхилено.' });
      return;
    }

    const db = ensureDatabase();
    const body = (req.body || {}) as {
      ids?: unknown;
      deleteAll?: unknown;
      upToIso?: unknown;
    };

    if (!db.adminNotificationState) {
      db.adminNotificationState = { readIds: [], deletedIds: [] };
    }
    const existingReadSet = new Set(
      Array.isArray(db.adminNotificationState.readIds) ? db.adminNotificationState.readIds : []
    );
    const existingDeletedSet = new Set(
      Array.isArray(db.adminNotificationState.deletedIds) ? db.adminNotificationState.deletedIds : []
    );

    if (Array.isArray(body.ids)) {
      for (const rawId of body.ids.slice(0, 200)) {
        if (typeof rawId === 'string') {
          const clean = rawId.trim().slice(0, 160);
          if (clean) {
            existingDeletedSet.add(clean);
            existingReadSet.add(clean);
          }
        }
      }
    }

    if (body.deleteAll === true) {
      const currentPayload = buildAdminNotificationsPayload(db);
      for (const item of currentPayload.notifications) {
        existingDeletedSet.add(item.id);
        existingReadSet.add(item.id);
      }

      const explicitIso =
        typeof body.upToIso === 'string' && Number.isFinite(Date.parse(body.upToIso))
          ? new Date(Date.parse(body.upToIso)).toISOString()
          : undefined;
      const latestItemMs = currentPayload.notifications.reduce((maxMs, item) => {
        const ms = Date.parse(item.createdAt) || 0;
        return ms > maxMs ? ms : maxMs;
      }, 0);
      const candidateIso =
        explicitIso || (latestItemMs > 0 ? new Date(latestItemMs).toISOString() : undefined);

      if (candidateIso) {
        const prevMs = db.adminNotificationState.deletedAllBefore
          ? Date.parse(db.adminNotificationState.deletedAllBefore)
          : 0;
        if (!Number.isFinite(prevMs) || Date.parse(candidateIso) > prevMs) {
          db.adminNotificationState.deletedAllBefore = candidateIso;
        }
      }
    }

    db.adminNotificationState.readIds = Array.from(existingReadSet).slice(-300);
    db.adminNotificationState.deletedIds = Array.from(existingDeletedSet).slice(-500);
    saveDatabase(db, { flushAsync: true, slices: ['meta'] });
    res.json({ ok: true, state: db.adminNotificationState });
  });

  // Author Studio: Firestore <-> SQLite status report
  app.get('/api/author/firestore/status', (_req: Request, res: Response) => {
    const db = ensureDatabase();
    const pending = db.pendingFirestoreSync || null;
    const pendingCount = pending
      ? (pending.monobankDirty ? 1 : 0) +
        (pending.slices?.length || 0) +
        (pending.donationIds?.length || 0) +
        (pending.deletedDonationIds?.length || 0) +
        (pending.orderCodes?.length || 0) +
        (pending.songSubmissionIds?.length || 0) +
        (pending.deletedSongSubmissionIds?.length || 0) +
        (pending.poemSubmissionIds?.length || 0) +
        (pending.deletedPoemSubmissionIds?.length || 0) +
        (pending.proseSubmissionIds?.length || 0) +
        (pending.deletedProseSubmissionIds?.length || 0) +
        (pending.feedbackIds?.length || 0) +
        (pending.deletedFeedbackIds?.length || 0)
      : 0;

    res.json({
      ...getFirestoreSyncStatus(),
      firestoreActive: isFirestorePersistenceActive(),
      pendingSync: pending,
      pendingCount,
      sqliteStats: {
        poems: db.poems?.length || 0,
        prose: db.prose?.length || 0,
        blog: db.blog?.length || 0,
        products: db.products?.length || 0,
        songs: db.songs?.length || 0,
        donations: db.donations?.length || 0,
        orders: db.orders?.length || 0,
        guestAccounts: db.guestAccounts?.length || 0,
        feedback: db.feedback?.length || 0,
        poemSubmissions: db.poemSubmissions?.length || 0,
        proseSubmissions: db.proseSubmissions?.length || 0,
        songSubmissions: db.songSubmissions?.length || 0,
      },
    });
  });

  // Author Studio: Trigger full bidirectional reconciliation between SQLite and Firestore
  app.post('/api/author/firestore/sync', async (req: Request, res: Response) => {
    const db = ensureDatabase();
    if (isPostgresActiveRuntime()) {
      res.status(400).json({ error: 'Увімкнено режим PostgreSQL.' });
      return;
    }

    const adminToken = extractBearerToken(req) || getCachedAdminToken()?.token || undefined;
    const result = await reconcileFullDatabaseWithFirestore(db, adminToken, {
      onTelegramBotToken: applyCloudTelegramBotToken,
    });

    const flushed = result.clearedPending;
    const flushedCount = flushed
      ? flushed.flushedDonationIds.length +
        flushed.flushedDeletedDonationIds.length +
        flushed.flushedSongSubmissionIds.length +
        flushed.flushedDeletedSongSubmissionIds.length +
        flushed.flushedPoemSubmissionIds.length +
        flushed.flushedDeletedPoemSubmissionIds.length +
        flushed.flushedProseSubmissionIds.length +
        flushed.flushedDeletedProseSubmissionIds.length +
        flushed.flushedFeedbackIds.length +
        flushed.flushedDeletedFeedbackIds.length +
        flushed.flushedOrderCodes.length +
        flushed.flushedSlices.length +
        (flushed.flushedMonobank ? 1 : 0)
      : 0;

    if (flushed?.flushedAny) {
      clearFlushedPendingFirestoreSync(db, {
        slices: flushed.flushedSlices,
        donationIds: flushed.flushedDonationIds,
        deletedDonationIds: flushed.flushedDeletedDonationIds,
        songSubmissionIds: flushed.flushedSongSubmissionIds,
        deletedSongSubmissionIds: flushed.flushedDeletedSongSubmissionIds,
        poemSubmissionIds: flushed.flushedPoemSubmissionIds,
        deletedPoemSubmissionIds: flushed.flushedDeletedPoemSubmissionIds,
        proseSubmissionIds: flushed.flushedProseSubmissionIds,
        deletedProseSubmissionIds: flushed.flushedDeletedProseSubmissionIds,
        feedbackIds: flushed.flushedFeedbackIds,
        deletedFeedbackIds: flushed.flushedDeletedFeedbackIds,
        orderCodes: flushed.flushedOrderCodes,
        monobankDirty: flushed.flushedMonobank,
      });
    }

    if (result.pulledSlices.length > 0) {
      const slicesToSave = ALL_DB_SLICES.filter((s): s is DbSliceKey => s !== 'analytics');
      saveDatabase(db, {
        slices: slicesToSave,
        ordersDirty: true,
        bumpCatalogRevision: true,
      });
    } else if (result.flushedPending || result.pushedOk) {
      saveDatabase(db, {
        bumpCatalogRevision: false,
        slices: ['meta'],
      });
    }

    res.locals.skipAutoCloudSync = true;
    consumePendingCloudSyncSlices();

    const pending = db.pendingFirestoreSync || null;
    const pendingCount = pending
      ? (pending.monobankDirty ? 1 : 0) +
        (pending.slices?.length || 0) +
        (pending.donationIds?.length || 0) +
        (pending.deletedDonationIds?.length || 0) +
        (pending.orderCodes?.length || 0) +
        (pending.songSubmissionIds?.length || 0) +
        (pending.deletedSongSubmissionIds?.length || 0) +
        (pending.poemSubmissionIds?.length || 0) +
        (pending.deletedPoemSubmissionIds?.length || 0) +
        (pending.proseSubmissionIds?.length || 0) +
        (pending.deletedProseSubmissionIds?.length || 0) +
        (pending.feedbackIds?.length || 0) +
        (pending.deletedFeedbackIds?.length || 0)
      : 0;

    res.json({
      ok: result.ok,
      quotaBlocked: result.quotaBlocked,
      pulledSlices: result.pulledSlices.length,
      pulledSliceNames: result.pulledSlices,
      pushedOk: result.pushedOk,
      flushedPending: flushedCount,
      error: result.error || null,
      status: getFirestoreSyncStatus(),
      pendingSync: pending,
      pendingCount,
    });
  });

  registerAuthorSongsRoutes(app);
}

export function buildAdminNotificationsPayload(
  db: SiteDatabase,
  nowMs = Date.now()
): AdminNotificationsResponse {
  const notifState = db.adminNotificationState || { readIds: [], deletedIds: [] };
  const readIdsSet = new Set(Array.isArray(notifState.readIds) ? notifState.readIds : []);
  const deletedIdsSet = new Set(Array.isArray(notifState.deletedIds) ? notifState.deletedIds : []);
  const readAllBeforeMs =
    notifState.readAllBefore && Number.isFinite(Date.parse(notifState.readAllBefore))
      ? Date.parse(notifState.readAllBefore)
      : 0;
  const deletedAllBeforeMs =
    notifState.deletedAllBefore && Number.isFinite(Date.parse(notifState.deletedAllBefore))
      ? Date.parse(notifState.deletedAllBefore)
      : 0;
  const legacyOrderCutoffMs = nowMs - 7 * 24 * 60 * 60 * 1000;

  const isItemDeleted = (id: string, createdAt: string): boolean => {
    if (deletedIdsSet.has(id)) return true;
    const createdMs = Date.parse(createdAt) || 0;
    if (deletedAllBeforeMs > 0 && createdMs > 0 && createdMs <= deletedAllBeforeMs) return true;
    return false;
  };

  const isItemUnread = (id: string, createdAt: string, isPurchase: boolean): boolean => {
    if (readIdsSet.has(id)) return false;
    const createdMs = Date.parse(createdAt) || 0;
    if (readAllBeforeMs > 0 && createdMs <= readAllBeforeMs) return false;
    if (isPurchase && readAllBeforeMs === 0 && createdMs > 0 && createdMs < legacyOrderCutoffMs) {
      return false;
    }
    return true;
  };

  const items: AdminNotificationItem[] = [];

  const paidOrders = (db.orders || [])
    .filter(
      (order) =>
        order &&
        order.orderCode &&
        (!order.payment?.status || order.payment.status === 'paid') &&
        Array.isArray(order.items) &&
        order.items.length > 0
    )
    .sort(
      (a, b) =>
        (Date.parse(b.payment?.paidAt || b.createdAt) || 0) -
        (Date.parse(a.payment?.paidAt || a.createdAt) || 0)
    )
    .slice(0, 100);

  for (const order of paidOrders) {
    const createdAt = order.payment?.paidAt || order.createdAt || new Date().toISOString();
    const buyerLabel = order.buyerNameMasked || order.buyerName || 'Покупець';
    const proseItems = order.items.filter(
      (item) => item.type === 'prose_access' || Boolean(item.proseId)
    );
    const storeItems = order.items.filter(
      (item) => item.type !== 'prose_access' && !item.proseId
    );

    if (proseItems.length > 0) {
      const id = `order-prose:${order.orderCode}`;
      if (!isItemDeleted(id, createdAt)) {
        const titles = proseItems.map((item) => `«${item.title}»`).join(', ');
        items.push({
          id,
          kind: 'prose_purchase',
          indicatorColor: 'yellow',
          title: 'Нова покупка у «Прозі»',
          subtitle: titles,
          meta: `${buyerLabel} · ${order.totalUah} ₴`,
          createdAt,
          unread: isItemUnread(id, createdAt, true),
          orderCode: order.orderCode,
        });
      }
    }

    if (storeItems.length > 0) {
      const id = `order-store:${order.orderCode}`;
      if (!isItemDeleted(id, createdAt)) {
        const firstTitle = storeItems[0]?.title || 'Товар з крамниці';
        const subtitle =
          storeItems.length > 1
            ? `«${firstTitle}» та ще ${storeItems.length - 1}`
            : `«${firstTitle}»`;
        items.push({
          id,
          kind: 'store_purchase',
          indicatorColor: 'red',
          title: 'Нова покупка у «Крамниці»',
          subtitle,
          meta: `${buyerLabel} · ${order.totalUah} ₴`,
          createdAt,
          unread: isItemUnread(id, createdAt, true),
          orderCode: order.orderCode,
        });
      }
    }
  }

  for (const sub of db.poemSubmissions || []) {
    if (sub.status !== 'pending') continue;
    const createdAt = sub.updatedAt || sub.createdAt || new Date().toISOString();
    const id = `sub-poem:${sub.id}:${createdAt}`;
    if (isItemDeleted(id, createdAt)) continue;
    items.push({
      id,
      kind: 'poem_submission',
      indicatorColor: 'white',
      title: 'Вірш на розгляд',
      subtitle: `«${sub.title}»`,
      meta: `від ${sub.authorName || 'Читача'}`,
      createdAt,
      unread: isItemUnread(id, createdAt, false),
      submissionId: sub.id,
    });
  }

  for (const sub of db.proseSubmissions || []) {
    if (sub.status !== 'pending') continue;
    const createdAt = sub.updatedAt || sub.createdAt || new Date().toISOString();
    const id = `sub-prose:${sub.id}:${createdAt}`;
    if (isItemDeleted(id, createdAt)) continue;
    items.push({
      id,
      kind: 'prose_submission',
      indicatorColor: 'white',
      title: 'Проза на розгляд',
      subtitle: `«${sub.title}»`,
      meta: `від ${sub.authorName || 'Читача'}`,
      createdAt,
      unread: isItemUnread(id, createdAt, false),
      submissionId: sub.id,
    });
  }

  for (const sub of db.songSubmissions || []) {
    if (sub.status !== 'pending') continue;
    const createdAt = sub.updatedAt || sub.createdAt || new Date().toISOString();
    const id = `sub-song:${sub.id}:${createdAt}`;
    if (isItemDeleted(id, createdAt)) continue;
    items.push({
      id,
      kind: 'song_submission',
      indicatorColor: 'white',
      title: 'Пісня на розгляд',
      subtitle: `«${sub.title}» — ${sub.artist}`,
      meta: `від ${sub.authorName || 'Слухача'}`,
      createdAt,
      unread: isItemUnread(id, createdAt, false),
      submissionId: sub.id,
    });
  }

  items.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  const sliced = items.slice(0, 60);

  const unreadItems = sliced.filter((item) => item.unread);
  return {
    notifications: sliced,
    unreadCount: unreadItems.length,
    unreadIndicators: {
      yellow: unreadItems.some((item) => item.indicatorColor === 'yellow'),
      red: unreadItems.some((item) => item.indicatorColor === 'red'),
      white: unreadItems.some((item) => item.indicatorColor === 'white'),
    },
  };
}
