// Stands in for: GET /api/debates — not yet served by the API
//
// No route lists debates yet (app/api/debates has POST only). These rows are the
// copy from the landing-page design, shaped like listening.debates. `agenda` has
// no column today; a real response would derive it from LD_SEGMENTS.
// Delete this file once GET /api/debates exists.

export type DebateStatus = 'scheduled' | 'live' | 'completed' | 'cancelled';

export interface DebateListItem {
  /** null: these design rows have no real debate behind them, so they link nowhere. */
  id: string | null;
  title: string;
  status: DebateStatus;
  scheduled_start: string;
  agenda?: string[];
}

export interface DebateListResponse {
  debates: DebateListItem[];
}

export const debatesMock: DebateListResponse = {
  debates: [
    {
      id: null,
      title:
        'Should cities implement congestion pricing to reduce traffic and fund public transportation?',
      status: 'live',
      scheduled_start: '2026-01-02T19:00:00Z',
      agenda: ['Opening Statements', 'Main Arguments', 'Rebuttals'],
    },
    {
      id: null,
      title: 'Housing Policy & Affordability: Balancing Development and Community Needs',
      status: 'scheduled',
      scheduled_start: '2026-01-05T23:00:00Z',
    },
    {
      id: null,
      title: 'Public Transit Funding: Federal vs. Local Investment Strategies',
      status: 'scheduled',
      scheduled_start: '2026-01-08T20:00:00Z',
    },
    {
      id: null,
      title: 'Climate Policy & Economic Growth: Finding Common Ground',
      status: 'completed',
      scheduled_start: '2025-12-28T19:00:00Z',
    },
    {
      id: null,
      title: 'Education Funding: Property Taxes vs. State Revenue',
      status: 'completed',
      scheduled_start: '2025-12-22T19:00:00Z',
    },
    {
      id: null,
      title: 'Healthcare Access in Rural Communities',
      status: 'completed',
      scheduled_start: '2025-12-18T19:00:00Z',
    },
  ],
};

/** The one place the landing page gets debates from. Swap the body for a fetch when the route exists. */
export async function listDebates(): Promise<DebateListResponse> {
  return debatesMock;
}
