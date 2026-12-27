import { expect, test } from 'bun:test';
import { createMemoryHarnessStore } from '@stellar-whatsapp/db';
import { createLocalMemoryRuntime } from '../../../apps/memory/shim.mjs';
import {
  createRustMemoryClient,
  createRustTurnMemoryBackend,
  type RustMemoryFetcher,
} from './rust-memory-client';
import { executeCanonicalTool, type TurnMemoryBackend } from './tool-executor';

const ids = { workspaceId: 'ws_reader', actorId: 'user_reader', scope: 'personal' } as const;
const auth = { apiKey: 'test-reader-key', hmacSecret: crypto.randomUUID() };
function memoryFor(fetch: RustMemoryFetcher['fetch']) {
  return createRustTurnMemoryBackend(
    createRustMemoryClient({ ...auth, serviceBinding: { fetch } }),
    ids
  );
}
function recall(memoryBackend?: TurnMemoryBackend) {
  return executeCanonicalTool(
    {
      ...ids,
      store: createMemoryHarnessStore(),
      channel: 'mcp',
      readOnly: true,
      memoryBackend,
    },
    'memory.recall',
    { query: 'language' }
  );
}

test('read-only memory can distinguish no matches from missing, malformed or failing providers', async () => {
  await expect(recall()).rejects.toMatchObject({ status: 503, code: 'PROVIDER_NOT_CONFIGURED' });
  expect(
    await recall(memoryFor(async () => Response.json({ ok: true, data: { hits: [] } })))
  ).toEqual({
    scope: 'personal',
    count: 0,
    entries: [],
  });
  const unavailable = [
    { ok: true, data: {} },
    { ok: true, data: { hits: null } },
    { ok: 'false', data: { hits: [] } },
    { ok: false, error: 'private provider detail' },
    {
      ok: true,
      data: {
        hits: [
          {
            memory: {
              scope: { kind: 'personal', user_id: 'other' },
              visibility: 'standard',
              content: 'private provider detail',
              id: 'm1',
              kind: 'fact',
              created_at_secs: 1,
            },
          },
        ],
      },
    },
  ];
  await Promise.all(
    unavailable.map((response) =>
      expect(recall(memoryFor(async () => Response.json(response)))).rejects.toMatchObject({
        status: 503,
        code: 'MEMORY_UNAVAILABLE',
        message: 'Memory could not confirm the request.',
      })
    )
  );
});

test('canonical reads preserve Rust recall counts, exclude wallet slots and return only the advertised fields', async () => {
  const runtime = createLocalMemoryRuntime();
  const client = createRustMemoryClient({
    ...auth,
    serviceBinding: {
      fetch: (input, init) =>
        runtime.fetch(new Request(input, init), {
          MEMORY_API_KEY: auth.apiKey,
          MEMORY_HMAC_SECRET: auth.hmacSecret,
        }),
    },
  });
  const now = Math.floor(Date.now() / 1000);
  const memory = createRustTurnMemoryBackend(client, { ...ids, nowSecs: () => now });
  const scope = { kind: 'personal', user_id: ids.actorId } as const;
  const viewer = { user_id: ids.actorId, role: 'member' } as const;
  const saved = await memory.remember({
    content: 'The preferred language is Spanish.',
    category: 'preference',
  });
  await client.storeMemory({
    scope,
    content: 'wp_slot language en',
    kind: 'fact',
    visibility: 'standard',
  });
  expect(await recall(memory)).toEqual({
    scope: 'personal',
    count: 1,
    entries: [
      {
        id: saved.id,
        category: 'preference',
        content: 'The preferred language is Spanish.',
        createdAt: new Date(now * 1000).toISOString(),
        tags: [],
      },
    ],
  });
  const hits = await client.queryMemories({ viewer, scope, query: 'language', reinforce: false });
  expect(hits.map((hit) => hit.memory.recall_count)).toEqual([0, 0]);
  await expect(memory.remember({ content: 'wp_slot language es' })).rejects.toThrow();
  await expect(memory.remember({ content: 'WP_SLOT\tprofile :: private' })).rejects.toThrow();
  await expect(memory.recall({ query: '   ' })).rejects.toThrow();
});

test('memory writes never return a fabricated identifier when Rust declines a write', async () => {
  await Promise.all(
    [
      { status: 'skipped_echo', reason: 'echo' },
      { status: 'unexpected' },
      { status: 'deduplicated' },
      { status: 'deduplicated', existing_id: 42 },
    ].map(async (data) => {
      const memory = memoryFor(async () => Response.json({ ok: true, data }));
      await expect(memory.remember({ content: 'This fact was not stored.' })).rejects.toThrow();
    })
  );
});
