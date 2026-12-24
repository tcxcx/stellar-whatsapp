import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';

export type AiProviderName = 'google' | 'openai' | 'anthropic' | 'mock';

export const DEFAULT_MODELS = {
  google: 'google/gemini-2.5-flash',
  openai: 'openai/gpt-4.1-mini',
  anthropic: 'anthropic/claude-sonnet-4-5',
  mock: 'mock/deterministic-ops-v1',
} as const satisfies Record<AiProviderName, string>;

export interface ModelConfig {
  readonly provider?: AiProviderName;
  readonly model?: string;
  readonly googleApiKey?: string;
  readonly openaiApiKey?: string;
  readonly anthropicApiKey?: string;
  readonly env?: Record<string, string | undefined>;
}

export interface ResolvedLanguageModel {
  readonly provider: AiProviderName;
  readonly modelId: string;
  readonly fullModelId: string;
  readonly isMock: boolean;
  readonly model: LanguageModelV4;
}

export interface MockLanguageModelOptions {
  readonly modelId?: string;
  readonly responder?: (promptText: string, options: LanguageModelV4CallOptions) => string;
}

function extractLastUserText(prompt: LanguageModelV4Prompt): string {
  for (let i = prompt.length - 1; i >= 0; i -= 1) {
    const msg = prompt[i];
    if (!msg || msg.role !== 'user') continue;
    const chunks: string[] = [];
    for (const part of msg.content) {
      if (part.type === 'text') {
        chunks.push(part.text);
      }
    }
    if (chunks.length > 0) {
      return chunks.join('\n');
    }
  }
  return '';
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function createMockLanguageModel(options: MockLanguageModelOptions = {}): LanguageModelV4 {
  const modelId = options.modelId ?? 'deterministic-ops-v1';

  const generateReplyText = (callOptions: LanguageModelV4CallOptions): string => {
    const promptText = extractLastUserText(callOptions.prompt);
    if (options.responder) {
      return options.responder(promptText, callOptions);
    }
    if (!promptText.trim()) {
      return 'Ready to help with workspace operations, memory recall, and staged approvals.';
    }
    return `Deterministic mock response for: ${promptText.trim()}`;
  };

  return {
    specificationVersion: 'v4',
    provider: 'mock',
    modelId,
    supportedUrls: {},

    async doGenerate(callOptions) {
      const promptText = extractLastUserText(callOptions.prompt);
      const reply = generateReplyText(callOptions);
      const inputCount = estimateTokens(promptText);
      const outputCount = estimateTokens(reply);

      return {
        content: [{ type: 'text', text: reply }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: {
            total: inputCount,
            noCache: inputCount,
            cacheRead: 0,
            cacheWrite: 0,
          },
          outputTokens: {
            total: outputCount,
            text: outputCount,
            reasoning: 0,
          },
        },
        warnings: [],
      };
    },

    async doStream(callOptions) {
      const promptText = extractLastUserText(callOptions.prompt);
      const reply = generateReplyText(callOptions);
      const inputCount = estimateTokens(promptText);
      const outputCount = estimateTokens(reply);
      const textId = 'txt_mock_1';

      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] });
          controller.enqueue({ type: 'text-start', id: textId });
          controller.enqueue({ type: 'text-delta', id: textId, delta: reply });
          controller.enqueue({ type: 'text-end', id: textId });
          controller.enqueue({
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: {
                total: inputCount,
                noCache: inputCount,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: {
                total: outputCount,
                text: outputCount,
                reasoning: 0,
              },
            },
          });
          controller.close();
        },
      });

      return { stream };
    },
  };
}

function readEnv(
  env: Record<string, string | undefined> | undefined,
  key: string
): string | undefined {
  if (env) {
    return env[key];
  }
  if (typeof process !== 'undefined' && process.env) {
    return process.env[key];
  }
  return undefined;
}

function stripProviderPrefix(model: string, provider: AiProviderName): string {
  const prefix = `${provider}/`;
  return model.startsWith(prefix) ? model.slice(prefix.length) : model;
}

function inferProviderFromModel(model: string | undefined): AiProviderName | undefined {
  if (!model) return undefined;
  if (model.startsWith('google/')) return 'google';
  if (model.startsWith('openai/')) return 'openai';
  if (model.startsWith('anthropic/')) return 'anthropic';
  if (model.startsWith('mock/')) return 'mock';
  return undefined;
}

export function resolveLanguageModel(config: ModelConfig = {}): ResolvedLanguageModel {
  const env = config.env;
  const googleKey = config.googleApiKey ?? readEnv(env, 'GOOGLE_GENERATIVE_AI_API_KEY')?.trim();
  const openaiKey = config.openaiApiKey ?? readEnv(env, 'OPENAI_API_KEY')?.trim();
  const anthropicKey = config.anthropicApiKey ?? readEnv(env, 'ANTHROPIC_API_KEY')?.trim();

  const rawProvider = (config.provider ?? readEnv(env, 'AI_PROVIDER')?.trim())?.toLowerCase();
  const configuredModel = config.model ?? readEnv(env, 'AI_DEFAULT_MODEL')?.trim();

  let chosenProvider: AiProviderName;
  if (
    rawProvider === 'google' ||
    rawProvider === 'openai' ||
    rawProvider === 'anthropic' ||
    rawProvider === 'mock'
  ) {
    chosenProvider = rawProvider;
  } else {
    const inferred = inferProviderFromModel(configuredModel);
    if (inferred) {
      chosenProvider = inferred;
    } else if (googleKey) {
      chosenProvider = 'google';
    } else if (openaiKey) {
      chosenProvider = 'openai';
    } else if (anthropicKey) {
      chosenProvider = 'anthropic';
    } else {
      chosenProvider = 'mock';
    }
  }

  if (chosenProvider === 'google' && googleKey) {
    const fullModelId = configuredModel?.startsWith('google/')
      ? configuredModel
      : configuredModel && !configuredModel.includes('/')
        ? `google/${configuredModel}`
        : DEFAULT_MODELS.google;
    const bareId = stripProviderPrefix(fullModelId, 'google');
    const providerFactory = createGoogleGenerativeAI({ apiKey: googleKey });
    return {
      provider: 'google',
      modelId: bareId,
      fullModelId,
      isMock: false,
      model: providerFactory(bareId),
    };
  }

  if (chosenProvider === 'openai' && openaiKey) {
    const fullModelId = configuredModel?.startsWith('openai/')
      ? configuredModel
      : configuredModel && !configuredModel.includes('/')
        ? `openai/${configuredModel}`
        : DEFAULT_MODELS.openai;
    const bareId = stripProviderPrefix(fullModelId, 'openai');
    const providerFactory = createOpenAI({ apiKey: openaiKey });
    return {
      provider: 'openai',
      modelId: bareId,
      fullModelId,
      isMock: false,
      model: providerFactory(bareId),
    };
  }

  if (chosenProvider === 'anthropic' && anthropicKey) {
    const fullModelId = configuredModel?.startsWith('anthropic/')
      ? configuredModel
      : configuredModel && !configuredModel.includes('/')
        ? `anthropic/${configuredModel}`
        : DEFAULT_MODELS.anthropic;
    const bareId = stripProviderPrefix(fullModelId, 'anthropic');
    const providerFactory = createAnthropic({ apiKey: anthropicKey });
    return {
      provider: 'anthropic',
      modelId: bareId,
      fullModelId,
      isMock: false,
      model: providerFactory(bareId),
    };
  }

  const mockFullId = DEFAULT_MODELS.mock;
  const mockBareId = stripProviderPrefix(mockFullId, 'mock');
  return {
    provider: 'mock',
    modelId: mockBareId,
    fullModelId: mockFullId,
    isMock: true,
    model: createMockLanguageModel({ modelId: mockBareId }),
  };
}
