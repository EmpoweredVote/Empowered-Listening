import { describe, it, expect } from 'vitest';
import { DELETED_MEMBER_LABEL } from './deleted-member';
import { deletedMemberMigration } from '@/test/deleted-member-migration';

/**
 * The migration, read from source, so CI pins it without a database. The
 * executed half is `deleted-member-sql.int.test.ts`.
 *
 * The label is the one the live privacy page promises (ev-accounts #1791):
 * debate records stay, "shown as Deleted member".
 */
describe('deleted-member migration (read from source)', () => {
  const { sql } = deletedMemberMigration();
  const flat = sql.replace(/\s+/g, ' ');

  it('uses the label the privacy page promises', () => {
    expect(DELETED_MEMBER_LABEL).toBe('Deleted member');
    expect(sql).toContain(`'${DELETED_MEMBER_LABEL}'`);
  });

  it('adds the marker column to debate_speakers', () => {
    expect(flat).toMatch(/ALTER TABLE listening\.debate_speakers ADD COLUMN IF NOT EXISTS account_deleted_at timestamptz/i);
  });

  it('fires before an update of user_id on debate_speakers, row by row', () => {
    expect(flat).toMatch(/BEFORE UPDATE OF user_id ON listening\.debate_speakers FOR EACH ROW/i);
  });

  it('acts only when a set link is emptied, so an unclaimed seat is never renamed', () => {
    expect(flat).toMatch(/OLD\.user_id IS NOT NULL AND NEW\.user_id IS NULL/i);
  });

  it('clears the credentials line as well as the name', () => {
    expect(flat).toMatch(/NEW\.credentials := NULL/i);
  });

  it('pins search_path on the trigger function', () => {
    expect(flat).toMatch(/SET search_path = ''/i);
  });
});
