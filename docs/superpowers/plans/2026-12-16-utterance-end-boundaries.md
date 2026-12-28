# UtteranceEnd Row Boundaries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A transcript row ends where the speaker stopped talking, by releasing on Deepgram's `UtteranceEnd` instead of `speech_final`.

**Architecture:** The connection asks Deepgram for `UtteranceEnd` messages and flushes the buffer when one arrives; the buffer then stops treating `speech_final` as a boundary. Doing it in that order means every commit is a working state — after task 1 both signals release, which is at worst today's behaviour.

**Tech Stack:** TypeScript, Vitest, `@deepgram/sdk` v5 live client.

**Spec:** `docs/superpowers/specs/2026-12-16-utterance-end-boundaries-design.md`

## Global Constraints

- `utterance_end_ms: 1000` — Deepgram's minimum useful value; interim results arrive about every second.
- `vad_events: 'true'`; `endpointing: 500` and `interim_results: 'true'` unchanged.
- v5 SDK booleans are string literals: `'true'` / `'false'`, never JS booleans.
- `MAX_UTTERANCE_MS` stays 15_000. It becomes the only automatic release and must not be shortened.
- The failure mode stays "over-long row", never "no row". ⚠ **This holds only because the cap is armed on a wall clock** (`syncUtteranceTimer`); evaluated on chunk arrival, as first built, it could not fire in the very case it covers. See the design doc's correction note.

## Review Focus

Input classes the spec implies that no task's happy path exercises. Each has its test in the task that owns the code.

1. `UtteranceEnd` with an empty buffer — between utterances, or after a flush. Must write no row and broadcast nothing. (Task 1)
2. `UtteranceEnd` after `stop()` — the socket is closing and a late message must not resurrect a write. (Task 1)
3. `UtteranceEnd` holding only sub-floor noise — the buffer dropped every chunk; must write no row. (Task 1)
4. The 15-second cap as the sole automatic release, now that no boundary flag reaches it. (Task 2)
5. A `speech_final` chunk arriving with no `UtteranceEnd` after it — must *not* release, which is the whole inversion. (Task 2)

---

### Task 1: The connection asks for, and acts on, `UtteranceEnd`

**Files:**
- Modify: `lib/transcription/deepgram-connection.ts` (connect options ~44-58; `message` handler ~67)
- Test: `lib/transcription/deepgram-connection.test.ts`

**Interfaces:**
- Consumes: `UtteranceBuffer.flush(): Utterance | null`, `DeepgramLiveConnection.writeUtterance(u: Utterance): Promise<void>` (both exist).
- Produces: nothing new for later tasks.

- [ ] **Step 1: Write the failing tests**

In the existing `DeepgramLiveConnection transcription options` describe, using `capturedConnectOptions()`:

```typescript
it('asks Deepgram for utterance-end messages', async () => {
  expect((await capturedConnectOptions()).utterance_end_ms).toBe(1000);
});

it('asks for the voice-activity events the docs tie UtteranceEnd to', async () => {
  expect((await capturedConnectOptions()).vad_events).toBe('true');
});
```

In a new describe, `UtteranceEnd handling`. The handler is an inline closure, so capture it from the fake socket rather than restructuring production code: have the mock's `on` record callbacks by event name, call `connectDeepgram()`, then invoke the recorded `message` callback with `{ type: 'Results', ... }` chunks to fill the buffer and `{ type: 'UtteranceEnd', channel: [0, 1], last_word_end: 3.1 }` to close it. Assert on `query.mock.calls`.

```typescript
it('writes the buffered utterance when UtteranceEnd arrives', ...)   // one row, text joined
it('writes nothing when UtteranceEnd arrives with an empty buffer', ...)  // query not called
it('writes nothing when every buffered chunk was below the confidence floor', ...)
it('writes nothing when UtteranceEnd arrives after stop()', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run lib/transcription/deepgram-connection.test.ts`
Expected: FAIL — `utterance_end_ms` undefined; `UtteranceEnd` messages produce no write.

- [ ] **Step 3: Implement**

Add `utterance_end_ms: 1000` and `vad_events: 'true'` to the `listen.v1.connect` options. In the `message` handler, before the `data.type !== 'Results'` guard, handle `data.type === 'UtteranceEnd'`: if `this.stopped` return, else `await this.flushBuffer()`. `flushBuffer` already writes only when `flush()` returns an utterance.

- [ ] **Step 4: Run to verify they pass, and the suite with them**

Run: `npx vitest run lib/transcription/` then `npm test`
Expected: PASS, no change to any other file's results.

- [ ] **Step 5: Commit**

```bash
git add lib/transcription/deepgram-connection.ts lib/transcription/deepgram-connection.test.ts
git commit -m "Release a transcript row on Deepgram's UtteranceEnd"
```

---

### Task 2: The buffer stops releasing on `speech_final`

**Files:**
- Modify: `lib/transcription/utterance-buffer.ts` (`add`, and the module header comment)
- Test: `lib/transcription/utterance-buffer.test.ts`

**Interfaces:**
- Produces: `UtteranceBuffer.add` now returns an utterance only on the 15-second cap. `flush()` is unchanged and is how a boundary releases a row. `FinalChunk.speechFinal` stays on the interface — the connection still reads it off the wire and it is the obvious lever if the ordering unknown bites — but nothing reads it.

- [ ] **Step 1: Write the failing test**

```typescript
it('does not release on speech_final, which breaks rows at clauses', () => {
  const buffer = new UtteranceBuffer();
  buffer.add(chunk('the other screen', 0, { speechFinal: true }));
  expect(buffer.add(chunk("you're showing", 500, { speechFinal: true }))).toBeNull();
  expect(buffer.flush()?.text).toBe("the other screen you're showing");
});
```

The two halves are #138's own evidence: one sentence that today becomes two rows.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run lib/transcription/utterance-buffer.test.ts`
Expected: FAIL — `add` returns an utterance on the first `speechFinal` chunk.

- [ ] **Step 3: Implement**

Delete the `if (chunk.speechFinal) return this.flush();` branch from `add`. Leave the cap check and everything below it alone.

- [ ] **Step 4: Re-express the existing tests against the new boundary**

Roughly ten tests use `speechFinal: true` as the release. Each becomes `buffer.add(...)` followed by `buffer.flush()`; the assertions do not change. Do not weaken an assertion to make one pass. Two keep their current shape because they do not depend on the boundary: the 15-second cap tests. Verify `releases a speaker who never pauses` and `measures from the first chunk of the current utterance, not the stream` still pass unmodified — that is Review Focus item 4.

- [ ] **Step 5: Run the whole suite**

Run: `npm test`
Expected: PASS. A failure here is a real behaviour change, not a test to adjust.

- [ ] **Step 6: Commit**

```bash
git add lib/transcription/utterance-buffer.ts lib/transcription/utterance-buffer.test.ts
git commit -m "A row ends where the speaker stopped, not where a clause did"
```

---

### Task 3: The written record

**Files:**
- Modify: `lib/transcription/utterance-buffer.ts` module header (states `speech_final` "is the real utterance boundary" — wrong after task 2)
- Modify: `.planning/STATE.md`, `.planning/phases/04-transcription/04-RESEARCH.md`
- Modify: GitHub issue #138 (comment, then close on merge)

- [ ] **Step 1: Rewrite the buffer's header comment**

It currently argues from `is_final` to `speech_final`. The argument now runs one step further: `speech_final` is endpointing's guess from audio energy, fires at clause boundaries, and is why rows fragmented; `UtteranceEnd` is a word-gap measurement and is the boundary. Keep the one-word-per-row history — it is why the buffer exists.

- [ ] **Step 2: Add a STATE.md entry**

Dated 2026-12-16, in the style of the surrounding entries: what changed, that the delay was accepted deliberately, and the three unmeasured items from the spec's "Known unknowns".

- [ ] **Step 3: Correct `04-RESEARCH.md`**

Its Deepgram parameter block and its `endpointing` discussion predate this. Mark what changed and point at the spec rather than rewriting the research.

- [ ] **Step 4: Comment on #138**

What was built, which of its two levers was chosen and why (`utterance_end_ms` over raising `endpointing`), and the ordering unknown that a sitting still has to settle.

- [ ] **Step 5: Verify and commit**

Run: `npm run lint && npm test && npm run build`
Expected: all three pass.

```bash
git add -A
git commit -m "Record the boundary change"
```
