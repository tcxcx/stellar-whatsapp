import { scrubPii } from '@stellar-whatsapp/intelligence';
import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';

function describe(error: unknown, causes = 3): Record<string, unknown> | undefined {
  if (error === undefined) return;
  if (!(error instanceof Error)) return { name: typeof error };
  return {
    name: error.name,
    // A parser quotes the text it was given, and that text may come from a customer.
    message: error instanceof SyntaxError ? undefined : scrubPii(error.message).slice(0, 500),
    at: error.stack
      ?.split('\n')
      .filter((line) => /^\s*at /.test(line))
      .slice(0, 6)
      .map((line) => scrubPii(line.trim())),
    cause: causes ? describe(error.cause, causes - 1) : undefined,
  };
}

/** Writes one line for an operator. The fields must not hold customer data. */
export function reportFailure(
  event: string,
  fields: Record<string, string | number | undefined>,
  error?: unknown
) {
  console.error(JSON.stringify({ event, ...fields, error: describe(error) }));
}

/** Set `c.error` in a route that answers a failure by itself, so that its cause is logged too. */
export async function reportFailedRequest(c: Context, traceId: string) {
  const { status, headers } = c.res;
  if (status < 500) return;
  const route = matchedRoutes(c)
    .filter(({ path }) => !path.endsWith('*'))
    .at(-1)?.path;
  const body = headers.get('content-type')?.includes('json')
    ? await c.res
        .clone()
        .json()
        .catch(() => null)
    : null;
  const code = typeof body?.code === 'string' ? body.code : undefined;
  reportFailure('request_failed', { traceId, method: c.req.method, route, status, code }, c.error);
}
