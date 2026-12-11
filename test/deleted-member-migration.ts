/**
 * The deleted-member migration's SQL, read from source.
 *
 * A migration's filename follows the version the apply assigns (CLAUDE.md), so
 * until it is applied it waits in `supabase/pending/`. The applied tree is
 * searched first and `pending/` is the fallback, so these tests keep passing
 * when the file moves.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = /deleted_member_on_account_delete\.sql$/;

export function deletedMemberMigration(): { file: string; sql: string } {
  for (const dir of ['supabase/migrations', 'supabase/pending']) {
    const abs = path.join(REPO, dir);
    if (!existsSync(abs)) continue;
    const hit = readdirSync(abs).filter((f) => NAME.test(f)).sort().pop();
    if (hit) return { file: path.join(abs, hit), sql: readFileSync(path.join(abs, hit), 'utf8') };
  }
  throw new Error('deleted_member_on_account_delete.sql not found in supabase/migrations or supabase/pending');
}
