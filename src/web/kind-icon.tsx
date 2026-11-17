import { FileCodeIcon, FileTextIcon, FolderIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

// Colors from docs/design.md §2.2 (format badges): HTML orange, Markdown teal. Icons per §7.
const KINDS = {
  html: { Icon: FileCodeIcon, label: 'HTML artifact', color: 'text-[#EA580C] dark:text-[#FB923C]' },
  markdown: { Icon: FileTextIcon, label: 'Markdown artifact', color: 'text-[#0D9488] dark:text-[#2DD4BF]' },
  project: { Icon: FolderIcon, label: 'Project', color: 'text-muted-foreground' },
} as const;

/** File-type icon shown before a title (replaces a separate "Kind" column/badge). Labelled for screen readers. */
export function KindIcon({ kind, className }: { kind: keyof typeof KINDS; className?: string }) {
  const { Icon, label, color } = KINDS[kind];
  return <Icon role="img" aria-label={label} size={16} strokeWidth={1.5} className={cn('shrink-0', color, className)} />;
}
