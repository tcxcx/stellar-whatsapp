import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.open-next',
  '.turbo',
  '.wrangler',
  'dist',
  'target',
  'wasm',
  'coverage',
]);

const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.md',
  '.yml',
  '.yaml',
  '.toml',
  '.rs',
  '.css',
  '.txt',
  '.env',
  '.example',
]);

const TEXT_FILENAMES = new Set(['.env.example', 'Dockerfile', 'Makefile', 'LICENSE']);

export interface RenameOptions {
  readonly rootDir: string;
  readonly appSlug: string;
  readonly scope: string;
  readonly title: string;
  readonly dryRun: boolean;
}

export interface RenameResult {
  readonly filesScanned: number;
  readonly filesChanged: readonly string[];
  readonly replacements: number;
}

export interface AddToolOptions {
  readonly rootDir: string;
  readonly toolId: string;
  readonly mode: 'read' | 'write';
  readonly summary: string;
  readonly dryRun: boolean;
}

export interface AddToolResult {
  readonly filePath: string;
  readonly symbolName: string;
  readonly content: string;
  readonly written: boolean;
}

export function slugToTitle(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function isValidAppSlug(value: string): boolean {
  return /^[a-z][a-z0-9-]{1,40}$/.test(value);
}

export function isValidScope(value: string): boolean {
  return /^@[a-z][a-z0-9-]{1,30}$/.test(value);
}

export function isValidToolId(value: string): boolean {
  return /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(value);
}

function isEligibleTextFile(fileName: string): boolean {
  if (TEXT_FILENAMES.has(fileName)) return true;
  return TEXT_EXTENSIONS.has(extname(fileName).toLowerCase());
}

async function collectFiles(dir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  const subdirs: string[] = [];
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      subdirs.push(fullPath);
    } else if (entry.isFile() && isEligibleTextFile(entry.name)) {
      out.push(fullPath);
    }
  }
  await Promise.all(subdirs.map((subdir) => collectFiles(subdir, out)));
}

export function applyAppReplacements(
  source: string,
  options: Pick<RenameOptions, 'appSlug' | 'scope' | 'title'>
): { readonly content: string; readonly count: number } {
  const replacements: ReadonlyArray<readonly [RegExp, string]> = [
    [/@stellar-whatsapp\//g, `${options.scope}/`],
    [/stellar-whatsapp-grok-bot\.mcp\.json/g, `${options.appSlug}-grok-bot.mcp.json`],
    [/stellar-whatsapp-mcp\.json/g, `${options.appSlug}-mcp.json`],
    [/stellar-whatsapp-studio/g, `${options.appSlug}-studio`],
    [/stellar-whatsapp-/g, `${options.appSlug}-`],
    [/"name":\s*"stellar-whatsapp"/g, `"name": "${options.appSlug}"`],
    [/Stellar WhatsApp Studio/g, `${options.title} Studio`],
    [/Stellar WhatsApp/g, options.title],
    [/"stellar-wa":\s*"\.\/src\/bin\.ts"/g, `"${options.appSlug}": "./src/bin.ts"`],
    [/HARNESS_SERVER_KEY\s*=\s*'stellar-whatsapp'/g, `HARNESS_SERVER_KEY = '${options.appSlug}'`],
    [
      /DEFAULT_MCP_SERVER_NAME\s*=\s*'stellar-whatsapp'/g,
      `DEFAULT_MCP_SERVER_NAME = '${options.appSlug}'`,
    ],
  ];

  let next = source;
  let totalCount = 0;

  for (const [pattern, replacement] of replacements) {
    const matches = next.match(pattern);
    if (matches && matches.length > 0) {
      totalCount += matches.length;
      next = next.replace(pattern, replacement);
    }
  }

  return { content: next, count: totalCount };
}

export async function scaffoldRenameApp(options: RenameOptions): Promise<RenameResult> {
  if (!isValidAppSlug(options.appSlug)) {
    throw new Error(
      `Invalid app slug "${options.appSlug}". Use lowercase kebab-case (2-41 chars, starting with a letter).`
    );
  }
  if (!isValidScope(options.scope)) {
    throw new Error(`Invalid npm scope "${options.scope}". Expected format like @myapp.`);
  }

  const files: string[] = [];
  await collectFiles(options.rootDir, files);

  const results = await Promise.all(
    files.map(async (filePath) => {
      const info = await stat(filePath);
      if (info.size > 1024 * 1024) return null;
      const rel = relative(options.rootDir, filePath);
      if (rel === 'scripts/scaffold-app.ts' || rel === 'scripts/scaffold-app.test.ts') {
        return null;
      }

      const original = await readFile(filePath, 'utf8');
      const transformed = applyAppReplacements(original, options);
      if (transformed.count > 0 && transformed.content !== original) {
        if (!options.dryRun) {
          await writeFile(filePath, transformed.content, 'utf8');
        }
        return { rel, count: transformed.count };
      }
      return null;
    })
  );

  const filesChanged: string[] = [];
  let replacements = 0;
  for (const item of results) {
    if (item) {
      filesChanged.push(item.rel);
      replacements += item.count;
    }
  }
  filesChanged.sort();

  return {
    filesScanned: files.length,
    filesChanged,
    replacements,
  };
}

function toCamelCase(raw: string): string {
  return raw
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part, idx) =>
      idx === 0 ? part.toLowerCase() : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
    )
    .join('');
}

export function renderToolStub(options: Pick<AddToolOptions, 'toolId' | 'mode' | 'summary'>): {
  readonly symbolName: string;
  readonly content: string;
} {
  const symbolName = `${toCamelCase(options.toolId)}Tool`;
  const [namespace = 'custom', action = 'run'] = options.toolId.split('.');
  const isRead = options.mode === 'read';

  const content = isRead
    ? `import { z } from 'zod';

export const ${symbolName}InputSchema = z
  .object({
    limit: z.number().int().min(1).max(100).default(20),
    query: z.string().max(256).optional(),
  })
  .strict();

export type ${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Input = z.infer<
  typeof ${symbolName}InputSchema
>;

export interface ${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Result {
  readonly ok: true;
  readonly tool: '${options.toolId}';
  readonly namespace: '${namespace}';
  readonly items: readonly { readonly id: string; readonly label: string }[];
}

export const ${symbolName} = {
  name: '${options.toolId}' as const,
  namespace: '${namespace}' as const,
  mode: 'read' as const,
  description: ${JSON.stringify(options.summary)},
  inputSchema: ${symbolName}InputSchema,
  async execute(
    input: ${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Input
  ): Promise<${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Result> {
    const parsed = ${symbolName}InputSchema.parse(input);
    return {
      ok: true,
      tool: '${options.toolId}',
      namespace: '${namespace}',
      items: parsed.query ? [{ id: '${action}_1', label: parsed.query }] : [],
    };
  },
};
`
    : `import type { HarnessStore } from '@stellar-whatsapp/db';
import { z } from 'zod';

export const ${symbolName}InputSchema = z
  .object({
    summary: z.string().min(4).max(240),
    amountCents: z.number().int().min(0).default(0),
    currency: z.string().length(3).default('USD'),
    reference: z.string().max(120).optional(),
  })
  .strict();

export type ${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Input = z.infer<
  typeof ${symbolName}InputSchema
>;

export interface ${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Result {
  readonly ok: true;
  readonly staged: true;
  readonly approvalId: string;
  readonly actionType: '${options.toolId}';
  readonly status: 'pending';
}

export const ${symbolName} = {
  name: '${options.toolId}' as const,
  namespace: '${namespace}' as const,
  mode: 'write' as const,
  description: ${JSON.stringify(options.summary)},
  inputSchema: ${symbolName}InputSchema,
  async execute(
    input: ${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Input,
    ctx: {
      readonly store: HarnessStore;
      readonly workspaceId: string;
      readonly userId: string;
      readonly sourceChannel: string;
    }
  ): Promise<${symbolName.charAt(0).toUpperCase() + symbolName.slice(1)}Result> {
    const parsed = ${symbolName}InputSchema.parse(input);
    const approval = await ctx.store.stageApproval({
      workspaceId: ctx.workspaceId,
      createdByUserId: ctx.userId,
      actionType: '${options.toolId}',
      summary: parsed.summary,
      amountCents: parsed.amountCents,
      currency: parsed.currency,
      payload: { reference: parsed.reference ?? '${action}' },
      sourceChannel: ctx.sourceChannel,
    });
    return {
      ok: true,
      staged: true,
      approvalId: approval.id,
      actionType: '${options.toolId}',
      status: 'pending',
    };
  },
};
`;

  return { symbolName, content };
}

export async function scaffoldAddTool(options: AddToolOptions): Promise<AddToolResult> {
  if (!isValidToolId(options.toolId)) {
    throw new Error(
      `Invalid tool ID "${options.toolId}". Expected "<namespace>.<action>", e.g. "billing.list_invoices".`
    );
  }

  const fileSlug = options.toolId.replace('.', '-');
  const targetDir = join(options.rootDir, 'packages', 'intelligence', 'src', 'tools');
  const filePath = join(targetDir, `custom-${fileSlug}.ts`);
  const { symbolName, content } = renderToolStub(options);

  if (options.dryRun) {
    return { filePath, symbolName, content, written: false };
  }

  if (existsSync(filePath)) {
    throw new Error(`Tool stub already exists at ${relative(options.rootDir, filePath)}`);
  }

  await mkdir(targetDir, { recursive: true });
  await writeFile(filePath, content, 'utf8');
  return { filePath, symbolName, content, written: true };
}

function printUsage(): void {
  console.log(`Usage:
  bun run scaffold:app <app-slug> [--scope @myapp] [--title "My App"] [--dry-run]
  bun run scaffold:app --add-tool <namespace.action> [--mode read|write] [--summary "..."] [--dry-run]`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    return;
  }

  const dryRun = args.includes('--dry-run');
  const rootDir = resolve(import.meta.dir, '..');

  const getFlag = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };

  const addToolId = getFlag('--add-tool');
  if (addToolId) {
    const modeArg = getFlag('--mode');
    const mode: 'read' | 'write' = modeArg === 'write' ? 'write' : 'read';
    const summary =
      getFlag('--summary') ??
      (mode === 'read'
        ? `Read-only domain query for ${addToolId}.`
        : `Stage a Yellow Tray approval for ${addToolId}.`);

    const result = await scaffoldAddTool({
      rootDir,
      toolId: addToolId,
      mode,
      summary,
      dryRun,
    });

    const rel = relative(rootDir, result.filePath);
    console.log(
      dryRun
        ? `[dry-run] Would create ${rel} (${result.symbolName}, mode=${mode})`
        : `Created ${rel} (${result.symbolName}, mode=${mode})`
    );
    console.log(
      `Next: register ${result.symbolName} in your Code Mode tool registry and run bun run harness:gate.`
    );
    return;
  }

  const appSlug = args.find((arg) => !arg.startsWith('-'));
  if (!appSlug) {
    printUsage();
    process.exit(1);
  }

  const scope = getFlag('--scope') ?? `@${appSlug}`;
  const title = getFlag('--title') ?? slugToTitle(appSlug);

  const result = await scaffoldRenameApp({
    rootDir,
    appSlug,
    scope,
    title,
    dryRun,
  });

  console.log(
    `${dryRun ? '[dry-run] ' : ''}Scanned ${result.filesScanned} files, ${
      dryRun ? 'would update' : 'updated'
    } ${result.filesChanged.length} files (${result.replacements} replacements).`
  );
  for (const file of result.filesChanged.slice(0, 20)) {
    console.log(`  - ${file}`);
  }
  if (result.filesChanged.length > 20) {
    console.log(`  ... and ${result.filesChanged.length - 20} more files`);
  }
}

if (import.meta.main) {
  await main();
}
