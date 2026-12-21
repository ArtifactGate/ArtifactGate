import { folderTitle } from '@/web/titles';
import { folderIdBySlug } from '@/domain/folders';
import { folderPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { SharePage } from '@/web/share/share-page';

export async function generateMetadata({ params }: PageProps<'/e/[entity]/f/[folder]/share'>) {
  const { entity, folder } = await params;
  return folderTitle(entity, folder, 'Share · ');
}

export default async function FolderSharePage({ params }: PageProps<'/e/[entity]/f/[folder]/share'>) {
  const { entity, folder } = await params;
  const user = await requireUser(`${folderPath(entity, folder)}/share`);
  const id = await orNotFound(folderIdBySlug(await getCtx(), entity, folder));
  return <SharePage type="folder" id={id} user={user} />;
}
