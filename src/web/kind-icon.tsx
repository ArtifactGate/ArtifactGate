import { ArrowDownIcon, FolderClosedIcon, FolderIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Format badge for an artifact: solid pill, dark bold text. HTML = orange, MD = sky with a down arrow
 * (the Markdown mark), FILE = zinc. Colors per docs/design.md §2.2; the same in light and dark mode (solid fills).
 */
export function KindBadge({ kind, className }: { kind: 'html' | 'markdown' | 'file'; className?: string }) {
  if (kind === 'file') {
    return (
      <span role="img" aria-label="File artifact" className={cn('inline-flex h-[18px] shrink-0 items-center rounded-full bg-zinc-300 px-2 text-[10px] font-extrabold leading-none tracking-wide text-zinc-950', className)}>
        FILE
      </span>
    );
  }
  const html = kind === 'html';
  return (
    <span
      role="img"
      aria-label={html ? 'HTML artifact' : 'Markdown artifact'}
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-full px-2 text-[10px] font-extrabold leading-none tracking-wide text-zinc-950',
        html ? 'bg-[#FB923C]' : 'bg-[#38BDF8]',
        className,
      )}
    >
      {html ? 'HTML' : <>MD<ArrowDownIcon aria-hidden size={11} strokeWidth={3.5} /></>}
    </span>
  );
}

/** Kind marker before a title in lists: format badge for artifacts, muted folder for projects and folders. */
export function KindIcon({ kind, className }: { kind: 'html' | 'markdown' | 'file' | 'project' | 'folder'; className?: string }) {
  if (kind === 'folder') {
    return <FolderClosedIcon role="img" aria-label="Folder" size={16} strokeWidth={1.5} className={cn('shrink-0 text-primary', className)} />;
  }
  if (kind === 'project') {
    return <FolderIcon role="img" aria-label="Project" size={16} strokeWidth={1.5} className={cn('shrink-0 text-muted-foreground', className)} />;
  }
  return <KindBadge kind={kind} className={className} />;
}
