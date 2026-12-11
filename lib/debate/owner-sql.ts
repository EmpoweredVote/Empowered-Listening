/**
 * The two ownership checks that read a link an account deletion can empty
 * (ev-accounts CA_0463). Kept here rather than inline in their routes so
 * `deleted-member-sql.int.test.ts` can run them against a real database:
 * a Next route file may export only its handlers.
 *
 * Both compare with a plain `=`, so an emptied link matches nobody: a debate
 * whose creator deleted their account has no share links, and a debate whose
 * moderator deleted their account has no moderator transcript view. That is
 * the intended answer. Never widen either to `IS NOT DISTINCT FROM` or a
 * `COALESCE`, which would hand the debate to the wrong person.
 */

/**
 * Share links: `$1` debate id, `$2` caller. Rows only for the debate's creator.
 *
 * `claimed` and `mine` are derived booleans on purpose — the route must never
 * hand back `user_id` itself, for the same reason it guards the seat ids.
 */
export const SHARE_LINKS_SQL = `SELECT ds.id, ds.role, ds.display_name,
            (ds.user_id IS NOT NULL) AS claimed,
            -- Which of these seats are the asking moderator's own. A derived
            -- boolean and never the account id, the same rule as claimed.
            (ds.user_id = $2) AS mine,
            d.topic, d.status, d.scheduled_start
       FROM listening.debate_speakers ds
       JOIN listening.debates d ON d.id = ds.debate_id
      WHERE ds.debate_id = $1 AND d.created_by = $2
      ORDER BY ds.role`;

/**
 * Moderator transcript gate: `$1` debate id, `$2` caller. One row only when
 * the caller holds this debate's moderator seat.
 */
export const MODERATOR_TRANSCRIPT_GATE_SQL = `SELECT d.status,
            (SELECT ds2.display_name
               FROM listening.debate_speakers ds2
              WHERE ds2.debate_id = d.id AND ds2.role = 'moderator'
              LIMIT 1) AS moderator_name
       FROM listening.debates d
      WHERE d.id = $1
        AND EXISTS (
          SELECT 1
            FROM listening.debate_speakers ds
           WHERE ds.debate_id = d.id
             AND ds.user_id = $2
             AND ds.role = 'moderator'
        )`;
