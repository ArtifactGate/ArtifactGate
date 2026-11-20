/** The artifact page plus a slot for the share dialog (intercepted /share route). */
export default function ArtifactLayout({ children, modal }: LayoutProps<'/e/[entity]/a/[artifact]'>) {
  return <>{children}{modal}</>;
}
