'use client';

import type { ReactNode } from 'react';
import { ThemeProvider as NextThemes, useTheme } from 'next-themes';
import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu';

/**
 * Light / dark / system. next-themes writes `data-theme` on <html> before the page paints (so no flash) and keeps
 * the choice in localStorage['theme'] per browser; globals.css reads the attribute, and the OS when there is none.
 * Artifacts in the viewer frame keep following the OS (their own origin, their own styles).
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return <NextThemes attribute="data-theme" defaultTheme="system" enableSystem disableTransitionOnChange>{children}</NextThemes>;
}

export function ThemeMenuItems() {
  const { theme = 'system', setTheme } = useTheme();
  return (
    <>
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Theme</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={theme} onValueChange={setTheme} aria-label="Theme">
        <DropdownMenuRadioItem value="system"><MonitorIcon />System</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="light"><SunIcon />Light</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="dark"><MoonIcon />Dark</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  );
}
