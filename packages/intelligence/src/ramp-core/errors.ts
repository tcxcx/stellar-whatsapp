export class ProviderNotConfiguredError extends Error {
  readonly code = 'PROVIDER_NOT_CONFIGURED' as const;
  readonly provider: string;
  readonly missingEnvVars: readonly string[];

  constructor(provider: string, missingEnvVars: readonly string[], detail?: string) {
    const missing = missingEnvVars.join(', ');
    super(
      detail ?? `${provider} is not configured. Missing required environment variables: ${missing}.`
    );
    this.name = 'ProviderNotConfiguredError';
    this.provider = provider;
    this.missingEnvVars = [...missingEnvVars];
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isProviderNotConfiguredError(error: unknown): error is ProviderNotConfiguredError {
  return error instanceof ProviderNotConfiguredError;
}
