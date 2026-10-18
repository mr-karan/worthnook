import { HomeLayout } from 'fumadocs-ui/layouts/home';
import { baseOptions } from '@/lib/layout.shared';
import { demoUrl } from '@/lib/shared';

export default function Layout({ children }: LayoutProps<'/'>) {
  return <HomeLayout
      {...baseOptions()}
      links={[
        { text: 'Docs', url: '/docs/', active: 'nested-url' },
        { text: 'Demo', url: demoUrl, external: true },
      ]}
    >{children}</HomeLayout>;
}
