import { desc } from "drizzle-orm";
import {
  bigserial,
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name"),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const links = pgTable(
  "links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slug: varchar("slug", { length: 64 }).notNull().unique(),
    targetUrl: text("target_url").notNull(),
    title: text("title"),
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("links_user_created_idx").on(table.userId, desc(table.createdAt))]
);

export const clicks = pgTable(
  "clicks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    linkId: uuid("link_id")
      .notNull()
      .references(() => links.id, { onDelete: "cascade" }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }).defaultNow().notNull(),
    referrer: text("referrer"),
    deviceType: text("device_type"),
    browser: text("browser"),
    os: text("os"),
    ipHash: text("ip_hash"),
  },
  (table) => [index("clicks_link_clicked_idx").on(table.linkId, desc(table.clickedAt))]
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type LinkRecord = typeof links.$inferSelect;
export type NewLinkRecord = typeof links.$inferInsert;
export type ClickRecord = typeof clicks.$inferSelect;
export type NewClickRecord = typeof clicks.$inferInsert;
