/** The project page plus a slot for the share dialog (intercepted /share route). */
export default function ProjectLayout({ children, modal }: LayoutProps<'/e/[entity]/p/[project]'>) {
  return <>{children}{modal}</>;
}
