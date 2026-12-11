import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import express from 'express';
import { issueGuestSessionToken } from './auth.ts';
import { ensureDatabase, saveDatabase } from './db.ts';
import {
  hydrateCommunityStateFromFirestore,
  resetFirestoreSyncStateForTest,
  setFirestoreSyncFetchForTest,
} from './firestoreSync.ts';
import { INITIAL_DATABASE, type GuestAccountRecord, type SiteDatabase } from './seedData.ts';
import {
  appendChatMessage,
  appendSystemNewsMessage,
  canOpenChatWebSocket,
  CHAT_EDIT_WINDOW_MS,
  clearAllChatMessages,
  createChatReport,
  editChatMessage,
  getChatMessagesPage,
  getEffectiveChatClearedIso,
  getPublicChatMeta,
  isAllowedChatWebSocketOrigin,
  MAX_STORED_CHAT_MESSAGES,
  registerChatRoutes,
  resetChatRuntimeState,
  setChatSlowMode,
  setPinnedChatMessage,
  setUserChatMute,
  SYSTEM_NEWS_AUTHOR_UID,
  toggleChatReaction,
} from './chat.ts';

test('Chat WebSocket rejects cross-origin browser upgrades and limits connections per IP', () => {
  assert.strictEqual(isAllowedChatWebSocketOrigin('https://site.example', 'site.example'), true);
  assert.strictEqual(isAllowedChatWebSocketOrigin('https://attacker.example', 'site.example'), false);
  assert.strictEqual(isAllowedChatWebSocketOrigin('null', 'site.example'), false);
  assert.strictEqual(isAllowedChatWebSocketOrigin(undefined, 'site.example'), true);

  let calls = 0;
  const allow = (key: string, max: number, windowMs: number) => {
    calls += 1;
    assert.match(key, /^chat-ws-connect:/);
    assert.strictEqual(max, 20);
    assert.strictEqual(windowMs, 60_000);
    return { allowed: true };
  };
  assert.strictEqual(canOpenChatWebSocket('192.0.2.1', 4, allow), true);
  assert.strictEqual(canOpenChatWebSocket('192.0.2.1', 5, allow), false);
  assert.strictEqual(calls, 1);
});

function createTestDb(): SiteDatabase {
  const db = structuredClone(INITIAL_DATABASE);
  db.poems = [
    {
      id: 'poem-test-1',
      title: 'Ніч над містом',
      cycle: 'Зоряний цикл',
      year: 2025,
      excerpt: 'Тиша...',
      content: 'Повний текст вірша',
    },
  ];
  db.prose = [
    {
      id: 'prose-test-1',
      title: 'Далекий берег',
      genre: 'Оповідання',
      pages: 12,
      publishedAt: '2025',
      slogan: 'Слоган',
      excerpt: 'Уривок',
      content: 'Текст прози',
    },
  ];
  return db;
}

function makeUser(uid: string, name: string, email = `${uid}@example.com`): GuestAccountRecord {
  return {
    uid,
    displayName: name,
    email,
    createdAt: new Date().toISOString(),
  };
}

test('Chat attachments validate poems and prose while ignoring unknown IDs and legacy radio type', async () => {
  const db = createTestDb();
  const alice = makeUser('user_alice', 'Олена');
  db.guestAccounts.push(alice);

  const poemRes = await appendChatMessage(db, alice, 'Раджу прочитати!', undefined, {
    attachment: { type: 'poem', id: 'poem-test-1', title: 'Підроблений заголовок' },
  });
  assert.strictEqual(poemRes.ok, true);
  if (poemRes.ok) {
    assert.deepStrictEqual(poemRes.message.attachment, {
      type: 'poem',
      id: 'poem-test-1',
      title: 'Ніч над містом',
      subtitle: 'Зоряний цикл',
    });
  }

  const invalidRes = await appendChatMessage(db, alice, 'Тест неіснуючого вірша', undefined, {
    attachment: { type: 'poem', id: 'poem-missing', title: 'Неіснуючий' },
  });
  assert.strictEqual(invalidRes.ok, true);
  if (invalidRes.ok) {
    assert.strictEqual(invalidRes.message.attachment, undefined);
  }

  const radioIgnoredRes = await appendChatMessage(db, alice, 'Спроба вкласти трек', undefined, {
    attachment: { type: 'radio' as unknown as 'poem', id: 'track-test-1', title: 'Midnight Drift' },
  });
  assert.strictEqual(radioIgnoredRes.ok, true);
  if (radioIgnoredRes.ok) {
    assert.strictEqual(radioIgnoredRes.message.attachment, undefined);
  }
});

test('Emoji reactions toggle cleanly and reject unsupported emojis', async () => {
  const db = createTestDb();
  const alice = makeUser('user_alice', 'Олена');
  const bob = makeUser('user_bob', 'Максим');
  db.guestAccounts.push(alice, bob);

  const sent = await appendChatMessage(db, alice, 'Привіт усім!');
  assert.strictEqual(sent.ok, true);
  if (!sent.ok) return;

  const r1 = await toggleChatReaction(db, sent.message.id, '❤️', bob.uid);
  assert.strictEqual(r1.ok, true);
  if (r1.ok) {
    assert.deepStrictEqual(r1.reactions['❤️'], [bob.uid]);
  }

  const r2 = await toggleChatReaction(db, sent.message.id, '❤️', bob.uid);
  assert.strictEqual(r2.ok, true);
  if (r2.ok) {
    assert.strictEqual(r2.reactions['❤️'], undefined);
  }

  const badEmoji = await toggleChatReaction(db, sent.message.id, '💩', bob.uid);
  assert.strictEqual(badEmoji.ok, false);
  if (!badEmoji.ok) {
    assert.strictEqual(badEmoji.status, 400);
  }
});

test('Message editing enforces 5-minute window for readers and updates pinned text', async () => {
  const db = createTestDb();
  const alice = makeUser('user_alice', 'Олена');
  const bob = makeUser('user_bob', 'Максим');
  db.guestAccounts.push(alice, bob);

  const sent = await appendChatMessage(db, alice, 'Початковий текст');
  assert.strictEqual(sent.ok, true);
  if (!sent.ok) return;

  setPinnedChatMessage(db, { messageId: sent.message.id }, { displayName: 'Адмін' });

  const otherAttempt = await editChatMessage(db, sent.message.id, 'Чужа правка', {
    uid: bob.uid,
    isAdmin: false,
  });
  assert.strictEqual(otherAttempt.ok, false);
  if (!otherAttempt.ok) assert.strictEqual(otherAttempt.status, 403);

  const validEdit = await editChatMessage(db, sent.message.id, 'Оновлений текст', {
    uid: alice.uid,
    isAdmin: false,
  });
  assert.strictEqual(validEdit.ok, true);
  if (validEdit.ok) {
    assert.strictEqual(validEdit.message.text, 'Оновлений текст');
    assert.ok(validEdit.message.editedAt);
    assert.strictEqual(db.chatMeta?.pinnedMessage?.text, 'Оновлений текст');
  }

  // Simulate expired message (> 5 minutes old)
  const rawRecord = db.chatMessages.find((m) => m.id === sent.message.id)!;
  rawRecord.createdAt = new Date(Date.now() - CHAT_EDIT_WINDOW_MS - 10_000).toISOString();

  const expiredEdit = await editChatMessage(db, sent.message.id, 'Пізня правка', {
    uid: alice.uid,
    isAdmin: false,
  });
  assert.strictEqual(expiredEdit.ok, false);
  if (!expiredEdit.ok) assert.strictEqual(expiredEdit.status, 403);

  const adminEdit = await editChatMessage(db, sent.message.id, 'Адмінська правка', {
    uid: 'admin_1',
    isAdmin: true,
  });
  assert.strictEqual(adminEdit.ok, true);
});

test('Slow mode throttles consecutive messages for regular readers', async () => {
  const db = createTestDb();
  const charlie = makeUser('user_charlie', 'Тарас');
  db.guestAccounts.push(charlie);

  const slowRes = setChatSlowMode(db, 30);
  assert.strictEqual(slowRes.ok, true);
  if (slowRes.ok) {
    assert.strictEqual(slowRes.chatMeta.slowModeSeconds, 30);
  }

  const first = await appendChatMessage(db, charlie, 'Перше повідомлення');
  assert.strictEqual(first.ok, true);

  const second = await appendChatMessage(db, charlie, 'Друге одразу');
  assert.strictEqual(second.ok, false);
  if (!second.ok) {
    assert.strictEqual(second.status, 429);
    assert.ok((second.retryAfterSec || 0) >= 1);
  }
});

test('User mute blocks messaging until unmuted and reports prevent self-reporting or duplicates', async () => {
  const db = createTestDb();
  const dave = makeUser('user_dave', 'Дмитро');
  const eve = makeUser('user_eve', 'Єва');
  db.guestAccounts.push(dave, eve);

  const muteRes = setUserChatMute(
    db,
    { targetUid: dave.uid, durationMinutes: 15, displayName: dave.displayName },
    { uid: 'admin_uid', displayName: 'Адмін' }
  );
  assert.strictEqual(muteRes.ok, true);

  const blockedSend = await appendChatMessage(db, dave, 'Чи можу писати?');
  assert.strictEqual(blockedSend.ok, false);
  if (!blockedSend.ok) assert.strictEqual(blockedSend.status, 403);

  const unmuteRes = setUserChatMute(
    db,
    { targetUid: dave.uid, unmute: true },
    { uid: 'admin_uid', displayName: 'Адмін' }
  );
  assert.strictEqual(unmuteRes.ok, true);

  const allowedSend = await appendChatMessage(db, dave, 'Тепер можу писати');
  assert.strictEqual(allowedSend.ok, true);
  if (!allowedSend.ok) return;

  const selfReport = createChatReport(
    db,
    { messageId: allowedSend.message.id },
    { uid: dave.uid, displayName: dave.displayName }
  );
  assert.strictEqual(selfReport.ok, false);

  const report1 = createChatReport(
    db,
    { messageId: allowedSend.message.id, reason: 'Спам' },
    { uid: eve.uid, displayName: eve.displayName }
  );
  assert.strictEqual(report1.ok, true);
  if (report1.ok) {
    assert.strictEqual(report1.alreadyReported, false);
    assert.strictEqual(report1.report.reason, 'Спам');
  }

  const report2 = createChatReport(
    db,
    { messageId: allowedSend.message.id },
    { uid: eve.uid, displayName: eve.displayName }
  );
  assert.strictEqual(report2.ok, true);
  if (report2.ok) assert.strictEqual(report2.alreadyReported, true);
  assert.strictEqual(db.chatReports?.length, 1);
});

test('Chat retains more than 200 messages and supports chronological cursor pagination', async () => {
  const db = createTestDb();
  const alice = makeUser('user_history_alice', 'Аліна');
  db.guestAccounts.push(alice);

  const baseMs = Date.UTC(2026, 10, 1, 12, 0, 0);
  for (let i = 0; i < 240; i += 1) {
    const res = await appendChatMessage(db, alice, `Повідомлення №${i + 1}`, undefined, {
      id: `chat_hist_${String(i).padStart(3, '0')}`,
    });
    assert.strictEqual(res.ok, true);
    const stored = db.chatMessages[db.chatMessages.length - 1];
    stored.createdAt = new Date(baseMs + i * 1000).toISOString();
  }

  assert.strictEqual(MAX_STORED_CHAT_MESSAGES, 1000);
  assert.strictEqual(db.chatMessages.length, 240);

  const latestPage = getChatMessagesPage(db, { limit: 100 });
  assert.strictEqual(latestPage.totalCount, 240);
  assert.strictEqual(latestPage.hasMore, true);
  assert.strictEqual(latestPage.messages.length, 100);
  assert.strictEqual(latestPage.messages[0].text, 'Повідомлення №141');
  assert.strictEqual(latestPage.messages[99].text, 'Повідомлення №240');

  const olderPageByTime = getChatMessagesPage(db, {
    before: latestPage.messages[0].createdAt,
    limit: 80,
  });
  assert.strictEqual(olderPageByTime.hasMore, true);
  assert.strictEqual(olderPageByTime.messages.length, 80);
  assert.strictEqual(olderPageByTime.messages[0].text, 'Повідомлення №61');
  assert.strictEqual(olderPageByTime.messages[79].text, 'Повідомлення №140');

  const earliestPageById = getChatMessagesPage(db, {
    before: olderPageByTime.messages[0].id,
    limit: 80,
  });
  assert.strictEqual(earliestPageById.hasMore, false);
  assert.strictEqual(earliestPageById.messages.length, 60);
  assert.strictEqual(earliestPageById.messages[0].text, 'Повідомлення №1');
  assert.strictEqual(earliestPageById.messages[59].text, 'Повідомлення №60');
});

test('clearAllChatMessages removes all messages, clears pinned message and reports, and preserves slowMode', async () => {
  const db = createTestDb();
  const alice = makeUser('user_clear_alice', 'Аліна');
  const bob = makeUser('user_clear_bob', 'Богдан');
  db.guestAccounts.push(alice, bob);

  const sent = await appendChatMessage(db, alice, 'Перше повідомлення');
  assert.strictEqual(sent.ok, true);
  if (!sent.ok) return;

  setPinnedChatMessage(db, { messageId: sent.message.id }, { displayName: 'Адмін' });
  setChatSlowMode(db, 10);
  createChatReport(db, { messageId: sent.message.id, reason: 'Тест' }, { uid: bob.uid, displayName: bob.displayName });

  const cleared = clearAllChatMessages(db);
  assert.strictEqual(cleared.ok, true);
  assert.strictEqual(cleared.deletedCount, 1);
  assert.strictEqual(db.chatMessages.length, 0);
  assert.strictEqual(db.chatMeta?.pinnedMessage, null);
  assert.strictEqual(db.chatMeta?.slowModeSeconds, 10);
  assert.strictEqual(db.chatReports?.length, 0);
});

test('appendSystemNewsMessage emits deduplicated news events and blocks mute/edit/report on system_news', async () => {
  const db = createTestDb();
  resetChatRuntimeState(db);
  db.products = [
    {
      id: 'prod-test-1',
      type: 'ebook',
      title: 'Збірка віршів',
      subtitle: 'Видання',
      priceUah: 350,
      coverImage: '',
      description: 'Друковане видання',
      sampleExcerpt: 'Уривок',
    },
  ];

  const reader = makeUser('user_news_reader', 'Ірина');
  db.guestAccounts.push(reader);

  const poemNews = appendSystemNewsMessage(db, {
    systemKind: 'new_poem',
    text: 'Опубліковано новий вірш: «Ніч над містом»',
    attachment: {
      type: 'poem',
      id: 'poem-test-1',
      title: 'Ніч над містом',
      subtitle: 'Зоряний цикл',
    },
  });
  assert.ok(poemNews);
  assert.strictEqual(poemNews.isSystem, true);
  assert.strictEqual(poemNews.systemKind, 'new_poem');
  assert.strictEqual(poemNews.authorUid, SYSTEM_NEWS_AUTHOR_UID);
  assert.strictEqual(poemNews.attachment?.type, 'poem');

  const likeFirst = appendSystemNewsMessage(db, {
    systemKind: 'user_like',
    text: 'Ірина вподобав(ла) вірш «Ніч над містом».',
    attachment: { type: 'poem', id: 'poem-test-1', title: 'Ніч над містом' },
    dedupeKey: 'like:poem:poem-test-1:user_news_reader',
  });
  const likeDuplicate = appendSystemNewsMessage(db, {
    systemKind: 'user_like',
    text: 'Ірина вподобав(ла) вірш «Ніч над містом».',
    attachment: { type: 'poem', id: 'poem-test-1', title: 'Ніч над містом' },
    dedupeKey: 'like:poem:poem-test-1:user_news_reader',
  });
  assert.ok(likeFirst);
  assert.strictEqual(likeDuplicate, null);

  const productChatMsg = await appendChatMessage(db, reader, 'Гляньте на цю книгу!', undefined, {
    attachment: { type: 'product', id: 'prod-test-1', title: 'Підроблена назва' },
  });
  assert.strictEqual(productChatMsg.ok, true);
  if (productChatMsg.ok) {
    assert.deepStrictEqual(productChatMsg.message.attachment, {
      type: 'product',
      id: 'prod-test-1',
      title: 'Збірка віршів',
      subtitle: '350 ₴ · Видання',
    });
  }

  const editSys = await editChatMessage(db, poemNews.id, 'Спроба правки', {
    uid: 'admin_1',
    isAdmin: true,
  });
  assert.strictEqual(editSys.ok, false);

  const reportSys = createChatReport(
    db,
    { messageId: poemNews.id, reason: 'Спам' },
    { uid: reader.uid, displayName: reader.displayName }
  );
  assert.strictEqual(reportSys.ok, false);

  const muteSys = setUserChatMute(
    db,
    { targetUid: SYSTEM_NEWS_AUTHOR_UID, durationMinutes: 15 },
    { uid: 'admin_1', displayName: 'Адмін' }
  );
  assert.strictEqual(muteSys.ok, false);
});

test('Admin-only chat mode blocks regular readers while letting admins send, and clears cleanly', async () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-mode-test@example.com';

  try {
    const db = createTestDb();
    const reader = makeUser('user_mode_reader', 'Богдан', 'reader-mode@example.com');
    const admin = makeUser('user_mode_admin', 'Андрій', 'admin-mode-test@example.com');
    db.guestAccounts.push(reader, admin);

    const enabledRes = setChatSlowMode(db, 10, true);
    assert.strictEqual(enabledRes.ok, true);
    if (enabledRes.ok) {
      assert.strictEqual(enabledRes.chatMeta.adminOnly, true);
      assert.strictEqual(enabledRes.chatMeta.slowModeSeconds, 10);
    }

    const blockedReader = await appendChatMessage(db, reader, 'Читач під час adminOnly');
    assert.strictEqual(blockedReader.ok, false);
    if (!blockedReader.ok) {
      assert.strictEqual(blockedReader.status, 403);
    }

    const adminSent = await appendChatMessage(db, admin, 'Оголошення адміністратора');
    assert.strictEqual(adminSent.ok, true);
    if (adminSent.ok) {
      assert.strictEqual(adminSent.message.isAdmin, true);
    }

    const disabledRes = setChatSlowMode(db, 0, false);
    assert.strictEqual(disabledRes.ok, true);
    if (disabledRes.ok) {
      assert.strictEqual(disabledRes.chatMeta.adminOnly, false);
      assert.strictEqual(disabledRes.chatMeta.slowModeSeconds, 0);
    }

    const readerAllowed = await appendChatMessage(db, reader, 'Тепер можу відповісти!');
    assert.strictEqual(readerAllowed.ok, true);
  } finally {
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
  }
});

test('GET /api/chat/users requires auth, searches DB accounts by started name, excludes blocked and self, and omits PII', async () => {
  const prevAdminEmails = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'admin-search@example.com';

  const db = ensureDatabase();
  const originalAccounts = [...db.guestAccounts];
  const originalMessages = [...(db.chatMessages || [])];

  const selfUser: GuestAccountRecord = {
    uid: 'guest_search_self',
    displayName: 'Софія Тест',
    email: 'self-search@example.com',
    createdAt: '2026-12-01T10:00:00.000Z',
  };
  const targetUserA: GuestAccountRecord = {
    uid: 'guest_search_andriy',
    googleUid: 'fb_search_andriy',
    displayName: 'Андрій Мельник',
    email: 'andriy-secret@example.com',
    photoUrl: 'https://example.com/a.jpg',
    createdAt: '2026-12-01T10:01:00.000Z',
  };
  const targetUserB: GuestAccountRecord = {
    uid: 'guest_search_anna',
    displayName: 'Анна Квіткова',
    email: 'anna-secret@example.com',
    createdAt: '2026-12-01T10:02:00.000Z',
  };
  const blockedUser: GuestAccountRecord = {
    uid: 'guest_search_blocked',
    displayName: 'Андрій Заблокований',
    email: 'blocked-secret@example.com',
    blocked: true,
    createdAt: '2026-12-01T10:03:00.000Z',
  };

  db.guestAccounts = [selfUser, targetUserA, targetUserB, blockedUser];
  db.chatMessages = [];
  saveDatabase(db, { flushDelayMs: 0, slices: ['community'] });

  const app = express();
  app.use(express.json());
  registerChatRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Unauthenticated call must fail with 401
    const unauthRes = await fetch(`${baseUrl}/api/chat/users?q=${encodeURIComponent('Анд')}`);
    assert.strictEqual(unauthRes.status, 401);

    const token = issueGuestSessionToken(selfUser, 'google');
    const searchRes = await fetch(`${baseUrl}/api/chat/users?q=${encodeURIComponent('Анд')}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(searchRes.status, 200);
    const searchJson = (await searchRes.json()) as {
      users: Array<Record<string, unknown>>;
    };
    assert.strictEqual(searchJson.users.length, 1);
    assert.strictEqual(searchJson.users[0].uid, 'fb_search_andriy');
    assert.strictEqual(searchJson.users[0].displayName, 'Андрій Мельник');
    assert.strictEqual(searchJson.users[0].email, undefined);
    assert.strictEqual(searchJson.users[0].pinHash, undefined);

    // Broad query "Ан" returns both Анна and Андрій, excluding blocked and self
    const broadRes = await fetch(`${baseUrl}/api/chat/users?q=${encodeURIComponent('Ан')}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(broadRes.status, 200);
    const broadJson = (await broadRes.json()) as {
      users: Array<{ displayName: string }>;
    };
    assert.deepStrictEqual(
      broadJson.users.map((u) => u.displayName).sort(),
      ['Андрій Мельник', 'Анна Квіткова']
    );
  } finally {
    db.guestAccounts = originalAccounts;
    db.chatMessages = originalMessages;
    saveDatabase(db, { flushDelayMs: 0, slices: ['community'] });
    if (prevAdminEmails === undefined) {
      delete process.env.ADMIN_EMAILS;
    } else {
      process.env.ADMIN_EMAILS = prevAdminEmails;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Pinned chat messages retain full author, attachment, and reply metadata and chat accepts blog attachments', async () => {
  const db = createTestDb();
  db.blog = [
    {
      id: 'blog-test-1',
      title: 'Про кіно і світло',
      category: 'Авторське кіно',
      publishedAt: '2026',
      readingMinutes: 3,
      excerpt: 'Короткий уривок',
      content: 'Повний текст допису',
    },
  ];
  const alice = makeUser('user_pin_alice', 'Олена');
  alice.photoUrl = 'https://example.com/alice.jpg';
  db.guestAccounts.push(alice);

  const first = await appendChatMessage(db, alice, 'Перше повідомлення');
  assert.strictEqual(first.ok, true);
  if (!first.ok) return;

  const second = await appendChatMessage(db, alice, 'Пост у блозі для читачів', first.message.id, {
    attachment: { type: 'blog', id: 'blog-test-1', title: 'Підроблена назва' },
  });
  assert.strictEqual(second.ok, true);
  if (!second.ok) return;
  assert.deepStrictEqual(second.message.attachment, {
    type: 'blog',
    id: 'blog-test-1',
    title: 'Про кіно і світло',
    subtitle: 'Авторське кіно',
  });

  const pinRes = setPinnedChatMessage(db, { messageId: second.message.id }, { displayName: 'Адмін' });
  assert.strictEqual(pinRes.ok, true);
  if (!pinRes.ok) return;
  assert.strictEqual(pinRes.chatMeta.pinnedMessage?.authorUid, alice.uid);
  assert.strictEqual(pinRes.chatMeta.pinnedMessage?.authorPhotoUrl, 'https://example.com/alice.jpg');
  assert.strictEqual(pinRes.chatMeta.pinnedMessage?.replyTo?.id, first.message.id);
  assert.strictEqual(pinRes.chatMeta.pinnedMessage?.attachment?.type, 'blog');
  assert.strictEqual(pinRes.chatMeta.pinnedMessage?.createdAt, second.message.createdAt);

  const publicMeta = getPublicChatMeta(db);
  assert.strictEqual(publicMeta.pinnedMessage?.id, second.message.id);
  assert.strictEqual(publicMeta.pinnedMessage?.attachment?.title, 'Про кіно і світло');
});

test('chatClearedAt prevents resurrection of pre-clear messages from Firestore and getChatMessagesPage', async () => {
  const prevEnable = process.env.ENABLE_FIRESTORE_IN_TESTS;
  process.env.ENABLE_FIRESTORE_IN_TESTS = '1';
  resetFirestoreSyncStateForTest();

  const db = createTestDb();
  const alice = makeUser('user_cutoff_alice', 'Аліна');
  db.guestAccounts.push(alice);

  const oldMsg = await appendChatMessage(db, alice, 'Старе повідомлення до очищення');
  assert.strictEqual(oldMsg.ok, true);
  if (!oldMsg.ok) return;

  const cleared = clearAllChatMessages(db);
  assert.strictEqual(cleared.ok, true);
  assert.ok(cleared.chatClearedAt);
  assert.strictEqual(db.chatClearedAt, cleared.chatClearedAt);

  const clearedMs = Date.parse(cleared.chatClearedAt);
  const staleIso = new Date(clearedMs - 5000).toISOString();
  const freshIso = new Date(clearedMs + 5000).toISOString();

  // Even if a pre-clear message exists locally, getChatMessagesPage filters it out
  db.chatMessages.push({
    id: 'msg-stale-local',
    authorUid: alice.uid,
    authorName: alice.displayName,
    text: 'Привидне локальне повідомлення',
    createdAt: staleIso,
  });

  setFirestoreSyncFetchForTest((async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes(':runQuery')) {
      const body = JSON.parse(String(init?.body || '{}')) as {
        structuredQuery?: { from?: Array<{ collectionId?: string }> };
      };
      const col = body.structuredQuery?.from?.[0]?.collectionId || '';
      if (col === 'chatMessages') {
        return new Response(
          JSON.stringify([
            {
              document: {
                name: 'projects/test-proj/databases/(default)/documents/chatMessages/msg-stale-fs',
                fields: {
                  id: { stringValue: 'msg-stale-fs' },
                  authorUid: { stringValue: alice.uid },
                  authorName: { stringValue: alice.displayName },
                  text: { stringValue: 'Старе повідомлення з Firestore' },
                  createdAt: { stringValue: staleIso },
                },
                createTime: staleIso,
                updateTime: staleIso,
              },
            },
            {
              document: {
                name: 'projects/test-proj/databases/(default)/documents/chatMessages/msg-fresh-fs',
                fields: {
                  id: { stringValue: 'msg-fresh-fs' },
                  authorUid: { stringValue: alice.uid },
                  authorName: { stringValue: alice.displayName },
                  text: { stringValue: 'Нове повідомлення після очищення' },
                  createdAt: { stringValue: freshIso },
                },
                createTime: freshIso,
                updateTime: freshIso,
              },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: { code: 404, message: 'Not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch);

  try {
    const hydrated = await hydrateCommunityStateFromFirestore(db);
    assert.strictEqual(hydrated, true);

    assert.strictEqual(db.chatMessages.length, 1);
    assert.strictEqual(db.chatMessages[0].id, 'msg-fresh-fs');

    const page = getChatMessagesPage(db, { limit: 50 });
    assert.strictEqual(page.messages.length, 1);
    assert.strictEqual(page.messages[0].id, 'msg-fresh-fs');
    assert.strictEqual(getEffectiveChatClearedIso(db), cleared.chatClearedAt);
  } finally {
    setFirestoreSyncFetchForTest(null);
    resetFirestoreSyncStateForTest();
    if (prevEnable === undefined) delete process.env.ENABLE_FIRESTORE_IN_TESTS;
    else process.env.ENABLE_FIRESTORE_IN_TESTS = prevEnable;
  }
});




