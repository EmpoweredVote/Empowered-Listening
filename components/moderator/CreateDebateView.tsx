'use client';

import { useMemo, useState, useSyncExternalStore } from 'react';
import { LD_PREP_TIME_SECONDS, type BetweenSegments } from '@/lib/debate/segments';
import { BTN_PRIMARY, MOD_CARD } from './ModeratorFrame';
import { instantToZoned, timeZones, zoneLabel, zonedToInstant } from '@/lib/moderator/time';
import { useLocalZone } from '@/lib/moderator/use-clock';

// The "Create a debate" form, presentational only. The real page
// (app/moderator/new/CreateDebateForm.tsx) and the local preview
// (app/preview/moderator/page.dev.tsx) both render this, so what is reviewed in
// the preview is what ships. All the network work lives in the caller's onSubmit.
//
// `invites` turns on the email fields. It is off on the real page until email
// sending exists (docs/moderator-email-invites.md), so the live form never asks
// for an address it cannot send to.

export type When = 'scheduled' | 'instant';

/** What the form hands its caller. */
export interface CreateDebateValues {
  topic: string;
  affirmativeName: string;
  negativeName: string;
  /** Only when `invites` is on. */
  affirmativeEmail?: string;
  negativeEmail?: string;
  betweenSegments: BetweenSegments;
  when: When;
  /** ISO instant, for a debate scheduled for later. Absent for an instant debate. */
  scheduledStart?: string;
  /** The zone the moderator chose, for showing the time back to them. */
  timeZone: string;
  /**
   * The side the moderator will also speak for — a two-person debate.
   * Absent when they are only chairing, which is most of the time.
   */
  moderatorSide?: 'affirmative' | 'negative';
}


/** What the form holds while it is being filled in. */
interface FormState {
  topic: string;
  affirmativeName: string;
  negativeName: string;
  affirmativeEmail: string;
  negativeEmail: string;
  betweenSegments: BetweenSegments;
  when: When;
  date: string;
  time: string;
  /** Null until the moderator picks one: the browser's own zone applies. */
  timeZone: string | null;
  /** Null while they are only chairing. */
  moderatorSide: 'affirmative' | 'negative' | null;
}


type Field = 'topic' | 'affirmativeName' | 'negativeName' | 'affirmativeEmail' | 'negativeEmail' | 'date' | 'time';
type Errors = Partial<Record<Field, string>>;

interface Props {
  /** Which option starts selected: the dashboard's two buttons open the form on one each. */
  initialWhen?: When;
  /** Ask for each speaker's email and send them their link. */
  invites: boolean;
  /**
   * The moderator's own display name, for the side they take when they debate
   * as well as chair. It is the name the audience sees on their tile and
   * against every line of their transcript, so it is shown back to them rather
   * than typed again — and it is not a field, because it is not theirs to edit
   * here.
   */
  moderatorName?: string;
  /** Resolves to an error message to show, or null on success (the caller navigates). */
  onSubmit: (values: CreateDebateValues) => Promise<string | null>;
}


const TOPIC_MIN = 3;
const TOPIC_MAX = 200;
const NAME_MAX = 80;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PREP_MIN = LD_PREP_TIME_SECONDS / 60;

// Prep first: it is the default and the one most sittings want.
const GAP_OPTIONS: { value: BetweenSegments; title: string; body: string }[] = [
  {
    value: 'prep',
    title: 'Prep time',
    body: `The next speaker can take prep time from their own ${PREP_MIN}-minute pool before their segment.`,
  },
  {
    value: 'moderator',
    title: 'You decide',
    body: 'The next segment waits until you press Start, however long that takes.',
  },
  {
    value: 'none',
    title: 'Back to back',
    body: 'Each segment starts the moment the last one ends. You can still start one yourself.',
  },
];

const LABEL = 'block text-sm font-semibold text-gray-900 dark:text-gray-100';
const INPUT_BASE =
  'mt-1.5 w-full rounded-lg border bg-white px-4 py-2.5 text-base text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 dark:bg-gray-950 dark:text-gray-100 dark:placeholder:text-gray-500';
const INPUT_OK =
  'border-gray-300 focus:border-brand focus:ring-brand/30 dark:border-gray-700 dark:focus:border-brand-light dark:focus:ring-brand-light/30';
const INPUT_BAD = 'border-red-500 focus:border-red-500 focus:ring-red-500/30 dark:border-red-400';

const WHEN_OPTIONS: { value: When; title: string; body: string }[] = [
  { value: 'scheduled', title: 'Schedule for later', body: 'Choose a date and time and invite your speakers.' },
  { value: 'instant', title: 'Start an instant debate', body: 'Invite your speakers and open the lobby now.' },
];

// Today's date is read without a hydration mismatch: empty on the server.
const noSubscribe = () => () => {};

function validate(v: FormState, invites: boolean, timeZone: string, nowMs: number): Errors {
  const e: Errors = {};
  const topic = v.topic.trim();
  if (topic.length < TOPIC_MIN) e.topic = 'Write the statement the speakers will debate.';
  // The side the moderator takes needs neither a name nor an invitation: the
  // name is theirs and the server writes it, and nobody has to be sent a link
  // to a seat they are already sitting in.
  const needsAff = v.moderatorSide !== 'affirmative';
  const needsNeg = v.moderatorSide !== 'negative';
  if (needsAff && !v.affirmativeName.trim()) e.affirmativeName = "Enter the affirmative speaker's name.";
  if (needsNeg && !v.negativeName.trim()) e.negativeName = "Enter the negative speaker's name.";
  if (invites) {
    const a = (v.affirmativeEmail ?? '').trim().toLowerCase();
    const n = (v.negativeEmail ?? '').trim().toLowerCase();
    if (needsAff && !EMAIL_RE.test(a)) e.affirmativeEmail = a ? 'That email address doesn’t look right.' : 'Enter an email address.';
    if (needsNeg && !EMAIL_RE.test(n)) e.negativeEmail = n ? 'That email address doesn’t look right.' : 'Enter an email address.';
    // One person cannot take both sides: each link claims its seat for good.
    if (needsAff && needsNeg && !e.affirmativeEmail && !e.negativeEmail && a === n) {
      e.negativeEmail = 'Both speakers have the same email. Each speaker needs their own address.';
    }
  }

  if (v.when === 'scheduled') {
    if (!v.date) e.date = 'Choose a date.';
    if (!v.time) e.time = 'Choose a start time.';
    if (v.date && v.time) {
      const at = zonedToInstant(v.date, v.time, timeZone);
      if (!at) e.date = 'That date doesn’t look right.';
      else if (at.getTime() <= nowMs) e.time = 'That time has already passed. Choose a time in the future.';
    }
  }
  return e;
}

export function CreateDebateView({
  invites,
  onSubmit,
  initialWhen = 'scheduled',
  moderatorName = 'You',
}: Props) {
  const [values, setValues] = useState<FormState>({
    topic: '',
    affirmativeName: '',
    negativeName: '',
    affirmativeEmail: '',
    negativeEmail: '',
    betweenSegments: 'prep',
    when: initialWhen,
    date: '',
    time: '',
    timeZone: null,
    moderatorSide: null,
  });

  const localZone = useLocalZone();
  const zone = values.timeZone ?? localZone;
  // Today in the chosen zone, so the date picker greys out the past.
  const today = useSyncExternalStore(noSubscribe, () => instantToZoned(new Date(), zone).date, () => '');
  const zoneOptions = useMemo(() => timeZones(zone).map((z) => ({ value: z, label: zoneLabel(z) })), [zone]);
  const [errors, setErrors] = useState<Errors>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    // Clear a field's message as soon as it is being fixed.
    if (key in errors) setErrors(({ [key as Field]: _, ...rest }) => rest);
  };

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const found = validate(values, invites, zone, Date.now());
    setErrors(found);
    if (Object.keys(found).length > 0) {
      // Take the moderator to the first thing that needs fixing.
      const first = Object.keys(found)[0];
      e.currentTarget.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }

    setSubmitting(true);
    setError(null);
    const trimmed: CreateDebateValues = {
      topic: values.topic.trim(),
      affirmativeName: values.affirmativeName.trim(),
      negativeName: values.negativeName.trim(),
      betweenSegments: values.betweenSegments,
      when: values.when,
      timeZone: zone,
      ...(values.when === 'scheduled' && {
        scheduledStart: zonedToInstant(values.date, values.time, zone)!.toISOString(),
      }),
      ...(invites && {
        affirmativeEmail: values.affirmativeEmail.trim(),
        negativeEmail: values.negativeEmail.trim(),
      }),
      // Omitted rather than sent as null: the API takes an optional enum, and
      // an ordinary three-person debate should not mention it at all.
      ...(values.moderatorSide ? { moderatorSide: values.moderatorSide } : {}),
    };

    const message = await onSubmit(trimmed);
    // On success the caller navigates away; stay disabled so it cannot
    // double-submit. On failure every value typed is still in the form.
    if (message) {
      setError(message);
      setSubmitting(false);
    }
  }

  const input = (f: Field) => `${INPUT_BASE} ${errors[f] ? INPUT_BAD : INPUT_OK}`;

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      {/* When: scheduling first and larger, an instant debate the alternative.
          Switching keeps everything typed: one form, one state. */}
      <fieldset>
        <legend className="text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">
          When do you want to hold this debate?
        </legend>
        <div className="mt-3 grid gap-4 md:grid-cols-[3fr_2fr]">
          {WHEN_OPTIONS.map((o) => {
            const checked = values.when === o.value;
            return (
              <label
                key={o.value}
                className={`relative flex cursor-pointer items-start gap-4 rounded-2xl border-2 bg-white p-5 transition-colors dark:bg-gray-900 ${
                  checked
                    ? 'border-brand dark:border-brand-light'
                    : 'border-gray-200/80 hover:border-gray-300 dark:border-gray-800 dark:hover:border-gray-700'
                }`}
              >
                <input
                  type="radio"
                  name="when"
                  value={o.value}
                  checked={checked}
                  onChange={() => set('when', o.value)}
                  className="peer sr-only"
                />
                <span
                  aria-hidden
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                    checked
                      ? 'bg-brand text-white dark:bg-brand-light dark:text-gray-950'
                      : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300'
                  }`}
                >
                  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={1.8}>
                    {o.value === 'scheduled' ? (
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8 3v3m8-3v3M4 9h16M5 5h14a1 1 0 011 1v13a1 1 0 01-1 1H5a1 1 0 01-1-1V6a1 1 0 011-1zm7 7v3l2 1" />
                    ) : (
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 3L5 14h6l-1 7 8-11h-6l1-7z" />
                    )}
                  </svg>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-semibold text-gray-900 dark:text-gray-100">{o.title}</span>
                  <span className="mt-0.5 block text-sm text-gray-600 dark:text-gray-400">{o.body}</span>
                </span>
                <span
                  aria-hidden
                  className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                    checked ? 'border-brand dark:border-brand-light' : 'border-gray-300 dark:border-gray-600'
                  }`}
                >
                  {checked && <span className="h-2.5 w-2.5 rounded-full bg-brand dark:bg-brand-light" />}
                </span>
                <span className="pointer-events-none absolute inset-0 rounded-2xl peer-focus-visible:ring-2 peer-focus-visible:ring-brand/50" />
              </label>
            );
          })}
        </div>

        {values.when === 'scheduled' && (
          <div className={`${MOD_CARD} mt-4 grid gap-4 p-5 sm:grid-cols-[1fr_1fr_1.6fr]`}>
            <label className="block">
              <span className={LABEL}>Date</span>
              <input
                type="date"
                name="date"
                min={today || undefined}
                value={values.date}
                onChange={(e) => set('date', e.target.value)}
                aria-invalid={!!errors.date}
                className={input('date')}
              />
              {errors.date && <span className="mt-1.5 block text-sm text-red-600 dark:text-red-400">{errors.date}</span>}
            </label>
            <label className="block">
              <span className={LABEL}>Start time</span>
              <input
                type="time"
                name="time"
                step={300}
                value={values.time}
                onChange={(e) => set('time', e.target.value)}
                aria-invalid={!!errors.time}
                className={input('time')}
              />
              {errors.time && <span className="mt-1.5 block text-sm text-red-600 dark:text-red-400">{errors.time}</span>}
            </label>
            <label className="block">
              <span className={LABEL}>Time zone</span>
              <select
                name="timeZone"
                value={zone}
                onChange={(e) => set('timeZone', e.target.value)}
                className={`${INPUT_BASE} ${INPUT_OK} pr-8`}
              >
                {zoneOptions.map((z) => (
                  <option key={z.value} value={z.value}>
                    {z.label}
                    {z.value === localZone ? ' · your time zone' : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </fieldset>

      {/* Statement */}
      <div>
        <label htmlFor="topic" className={LABEL}>
          Debate statement
        </label>
        <textarea
          id="topic"
          name="topic"
          maxLength={TOPIC_MAX}
          rows={2}
          value={values.topic}
          onChange={(e) => set('topic', e.target.value)}
          aria-invalid={!!errors.topic}
          aria-describedby="topic-help"
          className={`${input('topic')} resize-none text-lg`}
          placeholder="e.g. Our city should add protected bike lanes downtown."
        />
        <div id="topic-help" className="mt-1 flex justify-between gap-4 text-sm">
          <span className="text-red-600 dark:text-red-400">{errors.topic}</span>
          <span className="shrink-0 tabular-nums text-gray-400 dark:text-gray-500">
            {values.topic.length}/{TOPIC_MAX}
          </span>
        </div>
      </div>

      {/* Speakers */}
      <section>
        <h2 className="text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">
          {invites ? 'Invite your speakers' : 'Your speakers'}
        </h2>
        <p className="mt-1 text-base text-gray-600 dark:text-gray-400">
          {invites
            ? 'Each speaker will receive a private link to their side of the debate.'
            : "Next you'll get a private link for each speaker to send them yourself."}
        </p>
        {/* A two-person debate. Off by default: three people is still the
            ordinary shape, and this only widens who can hold one. Ticking it
            does not take the moderator seat away — they keep it, and the side
            is additional. */}
        <div className={`${MOD_CARD} mt-3 p-5`}>
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              name="moderatorDebates"
              checked={values.moderatorSide !== null}
              onChange={(e) => set('moderatorSide', e.target.checked ? 'affirmative' : null)}
              className="mt-0.5 h-5 w-5 shrink-0 rounded border-gray-300 text-brand focus:ring-brand dark:border-gray-600 dark:bg-gray-950"
            />
            <span className="min-w-0">
              <span className="block font-semibold text-gray-900 dark:text-gray-100">
                I&apos;m debating too
              </span>
              <span className="mt-0.5 block text-sm text-gray-600 dark:text-gray-400">
                Take one side yourself and run the debate from the same screen — two people instead
                of three. You keep Start, Pause and End, but your microphone follows the schedule
                exactly as your opponent&apos;s does.
              </span>
            </span>
          </label>

          {values.moderatorSide !== null && (
            <fieldset className="mt-4">
              <legend className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                Which side are you taking?
              </legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {(['affirmative', 'negative'] as const).map((sideValue) => {
                  const checked = values.moderatorSide === sideValue;
                  return (
                    <label
                      key={sideValue}
                      className={`relative flex cursor-pointer items-center gap-2 rounded-xl border-2 px-4 py-2.5 text-sm font-semibold transition-colors ${
                        checked
                          ? 'border-brand text-brand dark:border-brand-light dark:text-brand-light'
                          : 'border-gray-200/80 text-gray-700 hover:border-gray-300 dark:border-gray-800 dark:text-gray-300 dark:hover:border-gray-700'
                      }`}
                    >
                      <input
                        type="radio"
                        name="moderatorSide"
                        value={sideValue}
                        checked={checked}
                        onChange={() => set('moderatorSide', sideValue)}
                        className="peer sr-only"
                      />
                      <span
                        aria-hidden
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${
                          checked ? 'border-brand dark:border-brand-light' : 'border-gray-300 dark:border-gray-600'
                        }`}
                      >
                        {checked && <span className="h-2 w-2 rounded-full bg-brand dark:bg-brand-light" />}
                      </span>
                      {sideValue === 'affirmative' ? 'Affirmative' : 'Negative'}
                      <span className="pointer-events-none absolute inset-0 rounded-xl peer-focus-visible:ring-2 peer-focus-visible:ring-brand/50" />
                    </label>
                  );
                })}
              </div>
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                You&apos;ll get one link for the other speaker. Open your own side&apos;s link to
                join — it carries both your seat and your controls.
              </p>
            </fieldset>
          )}
        </div>

        <div className="mt-3 grid gap-4 md:grid-cols-2">
          <SpeakerCard
            eyebrow="For the statement"
            side="Affirmative"
            tone="aff"
            prefix="affirmative"
            invites={invites}
            values={values}
            errors={errors}
            set={set}
            input={input}
            moderatorName={moderatorName}
          />
          <SpeakerCard
            eyebrow="Against the statement"
            side="Negative"
            tone="neg"
            prefix="negative"
            invites={invites}
            values={values}
            errors={errors}
            set={set}
            input={input}
            moderatorName={moderatorName}
          />
        </div>
      </section>


      {/* Between segments */}
      <fieldset>
        <legend className="text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">Between segments</legend>
        <p className="mt-1 text-base text-gray-600 dark:text-gray-400">
          What happens when one segment ends and before the next begins.
        </p>
        <div className="mt-3 grid gap-4 md:grid-cols-3">
          {GAP_OPTIONS.map((o) => {
            const checked = values.betweenSegments === o.value;
            return (
              <label
                key={o.value}
                className={`relative flex cursor-pointer flex-col rounded-2xl border-2 bg-white p-4 transition-colors dark:bg-gray-900 ${
                  checked
                    ? 'border-brand dark:border-brand-light'
                    : 'border-gray-200/80 hover:border-gray-300 dark:border-gray-800 dark:hover:border-gray-700'
                }`}
              >
                <input
                  type="radio"
                  name="betweenSegments"
                  value={o.value}
                  checked={checked}
                  onChange={() => set('betweenSegments', o.value)}
                  className="peer sr-only"
                />
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-gray-900 dark:text-gray-100">
                    {o.title}
                    {o.value === 'prep' && (
                      <span className="ml-2 rounded-full bg-brand-muted px-2 py-0.5 text-[11px] font-semibold text-brand dark:bg-brand/20 dark:text-brand-light">
                        Recommended
                      </span>
                    )}
                  </span>
                  <span
                    aria-hidden
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                      checked ? 'border-brand dark:border-brand-light' : 'border-gray-300 dark:border-gray-600'
                    }`}
                  >
                    {checked && <span className="h-2.5 w-2.5 rounded-full bg-brand dark:bg-brand-light" />}
                  </span>
                </span>
                <span className="mt-1.5 text-sm leading-relaxed text-gray-600 dark:text-gray-400">{o.body}</span>
                <span className="pointer-events-none absolute inset-0 rounded-2xl peer-focus-visible:ring-2 peer-focus-visible:ring-brand/50" />
              </label>
            );
          })}
        </div>
      </fieldset>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
        >
          {error}
        </div>
      )}

      <div className="flex flex-col items-stretch sm:flex-row sm:justify-end">
        <button type="submit" disabled={submitting} className={`${BTN_PRIMARY} px-8 py-3 text-base`}>
          {submitting
            ? values.when === 'scheduled'
              ? 'Scheduling…'
              : 'Creating…'
            : values.when === 'scheduled'
              ? invites
                ? 'Schedule debate & send invites'
                : 'Schedule debate'
              : 'Create debate & open lobby'}
        </button>
      </div>
    </form>
  );
}

function SpeakerCard({
  eyebrow,
  side,
  tone,
  prefix,
  invites,
  values,
  errors,
  set,
  input,
  moderatorName,
}: {
  eyebrow: string;
  side: string;
  tone: 'aff' | 'neg';
  prefix: 'affirmative' | 'negative';
  invites: boolean;
  values: FormState;
  errors: Errors;
  set: <K extends keyof FormState>(key: K, value: FormState[K]) => void;
  input: (f: Field) => string;
  moderatorName: string;
}) {
  const nameKey = `${prefix}Name` as const;
  const emailKey = `${prefix}Email` as const;
  const accent = tone === 'aff' ? 'border-t-brand dark:border-t-brand-light' : 'border-t-brand-coral';
  const eyebrowColor = tone === 'aff' ? 'text-brand dark:text-brand-light' : 'text-brand-coral-text dark:text-brand-coral';
  // This is the moderator's own side. The name is theirs, the server writes
  // it, and there is nobody to invite — so the field becomes a statement of
  // fact rather than an input that could disagree with the account.
  const mine = values.moderatorSide === prefix;

  return (
    <div className={`${MOD_CARD} border-t-[6px] p-5 sm:p-6 ${accent}`}>
      <p className={`text-xs font-bold uppercase tracking-[0.14em] ${eyebrowColor}`}>{eyebrow}</p>
      <h3 className="mt-1 text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">{side}</h3>

      {mine ? (
        <div className="mt-4">
          <span className={LABEL}>Speaker name</span>
          <p
            data-moderator-seat={prefix}
            className="mt-1.5 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-2.5 text-base text-gray-900 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100"
          >
            {moderatorName}
            <span className="ml-2 rounded-full bg-brand-muted px-2 py-0.5 text-[11px] font-semibold text-brand dark:bg-brand/20 dark:text-brand-light">
              You
            </span>
          </p>
          <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-400">
            Your account&apos;s name, which is what the audience sees beside everything you say.
          </p>
        </div>
      ) : (
        <label className="mt-4 block">
          <span className={LABEL}>Speaker name</span>
          <input
            name={nameKey}
            maxLength={NAME_MAX}
            autoComplete="off"
            value={values[nameKey]}
            onChange={(e) => set(nameKey, e.target.value)}
            aria-invalid={!!errors[nameKey]}
            className={input(nameKey)}
          />
          {errors[nameKey] && <span className="mt-1.5 block text-sm text-red-600 dark:text-red-400">{errors[nameKey]}</span>}
        </label>
      )}

      {invites && !mine && (

        <label className="mt-3 block">
          <span className={LABEL}>Email address</span>
          <input
            name={emailKey}
            type="email"
            inputMode="email"
            autoComplete="off"
            value={values[emailKey]}
            onChange={(e) => set(emailKey, e.target.value)}
            aria-invalid={!!errors[emailKey]}
            className={input(emailKey)}
          />
          {errors[emailKey] && <span className="mt-1.5 block text-sm text-red-600 dark:text-red-400">{errors[emailKey]}</span>}
        </label>
      )}
    </div>
  );
}
