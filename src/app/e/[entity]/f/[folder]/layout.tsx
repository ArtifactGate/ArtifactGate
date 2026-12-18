/** The folder page plus a slot for the share dialog (intercepted /share route). */
export default function FolderLayout({ children, modal }: LayoutProps<'/e/[entity]/f/[folder]'>) {
  return <>{children}{modal}</>;
}
