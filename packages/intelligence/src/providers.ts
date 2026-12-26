import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider';

export type { LanguageModelV4, LanguageModelV4CallOptions };

export type AiProviderName = 'google' | 'openai' | 'anthropic';

export const DEFAULT_MODELS = {
  google: 'google/gemini-2.5-flash',
  openai: 'openai/gpt-4.1-mini',
  anthropic: 'anthropic/claude-sonnet-4-5',
} as const satisfies Record<AiProviderName, string>;

export class AiProviderNotConfiguredError extends Error {
  readonly code = 'PROVIDER_NOT_CONFIGURED' as const;
  readonly provider = 'AI_PROVIDER' as const;
  readonly missingEnvVars: readonly string[];

  constructor(missingEnvVars: readonly string[], detail?: string) {
    const missing = missingEnvVars.join(', ');
    super(
      detail ?? `AI_PROVIDER is not configured. Missing required environment variables: ${missing}.`
    );
    this.name = 'AiProviderNotConfiguredError';
    this.missingEnvVars = [...missingEnvVars];
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isAiProviderNotConfiguredError(
  error: unknown
): error is AiProviderNotConfiguredError {
  return error instanceof AiProviderNotConfiguredError;
}

export interface ModelConfig {
  readonly provider?: AiProviderName;
  readonly model?: string;
  readonly googleApiKey?: string;
  readonly openaiApiKey?: string;
  readonly anthropicApiKey?: string;
  readonly customModel?: LanguageModelV4;
  readonly env?: Record<string, string | undefined>;
}

export interface ResolvedLanguageModel {
  readonly provider: AiProviderName;
  readonly modelId: string;
  readonly fullModelId: string;
  readonly model: LanguageModelV4;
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
  return undefined;
}

export function resolveLanguageModel(config: ModelConfig = {}): ResolvedLanguageModel {
  const env = config.env;
  const googleKey = config.googleApiKey ?? readEnv(env, 'GOOGLE_GENERATIVE_AI_API_KEY')?.trim();
  const openaiKey = config.openaiApiKey ?? readEnv(env, 'OPENAI_API_KEY')?.trim();
  const anthropicKey = config.anthropicApiKey ?? readEnv(env, 'ANTHROPIC_API_KEY')?.trim();

  const rawProvider = (config.provider ?? readEnv(env, 'AI_PROVIDER')?.trim())?.toLowerCase();
  const configuredModel = config.model ?? readEnv(env, 'AI_DEFAULT_MODEL')?.trim();

  if (config.customModel) {
    const provider: AiProviderName =
      rawProvider === 'google' || rawProvider === 'openai' || rawProvider === 'anthropic'
        ? rawProvider
        : (inferProviderFromModel(configuredModel) ?? 'google');
    const bareId = configuredModel ? stripProviderPrefix(configuredModel, provider) : 'custom';
    return {
      provider,
      modelId: bareId,
      fullModelId: `${provider}/${bareId}`,
      model: config.customModel,
    };
  }

  let chosenProvider: AiProviderName | undefined;
  if (rawProvider === 'google' || rawProvider === 'openai' || rawProvider === 'anthropic') {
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
    }
  }

  if (chosenProvider === 'google') {
    if (!googleKey) {
      throw new AiProviderNotConfiguredError(['GOOGLE_GENERATIVE_AI_API_KEY']);
    }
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
      model: providerFactory(bareId),
    };
  }

  if (chosenProvider === 'openai') {
    if (!openaiKey) {
      throw new AiProviderNotConfiguredError(['OPENAI_API_KEY']);
    }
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
      model: providerFactory(bareId),
    };
  }

  if (chosenProvider === 'anthropic') {
    if (!anthropicKey) {
      throw new AiProviderNotConfiguredError(['ANTHROPIC_API_KEY']);
    }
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
      model: providerFactory(bareId),
    };
  }

  throw new AiProviderNotConfiguredError([
    'GOOGLE_GENERATIVE_AI_API_KEY',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
  ]);
}
