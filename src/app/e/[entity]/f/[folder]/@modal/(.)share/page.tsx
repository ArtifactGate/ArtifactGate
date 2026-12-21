import { folderIdBySlug } from '@/domain/folders';
import { folderPath } from '@/domain/locate';
import { getCtx } from '@/runtime';
import { orNotFound, requireUser } from '@/web/session';
import { ShareDialog } from '@/web/share/share-dialog';

/** Share opened from the folder page: a dialog over it. A direct load of /share renders the full page instead. */
export default async function FolderShareDialog({ params }: PageProps<'/e/[entity]/f/[folder]/share'>) {
  const { entity, folder } = await params;
  const user = await requireUser(`${folderPath(entity, folder)}/share`);
  const ctx = await getCtx();
  const id = await orNotFound(folderIdBySlug(ctx, entity, folder));
  return <ShareDialog target={{ type: 'folder', id }} user={user} link={`${ctx.config.appUrl}${folderPath(entity, folder)}`} />;
}
