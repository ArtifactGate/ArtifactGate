import { redirectLegacyArtifact } from '@/web/legacy';

export default async function LegacyArtifactPage({ params, searchParams }: PageProps<'/a/[id]'>) {
  return redirectLegacyArtifact((await params).id, '', await searchParams);
}
