import { AnchorError } from '../ramp/provider';
import { test, expect } from 'bun:test';
import { ensureD1Schema } from '@stellar-whatsapp/db';
import { createSqliteBackedD1Shim } from '../../../../packages/db/src/d1-test-shim';
import { runWalletCommand } from './operations';

test('a retried action runs once, preserves the approval link for its owner and cannot be repurposed', async () => {
  const { d1, close } = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(d1);
    const secret = crypto.randomUUID();
    const owner = { customerId: 'cust', workspaceId: 'ws' };
    const input = {
      db: d1,
      owner,
      action: { kind: 'request', currency: 'EUR', amountCents: 100 } as const,
      key: crypto.randomUUID(),
      now: new Date(),
      secret,
    };
    const url = 'https://wallet.example/approve/example?token=' + crypto.randomUUID();
    let executions = 0;
    async function execute() {
      executions++;
      return { ok: true, approvalUrl: url } as const;
    }
    const [a, b] = await Promise.all([
      runWalletCommand(input, execute),
      runWalletCommand(input, execute),
    ]);
    expect(executions).toBe(1);
    expect([a, b].some((r) => r.status === 200)).toBe(true);
    expect((await runWalletCommand(input, execute)).body).toEqual({ ok: true, approvalUrl: url });
    const changed = await runWalletCommand(
      { ...input, action: { ...input.action, amountCents: 200 } },
      execute
    );
    expect(changed).toMatchObject({ status: 409, body: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect(executions).toBe(1);
    const stored = await d1.prepare('SELECT * FROM wallet_commands').all();
    expect(JSON.stringify(stored)).not.toContain(url);
    await runWalletCommand({ ...input, owner: { ...owner, customerId: 'second' } }, execute);
    expect(executions).toBe(2);
  } finally {
    close();
  }
});

test('a price read or unstarted handoff can recover while an ambiguous handoff stays single-use', async () => {
  const { d1, close } = createSqliteBackedD1Shim();
  try {
    await ensureD1Schema(d1);
    const owner = { customerId: 'cust', workspaceId: 'ws' };
    const ramp = {
      kind: 'ramp',
      mode: 'withdraw',
      provider: 'moneygram',
      currency: 'USD',
      amountCents: 100,
    } as const;
    for (const [action, problem, retry] of [
      [
        { kind: 'quote', fromCurrency: 'USD', toCurrency: 'EUR', amountCents: 100 },
        new Error('no response'),
        true,
      ],
      [ramp, new AnchorError('ANCHOR_AUTH_UNAVAILABLE', 502), true],
      [ramp, new AnchorError('ANCHOR_SESSION_UNAVAILABLE', 502), false],
      [{ kind: 'kyc' }, new AnchorError('DIDIT_SESSION_UNAVAILABLE', 502), false],
      [{ kind: 'request', currency: 'EUR', amountCents: 100 }, new Error('no response'), false],
    ] as const) {
      const input = {
        db: d1,
        owner,
        action,
        key: crypto.randomUUID(),
        secret: crypto.randomUUID(),
        now: new Date(),
      };
      let executions = 0;
      async function execute() {
        if (!executions++) throw problem;
        return { ok: true, status: 'ready' } as const;
      }
      expect((await runWalletCommand(input, execute)).status).toBe(503);
      const results = await Promise.all([
        runWalletCommand(input, execute),
        runWalletCommand(input, execute),
      ]);
      expect(executions).toBe(retry ? 2 : 1);
      expect(results.some((r) => r.status === 200)).toBe(retry);
      expect((await runWalletCommand(input, execute)).status).toBe(retry ? 200 : 503);
      expect(executions).toBe(retry ? 2 : 1);
    }
  } finally {
    close();
  }
});
