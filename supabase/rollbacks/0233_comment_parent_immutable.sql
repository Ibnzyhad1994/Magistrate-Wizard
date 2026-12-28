-- ============================================================================
-- Rollback for 0233_comment_parent_immutable.sql. NOT a migration:
-- nothing applies this file by itself. Run it by hand, as postgres, in one
-- transaction:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -1 -f supabase/rollbacks/0233_comment_parent_immutable.sql
--
-- Removes the trigger and the function 0233 added. It changes no rows.
--
-- Protection LOST:
--   * an author can again move their own comment to a bench note or case they
--     cannot open, where that parent's readers see it (against ADR 0004);
--   * an administrator can again move a case comment to another case or put
--     another person's name on it, and so can the service role.
-- Live front end: not affected. It never writes comments.
--
-- Order: 0233 to 0236 do not depend on each other, so this file can be run
-- alone or with the other three in any order. Do not run it once a later
-- migration has redefined anything below: it would undo that change too.
--
-- After: the migration history still lists 0233 as applied, so no release
-- applies it again. To have the next release apply it again, mark it:
--   supabase migration repair --status reverted 0233
-- That works only if no later migration is still listed as applied. If one
-- is, bring the change back in a new migration instead.
-- ============================================================================

drop trigger comments_guard_trigger on public.comments;

drop function public.comments_guard();
