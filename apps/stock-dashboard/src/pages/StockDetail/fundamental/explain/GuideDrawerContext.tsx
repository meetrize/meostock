import { createContext, useContext } from 'react';

export type GuideDrawerApi = {
  openGuide: (moduleId?: string) => void;
  closeGuide: () => void;
};

export const GuideDrawerContext = createContext<GuideDrawerApi | null>(null);

export function useGuideDrawer(): GuideDrawerApi | null {
  return useContext(GuideDrawerContext);
}
