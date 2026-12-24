import { tool, type ToolSet } from 'ai';
import { z } from 'zod';

const READ_ONLY_CODEMODE_EXECUTE_BRAND = new WeakSet<object>();

export function isReadOnlyCodemodeExecuteTool(candidate: unknown): boolean {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    READ_ONLY_CODEMODE_EXECUTE_BRAND.has(candidate)
  );
}

export interface CodeModeToolsBackend {
  search(input: {
    readonly query: string;
    readonly toolsets?: readonly string[];
    readonly limit?: number;
  }): Promise<unknown>;
  execute(input: {
    readonly tool: string;
    readonly args: Record<string, unknown>;
    readonly readOnly: boolean;
  }): Promise<unknown>;
  recallMemory(input: { readonly query: string; readonly limit?: number }): Promise<unknown>;
  rememberMemory(input: {
    readonly content: string;
    readonly category?: string;
    readonly tags?: readonly string[];
  }): Promise<unknown>;
}

export interface RecordedToolInvocation {
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly output?: unknown;
  readonly error?: string;
}

export interface CreateCodeModeToolsOptions {
  readonly backend: CodeModeToolsBackend;
  readonly readOnly: boolean;
  readonly onToolRecorded?: (record: RecordedToolInvocation) => void;
}

export function createCodeModeTools(options: CreateCodeModeToolsOptions): ToolSet {
  const { backend, readOnly, onToolRecorded } = options;

  async function runTracked<T>(
    toolName: string,
    args: Record<string, unknown>,
    fn: () => Promise<T>
  ): Promise<T> {
    const start = Date.now();
    try {
      const output = await fn();
      onToolRecorded?.({
        toolName,
        args,
        ok: true,
        durationMs: Math.max(0, Date.now() - start),
        output,
      });
      return output;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      onToolRecorded?.({
        toolName,
        args,
        ok: false,
        durationMs: Math.max(0, Date.now() - start),
        error: message,
      });
      throw err;
    }
  }

  const codemodeSearchTool = tool({
    description:
      'Search available WhatsApp and approvals catalog tools by keyword or intent. Read-only.',
    inputSchema: z.object({
      query: z.string().min(1).describe('Keyword or intent to match catalog tools.'),
      toolsets: z.array(z.string()).optional().describe('Optional toolset filter list.'),
      limit: z.number().int().min(1).max(25).optional().describe('Max tools to return.'),
    }),
    execute: async (input) =>
      runTracked('codemode_search', input as Record<string, unknown>, () =>
        backend.search({
          query: input.query,
          toolsets: input.toolsets,
          limit: input.limit,
        })
      ),
  });

  const codemodeExecuteTool = tool({
    description: readOnly
      ? 'Execute a read-only catalog tool in sandboxed read-only mode. Mutating tools are blocked.'
      : 'Execute a catalog tool. Read tools run immediately; high-impact writes stage HITL approvals.',
    inputSchema: z.object({
      tool: z.string().min(1).describe('Exact catalog tool name (e.g. whatsapp.list_threads).'),
      args: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Arguments object for the catalog tool.'),
    }),
    execute: async (input) =>
      runTracked('codemode_execute', input as Record<string, unknown>, () =>
        backend.execute({
          tool: input.tool,
          args: input.args ?? {},
          readOnly,
        })
      ),
  });

  if (readOnly) {
    READ_ONLY_CODEMODE_EXECUTE_BRAND.add(codemodeExecuteTool);
  }

  const knowledgeRecallTool = tool({
    description:
      'Recall stored workspace or personal memories relevant to a query. Read-only and scope-fenced.',
    inputSchema: z.object({
      query: z.string().min(1).describe('Search query for memory recall.'),
      limit: z.number().int().min(1).max(20).optional().describe('Max memories to return.'),
    }),
    execute: async (input) =>
      runTracked('knowledge_recall', input as Record<string, unknown>, () =>
        backend.recallMemory({ query: input.query, limit: input.limit })
      ),
  });

  if (readOnly) {
    return {
      codemode_search: codemodeSearchTool,
      codemode_execute: codemodeExecuteTool,
      knowledge_recall: knowledgeRecallTool,
    };
  }

  const knowledgeRememberTool = tool({
    description:
      'Store a durable fact, decision, or preference in the active memory scope (personal or workspace).',
    inputSchema: z.object({
      content: z.string().min(1).describe('Memory content to store.'),
      category: z.string().optional().describe('Optional category label.'),
      tags: z.array(z.string()).optional().describe('Optional tags.'),
    }),
    execute: async (input) =>
      runTracked('knowledge_remember', input as Record<string, unknown>, () =>
        backend.rememberMemory({
          content: input.content,
          category: input.category,
          tags: input.tags,
        })
      ),
  });

  return {
    codemode_search: codemodeSearchTool,
    codemode_execute: codemodeExecuteTool,
    knowledge_recall: knowledgeRecallTool,
    knowledge_remember: knowledgeRememberTool,
  };
}
