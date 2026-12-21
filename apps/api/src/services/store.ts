import { desc, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { clicks, links, users } from "../db/schema.js";

export interface PublicUser {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
}

export interface StoredUser extends PublicUser {
  passwordHash: string;
}

export interface PublicLink {
  id: string;
  slug: string;
  targetUrl: string;
  title: string | null;
  hasPassword: boolean;
  expiresAt: Date | null;
  isActive: boolean;
  clickCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredLink {
  id: string;
  userId: string;
  slug: string;
  targetUrl: string;
  title: string | null;
  passwordHash: string | null;
  expiresAt: Date | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateLinkParams {
  userId: string;
  slug: string;
  targetUrl: string;
  title: string | null;
  passwordHash: string | null;
  expiresAt: Date | null;
}

export interface UpdateLinkParams {
  targetUrl?: string;
  title?: string | null;
  passwordHash?: string | null;
  expiresAt?: Date | null;
  isActive?: boolean;
}

export interface LinkPulseStore {
  createUser(input: {
    email: string;
    passwordHash: string;
    name: string | null;
  }): Promise<PublicUser>;
  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(id: string): Promise<PublicUser | null>;
  listLinksByUser(userId: string): Promise<PublicLink[]>;
  createLink(input: CreateLinkParams): Promise<PublicLink>;
  findLinkById(id: string): Promise<StoredLink | null>;
  findLinkBySlug(slug: string): Promise<StoredLink | null>;
  updateLink(id: string, patch: UpdateLinkParams): Promise<PublicLink | null>;
  deleteLink(id: string): Promise<boolean>;
}

function toPublicLink(row: StoredLink, clickCount: number): PublicLink {
  return {
    id: row.id,
    slug: row.slug,
    targetUrl: row.targetUrl,
    title: row.title,
    hasPassword: Boolean(row.passwordHash),
    expiresAt: row.expiresAt,
    isActive: row.isActive,
    clickCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const pgStore: LinkPulseStore = {
  async createUser({ email, passwordHash, name }) {
    const [created] = await db
      .insert(users)
      .values({ email, passwordHash, name })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        createdAt: users.createdAt,
      });

    if (!created) {
      throw new Error("Failed to create user");
    }
    return created;
  },

  async findUserByEmail(email) {
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        passwordHash: users.passwordHash,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    return user ?? null;
  },

  async findUserById(id) {
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, id))
      .limit(1);

    return user ?? null;
  },

  async listLinksByUser(userId) {
    const rows = await db
      .select({
        id: links.id,
        userId: links.userId,
        slug: links.slug,
        targetUrl: links.targetUrl,
        title: links.title,
        passwordHash: links.passwordHash,
        expiresAt: links.expiresAt,
        isActive: links.isActive,
        createdAt: links.createdAt,
        updatedAt: links.updatedAt,
        clickCount: sql<number>`count(${clicks.id})::int`,
      })
      .from(links)
      .leftJoin(clicks, eq(clicks.linkId, links.id))
      .where(eq(links.userId, userId))
      .groupBy(links.id)
      .orderBy(desc(links.createdAt));

    return rows.map((row) => toPublicLink(row, row.clickCount));
  },

  async createLink(input) {
    const [created] = await db
      .insert(links)
      .values({
        userId: input.userId,
        slug: input.slug,
        targetUrl: input.targetUrl,
        title: input.title,
        passwordHash: input.passwordHash,
        expiresAt: input.expiresAt,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to create link");
    }
    return toPublicLink(created, 0);
  },

  async findLinkById(id) {
    const [row] = await db
      .select()
      .from(links)
      .where(eq(links.id, id))
      .limit(1);

    return row ?? null;
  },

  async findLinkBySlug(slug) {
    const [row] = await db
      .select()
      .from(links)
      .where(eq(links.slug, slug))
      .limit(1);

    return row ?? null;
  },

  async updateLink(id, patch) {
    const [updated] = await db
      .update(links)
      .set({
        ...patch,
        updatedAt: new Date(),
      })
      .where(eq(links.id, id))
      .returning();

    if (!updated) return null;

    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(clicks)
      .where(eq(clicks.linkId, id));

    return toPublicLink(updated, countRow?.count ?? 0);
  },

  async deleteLink(id) {
    const deleted = await db
      .delete(links)
      .where(eq(links.id, id))
      .returning({ id: links.id });

    return deleted.length > 0;
  },
};
