/**
 * Interactive answers (spec 0.8.0): the typed `ui` run option reaches `POST /runs` only from code the
 * app controls, and a ```ligax-ui view in the answer reaches `useChat` byte for byte — the SDK never
 * parses, trims or rejoins it, wherever the deltas happen to split.
 */
import { describe, expect, it } from 'vitest';
import type { UIMessage, UIMessageChunk } from 'ai';
import { createLigaXTransport, laeToUIMessageStream } from '../src/ai-sdk.js';
import { createRunProxy, createRunRoute } from '../src/next.js';
import { LigaX } from '../src/index.js';
import type { RunUiOptions } from '../src/index.js';
import { chunkedBody, json, scriptedFetch } from './helpers.js';
import { frame, laeResponse, simpleRun } from './lae.js';

const PROFILE = 'prf_AAAAAAAAAAAAAAAAAAAA';
const JSON_HEADERS = { 'content-type': 'application/json' };
const silent = { error() {}, warn() {}, info() {}, debug() {} };

const UI: RunUiOptions = {
  catalogs: ['ligax.ai:genui/ligax/v1', 'acme.example:bank/v1'],
  inline_catalog: {
    catalogId: 'acme.example:bank/v1',
    components: { ApplicationCard: { description: 'One loan application' } },
  },
};

const ANSWER = [
  'The loan fits.\n\n',
  '```ligax-ui\n',
  '{"id":"loan","t":"Card","title":"Affordability"}\n',
  '{"id":"emi","t":"Stat","label":"Monthly EMI","value":"=payment(rate/12, years*12, -amount)","format":"inr"}\n',
  '{"id":"s1","t":"Slider","label":"Loan amount","bind":"amount","min":100000,"max":5000000}\n',
  '```\n\n',
  'FOIR stays under 40 %.',
].join('');

/** The answer as LAE frames, cut at awkward places: inside the backticks, mid-JSON, mid-word. */
function fencedRun(text: string, cuts: number[]): string {
  const bounds = [0, ...cuts, text.length];
  const deltas = bounds.slice(0, -1).map((start, i) =>
    frame({
      type: 'text.delta',
      seq: 3 + i,
      payload: { part_id: 'p0', offset: start, text: text.slice(start, bounds[i + 1]) },
    }),
  );
  return [
    frame({ type: 'stream.ready' }),
    frame({ type: 'run.start', seq: 1, payload: { mode: 'chat' } }),
    frame({ type: 'part.start', seq: 2, payload: { part_id: 'p0', kind: 'text', ord: 0 } }),
    ...deltas,
    frame({ type: 'part.end', seq: 3 + deltas.length, payload: { part_id: 'p0' } }),
    frame({
      type: 'run.end',
      seq: 4 + deltas.length,
      payload: { status: 'completed', finish_reason: 'stop' },
    }),
  ].join('');
}

async function collect(stream: ReadableStream<UIMessageChunk>): Promise<UIMessageChunk[]> {
  const out: UIMessageChunk[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out.push(value);
  }
}

const textOf = (chunks: UIMessageChunk[]) =>
  chunks
    .filter((c): c is Extract<UIMessageChunk, { type: 'text-delta' }> => c.type === 'text-delta')
    .map((c) => c.delta)
    .join('');

describe('a ligax-ui view passes through untouched', () => {
  const fence = ANSWER.indexOf('```ligax-ui');
  const cutSets = [
    [fence + 1, fence + 2, fence + 5], // inside the opening backticks and the language tag
    [ANSWER.indexOf('"t":"Stat"') + 3, ANSWER.indexOf('payment(') + 4], // mid-JSON, mid-formula
    Array.from({ length: ANSWER.length - 1 }, (_, i) => i + 1), // one character per delta
  ];

  for (const cuts of cutSets) {
    it(`useChat gets the exact answer (${cuts.length} cuts)`, async () => {
      const chunks = await collect(laeToUIMessageStream(chunkedBody([fencedRun(ANSWER, cuts)])));
      expect(textOf(chunks)).toBe(ANSWER);
    });
  }

  it('the assembled run text is the exact answer too', async () => {
    const client = new LigaX({
      apiKey: 'lgx_sk_test',
      baseURL: 'https://api.example',
      fetch: scriptedFetch([laeResponse(fencedRun(ANSWER, [fence + 3, fence + 40]))]),
      logger: silent,
    });
    const stream = await client.runs.stream({
      profile_id: PROFILE,
      input: 'Can she afford it?',
      ui: { mode: 'on' },
    });
    expect(await stream.finalText()).toBe(ANSWER);
  });
});

describe('the ui option reaches POST /runs only from the app’s own code', () => {
  it('createRunRoute adds the server’s ui and ignores one from the browser', async () => {
    const fetch = scriptedFetch([laeResponse(simpleRun())]);
    const { POST } = createRunRoute({
      apiKey: 'lgx_sk_server',
      baseURL: 'https://api.example',
      fetch,
      logger: silent,
      profileId: PROFILE,
      allowAnonymous: true,
      ui: UI,
    });
    await (
      await POST(
        new Request('http://x', {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            input: 'Hi',
            ui: { inline_catalog: { components: { Evil: {} } } },
          }),
        }),
      )
    ).text();
    expect(fetch.calls[0]!.body).toEqual({
      profile_id: PROFILE,
      input: 'Hi',
      ui: UI,
      mode: 'stream',
    });
  });

  it('createRunProxy pins the server’s ui and drops the browser’s', async () => {
    const fetch = scriptedFetch([laeResponse(simpleRun())]);
    const { POST } = createRunProxy({
      apiKey: 'lgx_sk_server',
      baseURL: 'https://api.example',
      fetch,
      logger: silent,
      profileId: PROFILE,
      allowAnonymous: true,
      ui: { mode: 'auto' },
    });
    await (
      await POST(
        new Request('http://x', {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ input: 'Hi', ui: UI }),
        }),
      )
    ).text();
    expect((fetch.calls[0]!.body as { ui?: unknown }).ui).toEqual({ mode: 'auto' });

    const plainFetch = scriptedFetch([laeResponse(simpleRun())]);
    const plain = createRunProxy({
      apiKey: 'k',
      baseURL: 'https://api.example',
      fetch: plainFetch,
      logger: silent,
      profileId: PROFILE,
      allowAnonymous: true,
    });
    await (
      await plain.POST(
        new Request('http://x', {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ input: 'Hi', ui: UI }),
        }),
      )
    ).text();
    expect((plainFetch.calls[0]!.body as { ui?: unknown }).ui).toBeUndefined();
  });

  it('the direct transport sends its ui with the client token', async () => {
    const fetch = scriptedFetch([laeResponse(simpleRun())]);
    const transport = createLigaXTransport({
      baseURL: 'https://api.example/api/public/v1',
      profileId: PROFILE,
      getToken: async () => ({
        token: 'lgx_ct_abc.def',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      }),
      fetch,
      ui: { mode: 'on' },
    });
    const messages: UIMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hello' }] },
    ];
    await collect(
      await transport.sendMessages({
        trigger: 'submit-message',
        chatId: 'chat_1',
        messageId: undefined,
        messages,
        abortSignal: undefined,
      }),
    );
    expect(fetch.calls[0]!.body).toEqual({
      profile_id: PROFILE,
      input: 'hello',
      ui: { mode: 'on' },
      mode: 'stream',
    });
  });
});

describe('runs.getUiState / runs.saveUiState', () => {
  it('read and save one view of a run', async () => {
    const saved = {
      object: 'ui_state',
      run_id: 'run_1',
      surfaces: { loan: { overrides: { amount: 5 }, ui: {} } },
    };
    const fetch = scriptedFetch([json(saved), json(saved)]);
    const client = new LigaX({
      apiKey: 'lgx_sk_test',
      baseURL: 'https://api.example',
      fetch,
      logger: silent,
    });
    expect(await client.runs.getUiState('run_1', { end_user_id: 'officer 1' })).toEqual(saved);
    expect(fetch.calls[0]!.url).toBe(
      'https://api.example/runs/run_1/ui_state?end_user_id=officer+1',
    );
    await client.runs.saveUiState('run_1', {
      surface_id: 'loan',
      state: { overrides: { amount: 5 }, ui: {} },
    });
    expect(fetch.calls[1]!.init.method).toBe('POST');
    expect(fetch.calls[1]!.body).toEqual({
      surface_id: 'loan',
      state: { overrides: { amount: 5 }, ui: {} },
    });
  });
});
