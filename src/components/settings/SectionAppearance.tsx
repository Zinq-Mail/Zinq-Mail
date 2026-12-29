"use client";

import { useTranslations } from "next-intl";
import {
  applyStarlightAppearance,
  lookFromSaved,
  type StarlightMode,
  type StarlightPalette,
} from "@/lib/themes";
import type { UserPreferences } from "@/lib/settings/preferences";
import { AppearanceControls } from "@/components/AppearanceControls";
import { SectionHeader } from "./SettingsUi";

export function SectionAppearance({
  prefs,
  onChange,
}: {
  prefs: UserPreferences;
  onChange: (patch: Partial<UserPreferences>) => void;
}) {
  const t = useTranslations("settings");
  const { palette, mode } = lookFromSaved(prefs);

  // A preview until Save, so Discard brings the old look back.
  function handleMode(next: StarlightMode) {
    const themeId = applyStarlightAppearance(palette, next, { persist: false });
    onChange({ themeId, followSystemDark: next === "system", appearanceMode: next });
  }

  function handlePalette(next: StarlightPalette) {
    const themeId = applyStarlightAppearance(next, mode, { persist: false });
    onChange({ themeId, followSystemDark: mode === "system", appearanceMode: mode });
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title={t("appearance")}
        description={t("coloursLightOrDarkAnd")}
      />

      <div className="max-w-md">
        <AppearanceControls
          motion={prefs.motion}
          onChangeMotion={(motion) => onChange({ motion })}
          mode={mode}
          palette={palette}
          density={prefs.density}
          textSize={prefs.textSize === "xlarge" ? "large" : prefs.textSize}
          onChangeMode={handleMode}
          onChangePalette={handlePalette}
          onChangeDensity={(density) => onChange({ density })}
          onChangeTextSize={(textSize) => onChange({ textSize })}
        />
      </div>
    </div>
  );
}
