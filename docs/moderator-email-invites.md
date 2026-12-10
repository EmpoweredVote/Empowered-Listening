# Moderator email invites: what is built, what is missing

Status as of 2026-12-08. The moderator flow (Run a debate → sign in → Moderator dashboard → setup form →
Lobby) is built. **Emailing speakers is designed but not switched on**, because two things it
needs do not exist yet. Until they do, the live form asks for names only, and the
lobby says "Email invites aren't set up yet" and offers **Copy private link** for each speaker.

## What works today, with nothing new configured

| Piece | Where |
|---|---|
| **Run a debate** on the homepage opens the dashboard at `/moderator`; the gate signs a visitor in and brings them back to the exact page they asked for | `app/page.tsx`, `components/auth/ModeratorGate.tsx` |
| Signed in without the role: short explanation and **Watch a debate** | `ModeratorGate.tsx` |
| Dashboard: **Schedule a debate** / **Start an instant debate**, the live or next debate featured, My debates with Upcoming / Live / Past | `app/moderator/page.tsx`, `components/moderator/DashboardView.tsx` |
| Setup form (`?when=scheduled` or `instant`): scheduled returns to the dashboard, instant opens the lobby | `app/moderator/new/*` |
| Lobby: statement, status, **Joined** per speaker (seat claimed), **Copy private link**, **Start debate** / **Return to debate** / **View summary** | `app/moderator/[debateId]/*`, `components/moderator/LobbyView.tsx` |
| The dashboard's list loads from the moderator's saved debates | `GET /api/moderator/debates` |
| The old share screen redirects to the lobby | `app/moderator/[debateId]/share/page.tsx` |

"Joined" means the speaker opened their link and claimed the seat (`debate_speakers.user_id`
set). It is not live presence in the room; that would need LiveKit presence.

## Missing piece 1: an email provider

There is no email service in this app: no dependency, no key, no sending code.

- Choose a provider (for example Resend, Postmark or SES).
- Verify a sending domain on `empowered.vote` (SPF/DKIM DNS records).
- Add its key as an env var, e.g. `EMAIL_API_KEY`, plus `EMAIL_FROM`. Set values in the
  Render dashboard and add the names to `ev-infra/render.yaml` with `sync: false`.
- Add the provider's API origin to the CSP lists only if the browser calls it; sending
  should be server-side, so it should not.

## Missing piece 2: somewhere to keep invitations

`listening.debate_speakers` has no email column, and invite status has to survive a
refresh. Suggested migration (name it after the version the apply assigns, per CLAUDE.md):

```sql
CREATE TABLE IF NOT EXISTS listening.debate_invitations (
  speaker_id uuid PRIMARY KEY REFERENCES listening.debate_speakers(id) ON DELETE CASCADE,
  email text NOT NULL,
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  provider_message_id text,
  failure_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE listening.debate_invitations ENABLE ROW LEVEL SECURITY;
-- No client policies: read and written only by route handlers through getPool().
```

## Then, the wiring

1. `POST /api/debates` accepts `affirmativeEmail` / `negativeEmail`, creates the debate
   exactly as now, then sends both invites **after** the debate commits, so a failed email
   never loses the debate (it is already listed in My debates).
2. Each email names the statement, the moderator and the assigned side, and carries that
   seat's link: `/join/speaker/<debateId>?s=<seatId>`.
3. `POST /api/debates/[debateId]/invites/[side]` re-sends one invite, optionally to a
   corrected address, owner-only like `share-links`. It is refused once the seat is claimed.
4. `share-links` returns each speaker's invite (`email`, `status`, `failure_reason`); the
   lobby maps it onto `InviteState` (`lib/moderator/types.ts`). `GET /api/moderator/debates`
   returns the same as `invites` on each debate, so the dashboard's featured card can show
   **needs attention** and **Retry invite** (wire `onRetryInvite` in `DashboardClient.tsx`).
5. Flip `invites` to `true` in `app/moderator/new/CreateDebateForm.tsx`.

The full design, including **Invite sent**, **Invite failed** and the retry, can be tried
locally at `/preview/moderator` (an address containing "fail" bounces; `?nolive=1`
shows a bounced invite on the featured card).

## Scheduling (added 2026-12-08)

Scheduling and instant debates work today without email:

- `POST /api/debates` takes an optional `scheduledStart` (an ISO instant in the future,
  within a year). An instant debate omits it and starts "now", as before.
- `PATCH /api/debates/[debateId]/schedule` moves a debate that has not started. It is the
  same debate with the same seats, so speaker links keep working. It is owner-only,
  with `status = 'scheduled'` guarded in the UPDATE's own WHERE.
- Cancel uses the existing `POST /api/debates/[debateId]/end` with `{ outcome: 'cancelled' }`.
  The token route already refuses a cancelled debate's links.
- My debates shows **Scheduled** while the start is ahead and **Waiting for speakers** once
  it has passed. Nothing starts on its own: the moderator presses Start in the room.

The emails scheduling needs, once pieces 1 and 2 exist:

- The invitation adds the date, time and time zone. **The chosen time zone is not stored**,
  only the instant. Add `scheduled_time_zone text` to `listening.debates` to word the
  email in the moderator's zone rather than the reader's.
- Reschedule: email both speakers the new time (the route is the place to send it).
- Cancel: email both speakers that it is off.
- The UI copy already switches on this: `emailsSpeakers` in `DashboardView` is `false` today.

Repeated clicks: the create and reschedule buttons lock while a request is in flight. There
is no server-side idempotency key; add one alongside sending, so a retried request after a
network drop cannot send a second set of emails.

## Data this needs from the API

- `GET /api/moderator/debates`: added in this change.
- `GET /api/debates/[debateId]/share-links`: now also returns `topic`, `status` and a
  per-seat `claimed` flag (never the account id).
- Invite status per speaker: **not yet served**; needs pieces 1 and 2.
- Saved replays, for **Watch replay** in My debates: **not yet served**. No debate has
  a replay today, so the button is not shown.
