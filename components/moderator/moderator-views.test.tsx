// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CreateDebateView } from './CreateDebateView';
import { LobbyView, type LobbySpeaker } from './LobbyView';
import { DashboardView } from './DashboardView';
import { MODERATOR_ROUTES, type ModeratorDebateSummary } from '@/lib/moderator/types';

let container: HTMLDivElement;
let root: Root;

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(node));
  return container;
}

function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submit(el: HTMLElement) {
  await act(async () => {
    el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

const field = (el: HTMLElement, name: string) =>
  el.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('CreateDebateView', () => {
  const pick = (el: HTMLElement, name: string, value: string) =>
    act(() => el.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!.click());
  function chooseZone(el: HTMLElement, zone: string) {
    const select = el.querySelector<HTMLSelectElement>('select[name="timeZone"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, zone);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  async function filled(onSubmit = vi.fn(async () => null as string | null)) {
    const el = await render(<CreateDebateView invites onSubmit={onSubmit} />);
    type(field(el, 'topic'), 'A statement worth debating');
    type(field(el, 'affirmativeName'), 'Aff');
    type(field(el, 'negativeName'), 'Neg');
    type(field(el, 'affirmativeEmail'), 'aff@example.com');
    type(field(el, 'negativeEmail'), 'neg@example.com');
    return { el, onSubmit };
  }

  it('asks for emails only when invites are on', async () => {
    const el = await render(<CreateDebateView invites={false} onSubmit={vi.fn()} />);
    expect(el.textContent).not.toContain('Moderating as');
    expect(field(el, 'affirmativeEmail')).toBeNull();
    expect(el.textContent).toContain('Schedule debate');
    expect(el.textContent).not.toContain('send invites');
  });

  it('flags the same email for both speakers and does not submit', async () => {
    const { el, onSubmit } = await filled();
    pick(el, 'when', 'instant');
    type(field(el, 'negativeEmail'), 'AFF@example.com ');
    await submit(el);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Each speaker needs their own address');
  });

  it('flags a malformed email and a missing statement', async () => {
    const { el, onSubmit } = await filled();
    type(field(el, 'topic'), '');
    type(field(el, 'affirmativeEmail'), 'not-an-email');
    await submit(el);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Write the statement');
    expect(el.textContent).toContain('doesn’t look right');
  });

  it('defaults to scheduling, with the date, time and zone showing', async () => {
    const el = await render(<CreateDebateView invites onSubmit={vi.fn()} />);
    expect(el.querySelector<HTMLInputElement>('input[name="when"][value="scheduled"]')!.checked).toBe(true);
    expect(field(el, 'date')).not.toBeNull();
    expect(field(el, 'time')).not.toBeNull();
    expect(el.querySelector('select[name="timeZone"]')).not.toBeNull();
    expect(el.textContent).toContain('Schedule debate & send invites');
  });

  it('needs a date and time to schedule, and refuses one in the past', async () => {
    const { el, onSubmit } = await filled();
    await submit(el);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Choose a date.');

    type(field(el, 'date'), '2020-01-01');
    type(field(el, 'time'), '10:00');
    await submit(el);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(el.textContent).toContain('already passed');
  });

  it('submits a scheduled debate as one instant in the chosen zone', async () => {
    const { el, onSubmit } = await filled();
    type(field(el, 'affirmativeName'), '  Aff  ');
    chooseZone(el, 'America/New_York');
    type(field(el, 'date'), '2030-12-09');
    type(field(el, 'time'), '15:30');
    await submit(el);
    expect(onSubmit).toHaveBeenCalledWith({
      topic: 'A statement worth debating',
      affirmativeName: 'Aff',
      negativeName: 'Neg',
      affirmativeEmail: 'aff@example.com',
      negativeEmail: 'neg@example.com',
      betweenSegments: 'prep',
      when: 'scheduled',
      timeZone: 'America/New_York',
      scheduledStart: '2030-12-09T20:30:00.000Z',
    });
  });

  it('an instant debate needs no time, and keeps what was typed when switching', async () => {
    const { el, onSubmit } = await filled();
    type(field(el, 'date'), '2030-12-09');
    pick(el, 'when', 'instant');
    expect(field(el, 'date')).toBeNull();
    expect(el.textContent).toContain('Create debate & open lobby');
    pick(el, 'when', 'scheduled');
    expect(field(el, 'date').value).toBe('2030-12-09');
    expect(field(el, 'topic').value).toBe('A statement worth debating');

    pick(el, 'when', 'instant');
    await submit(el);
    const sent = (onSubmit.mock.calls as unknown as [Record<string, unknown>][])[0][0];
    expect(sent.when).toBe('instant');
    expect(sent).not.toHaveProperty('scheduledStart');
  });

  it('keeps every value when the server refuses, and says why', async () => {
    const { el } = await filled(vi.fn(async () => 'Something went wrong'));
    pick(el, 'when', 'instant');
    await submit(el);
    expect(el.textContent).toContain('Something went wrong');
    expect(field(el, 'topic').value).toBe('A statement worth debating');
    expect(field(el, 'negativeEmail').value).toBe('neg@example.com');
  });
});

describe('LobbyView', () => {
  const speakers = (over: Partial<LobbySpeaker>[] = []): LobbySpeaker[] => [
    { side: 'affirmative', name: 'Aff', url: 'https://x/join/speaker/d?s=aff-seat', joined: false, invite: { kind: 'not-set-up' }, ...over[0] },
    { side: 'negative', name: 'Neg', url: 'https://x/join/speaker/d?s=neg-seat', joined: false, invite: { kind: 'not-set-up' }, ...over[1] },
  ];

  it('says plainly when email invites are not set up, and offers each link to copy', async () => {
    const el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="scheduled" speakers={speakers()} moderatorUrl="https://x/join/moderator/d?s=mod" routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    expect(el.textContent).toContain('Email invites aren');
    expect(el.querySelectorAll('button[data-copy="speaker"]').length).toBe(2);
    expect(el.textContent).toContain('Waiting for Aff and Neg');
  });

  it('never offers the moderator link for copying, only as the way in', async () => {
    const el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="scheduled" speakers={speakers()} moderatorUrl="https://x/join/moderator/d?s=mod" observerUrl="https://x/debates/d" routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    const start = [...el.querySelectorAll('a')].find((a) => a.textContent === 'Enter Debate Room')!;
    expect(start.getAttribute('href')).toBe('https://x/join/moderator/d?s=mod');
    expect(el.textContent).not.toContain('s=mod');
    // The share button exists now, so say the part that matters: no copy
    // control anywhere on this screen hands out the moderator's seat.
    const copiers = [...el.querySelectorAll('button[data-copy]')];
    expect(copiers.length).toBeGreaterThan(0);
    for (const b of copiers) expect(b.getAttribute('aria-label')).not.toMatch(/moderator/i);
  });

  it('calls the way in Enter Debate Room, because opening the room starts nothing', async () => {
    const el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="scheduled" speakers={speakers()} moderatorUrl="https://x/join/moderator/d?s=mod" routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    const start = [...el.querySelectorAll('a')].find((a) => a.textContent === 'Enter Debate Room');
    expect(start).toBeTruthy();
    expect(start!.getAttribute('href')).toBe('https://x/join/moderator/d?s=mod');
    expect(el.textContent).not.toContain('Start debate');
  });

  it('offers the observer link to share, and it carries no seat token', async () => {
    const el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="scheduled" speakers={speakers()} moderatorUrl="https://x/join/moderator/d?s=mod" observerUrl="https://x/debates/d" routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    const share = el.querySelector<HTMLButtonElement>('button[data-copy="observer"]');
    expect(share).toBeTruthy();
    expect(share!.getAttribute('aria-label')).toMatch(/observ/i);
    // The whole point of the observer link: it is the anonymous page, never a seat.
    expect(el.textContent).not.toContain('s=mod');
    expect(el.textContent).not.toContain('s=aff-seat');
  });

  it('offers no observer link when there is not one yet', async () => {
    const el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="scheduled" speakers={speakers()} moderatorUrl="m" observerUrl={null} routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    expect(el.querySelector('button[data-copy="observer"]')).toBeNull();
  });

  it('shows Joined and drops the copy button once a speaker has taken their seat', async () => {
    const el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="scheduled" speakers={speakers([{ joined: true }])} moderatorUrl="m" routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    expect(el.textContent).toContain('Joined');
    expect(el.querySelectorAll('button[data-copy="speaker"]').length).toBe(1);
    expect(el.textContent).toContain('Waiting for Neg');
  });

  it('lets a failed invite be retried to a corrected address', async () => {
    const onRetryInvite = vi.fn();
    const el = await render(
      <LobbyView
        topic="T"
        scheduledStart="2020-01-01T00:00:00.000Z"
        status="scheduled"
        speakers={speakers([{}, { invite: { kind: 'failed', email: 'bad@x.com', reason: 'Bounced.' } }])}
        moderatorUrl="m"
        routes={MODERATOR_ROUTES}
        summaryHref="/debates/d"
        onRetryInvite={onRetryInvite}
      />,
    );
    const input = el.querySelector<HTMLInputElement>('form input[type="email"]')!;
    expect(input.value).toBe('bad@x.com');
    type(input, 'good@x.com');
    await act(async () => {
      input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onRetryInvite).toHaveBeenCalledWith('negative', 'good@x.com');
  });

  it('offers Return to debate when live and View summary when finished', async () => {
    let el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="live" speakers={speakers()} moderatorUrl="m" routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    expect(el.textContent).toContain('Return to debate');
    await act(async () => root.unmount());
    container.remove();

    el = await render(
      <LobbyView topic="T" scheduledStart="2020-01-01T00:00:00.000Z" status="completed" speakers={speakers()} moderatorUrl="m" routes={MODERATOR_ROUTES} summaryHref="/debates/d" />,
    );
    const summary = [...el.querySelectorAll('a')].find((a) => a.textContent === 'View summary')!;
    expect(summary.getAttribute('href')).toBe('/debates/d');
  });
});

describe('DashboardView', () => {
  const HOUR = 60 * 60 * 1000;
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const debate = (
    id: string,
    status: ModeratorDebateSummary['status'],
    scheduledStart = at(-HOUR),
    over: Partial<ModeratorDebateSummary> = {},
  ): ModeratorDebateSummary => ({
    id,
    topic: `Topic ${id}`,
    status,
    createdAt: '2026-12-01T10:00:00.000Z',
    scheduledStart,
    moderatorSeatId: 'seat',
    affirmative: { name: 'Aff', joined: true },
    negative: { name: 'Neg', joined: false },
    ...over,
  });
  const props = () => ({
    routes: MODERATOR_ROUTES,
    roomHref: (id: string, seat: string) => `/join/moderator/${id}?s=${seat}`,
    summaryHref: (id: string) => `/debates/${id}`,
    onReschedule: vi.fn(async () => null),
    onCancel: vi.fn(async () => null as string | null),
    onRetryInvite: vi.fn(),
    emailsSpeakers: false,
  });
  const links = (el: HTMLElement, text: string) => [...el.querySelectorAll('a')].filter((a) => a.textContent?.trim() === text);
  const button = (el: HTMLElement, text: string) =>
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text))!;
  const tab = (el: HTMLElement, name: string) =>
    act(() => [...el.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.startsWith(name))!.dispatchEvent(new MouseEvent('click', { bubbles: true })));

  it('opens the setup form on either option from the top, once', async () => {
    const el = await render(<DashboardView debates={[]} {...props()} />);
    expect(links(el, 'Schedule a debate').map((a) => a.getAttribute('href'))).toEqual(['/moderator/new?when=scheduled']);
    expect(links(el, 'Start an instant debate').map((a) => a.getAttribute('href'))).toEqual(['/moderator/new?when=instant']);
    expect(el.textContent).toContain('Your debates will appear here. Schedule your first debate or open an instant lobby.');
  });

  it('features a live debate first, with Return to debate', async () => {
    const el = await render(
      <DashboardView debates={[debate('soon', 'scheduled', at(HOUR)), debate('now', 'live')]} {...props()} />,
    );
    const featured = el.querySelector('section')!;
    expect(featured.textContent).toContain('Live now');
    expect(featured.textContent).toContain('Topic now');
    expect(links(featured, 'Return to debate')[0].getAttribute('href')).toBe('/join/moderator/now?s=seat');
  });

  it('otherwise features the next scheduled debate, and lists Upcoming nearest first', async () => {
    const el = await render(
      <DashboardView
        debates={[debate('later', 'scheduled', at(48 * HOUR)), debate('soon', 'scheduled', at(2 * HOUR)), debate('old', 'completed')]}
        {...props()}
      />,
    );
    const featured = el.querySelector('section')!;
    expect(featured.textContent).toContain('Up next');
    expect(featured.textContent).toContain('Topic soon');
    expect(links(featured, 'Open lobby')[0].getAttribute('href')).toBe('/moderator/soon');
    const rows = [...el.querySelectorAll('li')].map((li) => li.textContent);
    expect(rows[0]).toContain('Topic soon');
    expect(rows[1]).toContain('Topic later');
    expect(rows.join()).not.toContain('Topic old');

    tab(el, 'Past');
    expect(links(el, 'View summary')[0].getAttribute('href')).toBe('/debates/old');
  });

  it('names the speaker whose invite bounced and retries from the card', async () => {
    const p = props();
    const el = await render(
      <DashboardView
        debates={[
          debate('soon', 'scheduled', at(HOUR), {
            invites: { negative: { kind: 'failed', email: 'neg@exmaple.com', reason: 'No such address.' } },
          }),
        ]}
        {...p}
      />,
    );
    expect(el.textContent).toContain('Neg needs attention.');
    const input = el.querySelector<HTMLInputElement>('section input[type="email"]')!;
    type(input, 'neg@example.com');
    await act(async () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(p.onRetryInvite).toHaveBeenCalledWith('soon', 'negative', 'neg@example.com');
  });

  it('keeps Reschedule and Cancel in a menu, and asks before cancelling', async () => {
    const p = props();
    const el = await render(<DashboardView debates={[debate('soon', 'scheduled', at(HOUR))]} {...p} />);
    expect(el.textContent).not.toContain('Reschedule');
    act(() => el.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click());
    expect(el.querySelector('[role="menu"]')!.textContent).toContain('Reschedule');
    act(() => [...el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === 'Cancel debate')!.click());
    expect(p.onCancel).not.toHaveBeenCalled();
    expect(el.querySelector('[role="alertdialog"]')!.textContent).toContain('Cancel this debate?');
    await act(async () => button(el.querySelector('[role="alertdialog"]')!, 'Cancel debate').click());
    expect(p.onCancel).toHaveBeenCalledWith('soon');
  });

  it('confirms a debate just scheduled', async () => {
    const el = await render(
      <DashboardView debates={[debate('new', 'scheduled', at(HOUR))]} justScheduledId="new" {...props()} />,
    );
    expect(el.querySelector('[role="status"]')!.textContent).toContain('Debate scheduled');
  });
});
