import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createDebate } from '@/lib/debate/create';
import { requireConnectedTier, TierError } from '@/lib/auth/connected';
import { requireModeratorFromRequest, ModeratorGateError } from '@/lib/auth/require-moderator';
import { scheduledStartSchema } from '@/lib/moderator/schedule';
import { listPublicDebates } from '@/lib/debate/public-list';

// Required: this route reaches pg — directly and now also through the
// moderator gate, which reads the role from public.user_roles. Without it the
// route can be built for the edge runtime, where pg's native bindings fail.
export const runtime = 'nodejs';


const bodySchema = z.object({
  topic: z.string().trim().min(3).max(200),
  moderatorDisplayName: z.string().trim().min(1).max(80),
  affirmativeName: z.string().trim().min(1).max(80),
  negativeName: z.string().trim().min(1).max(80),
  betweenSegments: z.enum(['none', 'moderator', 'prep']).optional(),
  /** A debate scheduled for later. Omitted for an instant debate, which starts now. */
  scheduledStart: scheduledStartSchema.optional(),
  /**
   * A two-person debate: the creator chairs AND speaks for this side.
   *
   * One value, never a set, so no request can ask for both sides — the schema
   * is the guard, and `lib/debate/create.ts` has no check of its own to drift
   * away from it. Anything other than these two strings is a 400 with the
   * field named, like every other invalid input here.
   */
  moderatorSide: z.enum(['affirmative', 'negative']).optional(),
});


/**
 * GET /api/debates — the public list, for the landing page.
 *
 * No auth, deliberately: watching is open, and `/debates/[debateId]` is
 * already anonymous. See `lib/debate/public-list.ts` for what is deliberately
 * not in the response.
 */
export async function GET() {
  try {
    return NextResponse.json({ debates: await listPublicDebates() });
  } catch (err) {
    console.error('[debates] public list failed:', err);
    return NextResponse.json({ error: 'Could not load debates' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  let moderatorUserId: string;
  try {
    moderatorUserId = await requireModeratorFromRequest(req);
  } catch (err) {
    if (err instanceof ModeratorGateError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    // Everything that is NOT a ModeratorGateError comes out of verifyToken, and
    // every one of those used to arrive here as a bare "Auth failed" with
    // nothing written to the log: unknown issuer, a WorkOS token with no
    // external_id or role=authenticated, an unreachable JWKS endpoint, an
    // expired signature.  That left a moderator staring at three words with no
    // way to tell a missing env var from a bad token.  WORKOS_ISSUER and
    // WORKOS_JWKS_URL are deliberately outside the fail-fast env schema, so a
    // typo in either surfaces exactly here and nowhere else.
    console.error('[debates] token verification failed:', err);
    return NextResponse.json(
      { error: 'Auth failed', reason: err instanceof Error ? err.message : String(err) },
      { status: 401 },
    );
  }

  const rawBody = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid input', issues: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  // A chair who takes a side is seated as a debater here, without going
  // through the seat claim in POST /token, so the same rule applies: debating
  // needs a Connected account (decided 2026-12-16, #154).
  if (parsed.data.moderatorSide !== undefined) {
    const authHeader = req.headers.get('authorization') ?? '';
    try {
      await requireConnectedTier(authHeader.replace(/^Bearer /, ''));
    } catch (err) {
      if (err instanceof TierError && err.code === 'INFORM_TIER') {
        return NextResponse.json({ error: 'A Connected account is needed to debate' }, { status: 403 });
      }
      if (err instanceof TierError) {
        return NextResponse.json({ error: err.message }, { status: 403 });
      }
      console.error('[POST /api/debates] tier check failed:', err);
      return NextResponse.json({ error: 'Could not check your account. Try again.' }, { status: 503 });
    }
  }

  try {
    const result = await createDebate({
      topic: parsed.data.topic,
      moderatorUserId,
      moderatorDisplayName: parsed.data.moderatorDisplayName,
      affirmativeName: parsed.data.affirmativeName,
      negativeName: parsed.data.negativeName,
      betweenSegments: parsed.data.betweenSegments,
      scheduledStart: parsed.data.scheduledStart,
      moderatorSide: parsed.data.moderatorSide,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[POST /api/debates]', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
