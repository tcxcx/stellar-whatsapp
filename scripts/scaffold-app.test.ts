import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyAppReplacements,
  renderToolStub,
  scaffoldAddTool,
  scaffoldRenameApp,
} from './scaffold-app';

describe('scripts/scaffold-app', () => {
  test('renames workspace scopes, binary key, manifest, and demo title cleanly', () => {
    const sample = `{
  "name": "stellar-whatsapp",
  "bin": { "stellar-wa": "./src/bin.ts" },
  "dependencies": { "@stellar-whatsapp/db": "workspace:*" },
  "title": "Stellar WhatsApp - Stellar WhatsApp Studio (stellar-whatsapp-grok-bot.mcp.json)"
}`;
    const result = applyAppReplacements(sample, {
      appSlug: 'nova-ops',
      scope: '@nova',
      title: 'Nova Ops',
    });

    expect(result.count).toBeGreaterThanOrEqual(5);
    expect(result.content).toContain('"name": "nova-ops"');
    expect(result.content).toContain('"nova-ops": "./src/bin.ts"');
    expect(result.content).toContain('"@nova/db": "workspace:*"');
    expect(result.content).toContain('Nova Ops - Nova Ops Studio');
    expect(result.content).toContain('nova-ops-grok-bot.mcp.json');
  });

  test('executes rename on an isolated temp directory and respects dry-run', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scaffold-app-test-'));
    try {
      const pkgPath = join(dir, 'package.json');
      await writeFile(
        pkgPath,
        '{"name": "stellar-whatsapp", "deps": "@stellar-whatsapp/ui"}\n',
        'utf8'
      );

      const dry = await scaffoldRenameApp({
        rootDir: dir,
        appSlug: 'orbit-desk',
        scope: '@orbit',
        title: 'Orbit Desk',
        dryRun: true,
      });
      expect(dry.filesChanged).toEqual(['package.json']);
      expect(await readFile(pkgPath, 'utf8')).toContain('@stellar-whatsapp/ui');

      const applied = await scaffoldRenameApp({
        rootDir: dir,
        appSlug: 'orbit-desk',
        scope: '@orbit',
        title: 'Orbit Desk',
        dryRun: false,
      });
      expect(applied.filesChanged).toEqual(['package.json']);
      expect(await readFile(pkgPath, 'utf8')).toContain('@orbit/ui');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('generates strict read and HITL write tool stubs', async () => {
    const readStub = renderToolStub({
      toolId: 'billing.list_plans',
      mode: 'read',
      summary: 'List billing plans.',
    });
    expect(readStub.symbolName).toBe('billingListPlansTool');
    expect(readStub.content).toContain('.strict()');
    expect(readStub.content).toContain("mode: 'read' as const");

    const dir = await mkdtemp(join(tmpdir(), 'scaffold-tool-test-'));
    try {
      const writeStub = await scaffoldAddTool({
        rootDir: dir,
        toolId: 'billing.stage_refund',
        mode: 'write',
        summary: 'Stage a refund in the Yellow Tray.',
        dryRun: false,
      });
      expect(writeStub.written).toBe(true);
      const written = await readFile(writeStub.filePath, 'utf8');
      expect(written).toContain('ctx.store.stageApproval');
      expect(written).toContain("actionType: 'billing.stage_refund'");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
