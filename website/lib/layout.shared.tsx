import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
import { appName, repoUrl } from './shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/docs/assets/brand/worthnook-mark.svg" alt="" width={20} height={20} />
          <span className="font-medium">{appName}</span>
        </>
      ),
    },
    githubUrl: repoUrl,
  };
}
