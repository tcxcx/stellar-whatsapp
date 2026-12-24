import { OneTapApproveSheet } from '@/components/one-tap-approve';

interface ApprovePageProps {
  readonly params: Promise<{ intentId: string }>;
  readonly searchParams: Promise<{ token?: string }>;
}

export default async function ApprovePage({ params, searchParams }: ApprovePageProps) {
  const [{ intentId }, query] = await Promise.all([params, searchParams]);
  return <OneTapApproveSheet intentId={intentId} token={query.token ?? ''} />;
}
