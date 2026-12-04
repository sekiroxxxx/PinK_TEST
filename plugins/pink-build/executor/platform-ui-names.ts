export interface PlatformUiNames {
  label: string;
  configurationTitle?: string;
  uiNames?: Record<string, { cardNames?: string[]; configurationTitles?: string[] }>;
}

export function platformCardNames(platform: PlatformUiNames): string[] {
  return [
    ...new Set([
      platform.label,
      ...Object.values(platform.uiNames ?? {}).flatMap((names) => names.cardNames ?? []),
    ]),
  ];
}

export function platformConfigurationTitles(platform: PlatformUiNames): string[] {
  return [
    ...new Set([
      platform.configurationTitle ?? platform.label,
      ...Object.values(platform.uiNames ?? {}).flatMap((names) => names.configurationTitles ?? []),
    ]),
  ];
}
