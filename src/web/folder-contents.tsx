import Link from 'next/link';
import { FolderPlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { countVersions, type ArtifactSummary } from '@/domain/artifacts';
import type { Ctx } from '@/domain/ctx';
import type { Folder } from '@/domain/folders';
import { artifactPath, folderPath } from '@/domain/locate';
import { tagsFor } from '@/domain/tags';
import { createFolderForm } from '@/web/actions';
import { KindIcon } from '@/web/kind-icon';
import { Empty, Field } from '@/web/page';
import { fmtDate } from '@/web/session';
import { TagList } from '@/web/tags';
import { ActionForm } from '@/web/ui';

/**
 * One table for a project root or a folder: its folders first (by name), then its artifacts. Callers pass rows already
 * listed through the access-checked domain functions.
 */
export async function FolderContents({ ctx, entitySlug, folders, artifacts, empty }: {
  ctx: Ctx; entitySlug: string; folders: Folder[]; artifacts: ArtifactSummary[]; empty: string;
}) {
  if (!folders.length && !artifacts.length) return <Empty>{empty}</Empty>;
  const versions = await countVersions(ctx, artifacts.map((a) => a.id));
  const tags = await tagsFor(ctx, artifacts.map((a) => ({ type: 'artifact' as const, id: a.id })));
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead className="w-28 text-right">Versions</TableHead>
          <TableHead className="w-36 text-right">Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {folders.map((f) => (
          <TableRow key={f.id}>
            <TableCell colSpan={3}>
              <span className="flex min-w-0 items-center gap-2"><KindIcon kind="folder" /><Link className="truncate font-medium hover:underline" href={folderPath(entitySlug, f.slug)}>{f.name}</Link></span>
            </TableCell>
          </TableRow>
        ))}
        {artifacts.map((a) => (
          <TableRow key={a.id}>
            <TableCell>
              <div className="grid min-w-0 gap-1">
                <span className="flex min-w-0 items-center gap-2"><KindIcon kind={a.kind} /><Link className="truncate font-medium hover:underline" href={artifactPath(entitySlug, a.slug)}>{a.title}</Link></span>
                <TagList tags={tags.get(`artifact:${a.id}`) ?? []} />
              </div>
            </TableCell>
            <TableCell data-label="Versions" className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{versions.get(a.id) ?? 0}</TableCell>
            <TableCell data-label="Updated" className="whitespace-nowrap text-right tabular-nums text-muted-foreground">{fmtDate(a.updated_at)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** "New folder" for editors: at a project's root (`projectId`) or inside a top-level folder (`parentId`). */
export function NewFolderButton({ projectId, parentId, label = 'New folder' }: { projectId?: string; parentId?: string; label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild><Button variant="outline"><FolderPlusIcon />{label}</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <ActionForm action={createFolderForm} className="grid gap-3">
          {projectId && <input type="hidden" name="projectId" value={projectId} />}
          {parentId && <input type="hidden" name="parentId" value={parentId} />}
          <Field label="Folder name" htmlFor="new-folder-name" hint="You own the folder and can share it on its own.">
            <Input id="new-folder-name" name="name" required maxLength={200} autoComplete="off" />
          </Field>
          <Button type="submit" size="sm" className="justify-self-start">Create</Button>
        </ActionForm>
      </PopoverContent>
    </Popover>
  );
}
