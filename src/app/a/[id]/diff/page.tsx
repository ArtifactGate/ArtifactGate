import { redirectLegacyArtifact } from '@/web/legacy';

export default async function LegacyDiffPage({ params, searchParams }: PageProps<'/a/[id]/diff'>) {
  return redirectLegacyArtifact((await params).id, '/diff', await searchParams);
}
