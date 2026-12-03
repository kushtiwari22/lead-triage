// Migration generator only. The application itself uses plain SQL.
import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const leads = sqliteTable('leads', {
  id: text('id').primaryKey(),
  fingerprint: text('fingerprint').notNull().unique(),
  source: text('source').notNull(), raw_text: text('raw_text').notNull(),
  external_id: text('external_id'), status: text('status').notNull(),
  extracted: text('extracted').notNull(), enrichment: text('enrichment').notNull(),
  routing_reason: text('routing_reason').notNull(),
  extraction_ok: integer('extraction_ok').notNull().default(0),
  webhook_state: text('webhook_state').notNull().default('NOT_REQUIRED'),
  webhook_attempts: integer('webhook_attempts').notNull().default(0),
  webhook_lock_until: integer('webhook_lock_until').notNull().default(0),
  processing_until: integer('processing_until').notNull().default(0),
  created_at: text('created_at').notNull(), updated_at: text('updated_at').notNull(),
}, table => [index('leads_status_idx').on(table.status)]);

export const audit = sqliteTable('audit', {
  id: integer('id').primaryKey({autoIncrement: true}),
  lead_id: text('lead_id').notNull().references(() => leads.id),
  step: text('step').notNull(), details: text('details').notNull(), at: text('at').notNull(),
}, table => [index('audit_lead_idx').on(table.lead_id)]);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(), value: text('value').notNull(),
});

export const batches = sqliteTable('batches', {
  id: text('id').primaryKey(), filename: text('filename').notNull(), created_at: text('created_at').notNull(),
});

export const batchRows = sqliteTable('batch_rows', {
  id: text('id').primaryKey(), batch_id: text('batch_id').notNull().references(() => batches.id),
  row_number: integer('row_number').notNull(), payload: text('payload').notNull(),
  state: text('state').notNull(), lead_id: text('lead_id'), error: text('error'),
  lock_until: integer('lock_until').notNull().default(0),
}, table => [index('batch_rows_batch_idx').on(table.batch_id), uniqueIndex('batch_row_unique').on(table.batch_id, table.row_number)]);

export const rateSlots = sqliteTable('rate_slots', {
  key: text('key').primaryKey(), next_at: integer('next_at').notNull(),
});
