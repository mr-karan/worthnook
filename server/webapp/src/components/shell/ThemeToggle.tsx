import { Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTheme } from "./ThemeProvider";

export function ThemeToggle({
  iconOnly = false,
  className,
}: {
  iconOnly?: boolean;
  className?: string;
}) {
  const { theme, toggle } = useTheme();
  const Icon = theme === "dark" ? Sun : Moon;
  const label = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

  if (iconOnly) {
    return (
      <Button variant="ghost" size="icon" className={className} onClick={toggle} aria-label={label}>
        <Icon />
      </Button>
    );
  }

  return (
    <Button variant="ghost" className={className} onClick={toggle} aria-label={label}>
      <Icon data-icon="inline-start" />
      {theme === "dark" ? "Light theme" : "Dark theme"}
    </Button>
  );
}
