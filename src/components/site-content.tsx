import { createContext, useContext, type ReactNode } from 'react';
import { DEFAULT_CHROME, type SiteChrome, type SiteImage } from '@/lib/content';

const SiteContentContext = createContext<SiteChrome>(DEFAULT_CHROME);

export function SiteContentProvider({ value, children }: { value: SiteChrome; children: ReactNode }) {
  return <SiteContentContext.Provider value={value}>{children}</SiteContentContext.Provider>;
}

export const useSiteChrome = () => useContext(SiteContentContext);

/** The image currently assigned to a replaceable slot (managed in the dashboard). */
export function useSiteImage(slot: string): SiteImage {
  const { media } = useSiteChrome();
  return media[slot] ?? { url: '', alt: '' };
}
