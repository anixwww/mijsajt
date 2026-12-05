import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { users } from './schema.ts';

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string | null,
  photoUrl?: string | null
) {
  try {
    const now = new Date();
    const cleanEmail = email.trim() || `${uid}@firebase.local`;
    const cleanName = displayName?.trim() || null;
    const cleanPhoto = photoUrl?.trim() || null;

    const [record] = await db
      .insert(users)
      .values({
        uid,
        email: cleanEmail,
        displayName: cleanName,
        photoUrl: cleanPhoto,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: cleanEmail,
          ...(cleanName !== null ? { displayName: cleanName } : {}),
          ...(cleanPhoto !== null ? { photoUrl: cleanPhoto } : {}),
          updatedAt: now,
        },
      })
      .returning();

    return record;
  } catch (error) {
    throw new Error('Database query failed while syncing user profile', { cause: error });
  }
}

export async function getUserByUid(uid: string) {
  try {
    const [record] = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return record ?? null;
  } catch (error) {
    throw new Error('Database query failed while loading user profile', { cause: error });
  }
}
