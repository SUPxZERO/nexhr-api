/**
 * Unified WCAG 2.1 AA contrast math, v4 theme-preset surface guards,
 * deterministic RGB-luminance token derivation, and tenant asset key validation.
 * Layer-safe: zero database, HTTP framework, or ORM imports.
 */

export const V4_THEME_PRESET_IDS = [
  'nordic-pine',
  'cobalt-ledger',
  'jade-carbon',
  'marine-amber',
  'swiss-vermilion',
] as const;

export type V4ThemePresetId = (typeof V4_THEME_PRESET_IDS)[number];

export interface ThemePresetSurfaces {
  readonly id: V4ThemePresetId;
  readonly lightElevatedHex: string;
  readonly lightCanvasHex: string;
  readonly darkSurfaceHex: string;
  readonly defaultPrimaryHex: string;
}

/**
 * Canonical DESIGN.md v4.0.0 light & dark surface definitions across all 5 curated presets.
 */
export const V4_PRESET_SURFACES: Readonly<
  Record<V4ThemePresetId, ThemePresetSurfaces>
> = {
  'nordic-pine': {
    id: 'nordic-pine',
    lightElevatedHex: '#FFFFFF',
    lightCanvasHex: '#F7F8F7',
    darkSurfaceHex: '#121B18',
    defaultPrimaryHex: '#1D5E4C',
  },
  'cobalt-ledger': {
    id: 'cobalt-ledger',
    lightElevatedHex: '#FFFFFF',
    lightCanvasHex: '#F7F8FA',
    darkSurfaceHex: '#111A2C',
    defaultPrimaryHex: '#1D4ED8',
  },
  'jade-carbon': {
    id: 'jade-carbon',
    lightElevatedHex: '#FFFFFF',
    lightCanvasHex: '#F8F9F8',
    darkSurfaceHex: '#141518',
    defaultPrimaryHex: '#047857',
  },
  'marine-amber': {
    id: 'marine-amber',
    lightElevatedHex: '#FFFFFF',
    lightCanvasHex: '#F7F8FA',
    darkSurfaceHex: '#0E1B2D',
    defaultPrimaryHex: '#123B6D',
  },
  'swiss-vermilion': {
    id: 'swiss-vermilion',
    lightElevatedHex: '#FFFFFF',
    lightCanvasHex: '#F8F8F8',
    darkSurfaceHex: '#121212',
    defaultPrimaryHex: '#C2271D',
  },
} as const;

export const DEFAULT_V4_PRESET_ID: V4ThemePresetId = 'nordic-pine';
export const LIGHT_SURFACE_HEX = '#FFFFFF';
/** Flagship Nordic Pine dark base (replaces legacy v3 #141219). */
export const DARK_SURFACE_HEX = V4_PRESET_SURFACES['nordic-pine'].darkSurfaceHex;
export const WCAG_AA_NORMAL_CONTRAST = 4.5;
export const WCAG_AA_UI_CONTRAST = 3.0;
const DARK_TARGET_AAA_CONTRAST = 7.0;

const HEX_6_STRICT_REGEX = /^#[0-9A-Fa-f]{6}$/;
const HEX_6_LOOSE_REGEX = /^#?([0-9A-Fa-f]{6})$/;
const SAFE_RELATIVE_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export interface BrandTokenBundle {
  readonly primary: string;
  readonly primaryHover: string;
  readonly accentSubtle: string;
  readonly accentText: string;
  readonly accentForeground: string;
  readonly primaryDark: string;
  readonly primaryHoverDark: string;
  readonly accentSubtleDark: string;
  readonly accentTextDark: string;
  readonly accentForegroundDark: string;
}

export interface TenantBrandingInput {
  primaryHex?: string | null;
  logoObjectKey?: string | null;
  stampObjectKey?: string | null;
  defaultPreset?: string | null;
}

export interface TenantBrandingValidationResult {
  valid: boolean;
  presetId?: V4ThemePresetId;
  primaryHex?: string;
  lightRatio?: number;
  lightCanvasRatio?: number;
  darkHex?: string;
  darkRatio?: number;
  hoverHex?: string;
  hoverDarkHex?: string;
  subtleHex?: string;
  subtleDarkHex?: string;
  accentTextHex?: string;
  accentTextDarkHex?: string;
  accentForegroundHex?: string;
  accentForegroundDarkHex?: string;
  tokens?: BrandTokenBundle;
  suggestedPrimaryHex?: string;
  error?: string;
}

interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const WHITE_RGB: RgbColor = { r: 255, g: 255, b: 255 };
const BLACK_RGB: RgbColor = { r: 0, g: 0, b: 0 };

/**
 * Strict 6-digit hex validator (requires leading `#`).
 */
export function isValidHex6(value: string): boolean {
  return HEX_6_STRICT_REGEX.test(value);
}

export function normalizeHex6(value: string): string | null {
  const match = HEX_6_LOOSE_REGEX.exec(value.trim());
  return match ? `#${match[1].toUpperCase()}` : null;
}

export function isV4ThemePresetId(value: unknown): value is V4ThemePresetId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(V4_PRESET_SURFACES, value)
  );
}

function hexToRgb(hex: string): RgbColor {
  const norm = normalizeHex6(hex);
  if (!norm) {
    throw new Error(`Invalid 6-digit hex color: ${hex}`);
  }
  const value = parseInt(norm.slice(1), 16);
  return {
    r: (value >> 16) & 0xff,
    g: (value >> 8) & 0xff,
    b: value & 0xff,
  };
}

function rgbToHex({ r, g, b }: RgbColor): string {
  const clampByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${clampByte(r)}${clampByte(g)}${clampByte(b)}`.toUpperCase();
}

function mixRgb(base: RgbColor, target: RgbColor, targetWeight: number): RgbColor {
  const w = Math.max(0, Math.min(1, targetWeight));
  return {
    r: base.r + (target.r - base.r) * w,
    g: base.g + (target.g - base.g) * w,
    b: base.b + (target.b - base.b) * w,
  };
}

function srgbChannelToLinear(channel8bit: number): number {
  const normalized = channel8bit / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : Math.pow((normalized + 0.055) / 1.055, 2.4);
}

/**
 * Exact WCAG 2.1 relative luminance for a 6-digit hex color (range 0..1).
 */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

/**
 * Exact WCAG 2.1 contrast ratio between two 6-digit hex colors (range 1..21).
 */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function roundRatio(ratio: number): number {
  return Math.round(ratio * 100) / 100;
}

function resolveTargetSurfaces(presetId?: V4ThemePresetId): {
  lightSurfaces: readonly string[];
  darkSurfaces: readonly string[];
  anchorDarkHex: string;
} {
  if (presetId && isV4ThemePresetId(presetId)) {
    const preset = V4_PRESET_SURFACES[presetId];
    return {
      lightSurfaces: [preset.lightElevatedHex, preset.lightCanvasHex],
      darkSurfaces: [preset.darkSurfaceHex],
      anchorDarkHex: preset.darkSurfaceHex,
    };
  }
  const all = Object.values(V4_PRESET_SURFACES);
  return {
    lightSurfaces: Array.from(
      new Set(all.flatMap((p) => [p.lightElevatedHex, p.lightCanvasHex])),
    ),
    darkSurfaces: Array.from(new Set(all.map((p) => p.darkSurfaceHex))),
    anchorDarkHex: DARK_SURFACE_HEX,
  };
}

function minContrastAgainst(hex: string, surfaces: readonly string[]): number {
  let worst = 21;
  for (const surface of surfaces) {
    const ratio = contrastRatio(hex, surface);
    if (ratio < worst) worst = ratio;
  }
  return worst;
}

function pickBestForeground(backgroundHex: string): string {
  const whiteRatio = contrastRatio(backgroundHex, '#FFFFFF');
  const darkRatio = contrastRatio(backgroundHex, '#121212');
  return whiteRatio >= darkRatio ? '#FFFFFF' : '#121212';
}

/**
 * Deterministic RGB-luminance step search returning the nearest AA-compliant
 * shade (>= 4.5:1 against worst-case light elevated & canvas surfaces for the
 * given v4 preset, or across all 5 v4 presets when `presetId` is omitted).
 * Returns `null` if `hex` is not a valid 6-digit hex color.
 */
export function snapToAccessibleShade(
  hex: string,
  presetId?: V4ThemePresetId,
): string | null {
  const normalized = normalizeHex6(hex);
  if (!normalized) return null;

  const { lightSurfaces } = resolveTargetSurfaces(presetId);
  if (minContrastAgainst(normalized, lightSurfaces) >= WCAG_AA_NORMAL_CONTRAST) {
    return normalized;
  }

  const baseRgb = hexToRgb(normalized);
  for (let step = 1; step <= 200; step += 1) {
    const candidateHex = rgbToHex(mixRgb(baseRgb, BLACK_RGB, step / 200));
    if (minContrastAgainst(candidateHex, lightSurfaces) >= WCAG_AA_NORMAL_CONTRAST) {
      return candidateHex;
    }
  }
  return '#121212';
}

/**
 * Derives the complete DESIGN.md v4 light & dark CSS token bundle from a valid
 * primary hex using deterministic RGB luminance mixing (parity with `nexhr-web/src/lib/contrast.ts`).
 */
export function deriveBrandTokenBundle(
  primaryHex: string,
  presetId?: V4ThemePresetId,
): BrandTokenBundle {
  const primary = normalizeHex6(primaryHex);
  if (!primary) {
    throw new Error(`Invalid 6-digit hex color: ${primaryHex}`);
  }

  const { lightSurfaces, darkSurfaces, anchorDarkHex } =
    resolveTargetSurfaces(presetId);
  const baseRgb = hexToRgb(primary);
  const anchorDarkRgb = hexToRgb(anchorDarkHex);

  const primaryHover = rgbToHex(mixRgb(baseRgb, BLACK_RGB, 0.12));
  const accentSubtle = rgbToHex(mixRgb(baseRgb, WHITE_RGB, 0.92));

  // Light accent text must achieve >= 4.5:1 against both light surfaces and accentSubtle
  const lightTextSurfaces = [...lightSurfaces, accentSubtle];
  let accentText = rgbToHex(mixRgb(baseRgb, BLACK_RGB, 0.14));
  if (minContrastAgainst(accentText, lightTextSurfaces) < WCAG_AA_NORMAL_CONTRAST) {
    for (let step = 16; step <= 100; step += 2) {
      const candidate = rgbToHex(mixRgb(baseRgb, BLACK_RGB, step / 100));
      accentText = candidate;
      if (minContrastAgainst(candidate, lightTextSurfaces) >= WCAG_AA_NORMAL_CONTRAST) {
        break;
      }
    }
  }
  const accentForeground = pickBestForeground(primary);

  // Dark primary: lighten deterministically toward white until >= 7.0:1 against worst dark surface
  let darkRgb = baseRgb;
  let primaryDark = primary;
  if (minContrastAgainst(primaryDark, darkSurfaces) < DARK_TARGET_AAA_CONTRAST) {
    for (let step = 2; step <= 96; step += 2) {
      const candidateRgb = mixRgb(baseRgb, WHITE_RGB, step / 100);
      const candidateHex = rgbToHex(candidateRgb);
      darkRgb = candidateRgb;
      primaryDark = candidateHex;
      if (minContrastAgainst(candidateHex, darkSurfaces) >= DARK_TARGET_AAA_CONTRAST) {
        break;
      }
    }
  }

  const primaryHoverDark = rgbToHex(mixRgb(darkRgb, WHITE_RGB, 0.08));
  const accentSubtleDark = rgbToHex(mixRgb(anchorDarkRgb, baseRgb, 0.2));

  // Dark accent text must achieve >= 4.5:1 against dark surfaces AND accentSubtleDark
  const darkTextSurfaces = [...darkSurfaces, accentSubtleDark];
  let accentTextDark = primaryDark;
  if (minContrastAgainst(accentTextDark, darkTextSurfaces) < WCAG_AA_NORMAL_CONTRAST) {
    for (let step = 4; step <= 96; step += 2) {
      const candidate = rgbToHex(mixRgb(darkRgb, WHITE_RGB, step / 100));
      accentTextDark = candidate;
      if (minContrastAgainst(candidate, darkTextSurfaces) >= WCAG_AA_NORMAL_CONTRAST) {
        break;
      }
    }
  }
  const accentForegroundDark = pickBestForeground(primaryDark);

  return {
    primary,
    primaryHover,
    accentSubtle,
    accentText,
    accentForeground,
    primaryDark,
    primaryHoverDark,
    accentSubtleDark,
    accentTextDark,
    accentForegroundDark,
  };
}

function hasControlCharOrBackslash(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
}

export function isSafeAssetObjectKey(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || hasControlCharOrBackslash(trimmed) || trimmed.includes('..')) {
    return false;
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('file:')
  ) {
    return false;
  }

  if (lower.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' && parsed.hostname.length > 0;
    } catch {
      return false;
    }
  }

  if (trimmed.includes('://') || trimmed.startsWith('/') || trimmed.includes('//')) {
    return false;
  }

  return SAFE_RELATIVE_KEY_REGEX.test(trimmed);
}

/**
 * Validates tenant branding inputs (`primaryHex`, `logoObjectKey`, `stampObjectKey`,
 * optional `defaultPreset`) against worst-case DESIGN.md v4 light & dark surfaces,
 * returning the complete accessible token bundle or nearest AA-compliant suggestion.
 */
export function validateTenantBranding(
  branding: TenantBrandingInput,
): TenantBrandingValidationResult {
  const rawLogo = branding.logoObjectKey;
  if (typeof rawLogo === 'string' && rawLogo.trim().length > 0) {
    if (!isSafeAssetObjectKey(rawLogo)) {
      return {
        valid: false,
        error:
          'Invalid logoObjectKey: must be a safe relative storage key or https:// URL without traversal or unsafe schemes.',
      };
    }
  }

  const rawStamp = branding.stampObjectKey;
  if (typeof rawStamp === 'string' && rawStamp.trim().length > 0) {
    if (!isSafeAssetObjectKey(rawStamp)) {
      return {
        valid: false,
        error:
          'Invalid stampObjectKey: must be a safe relative storage key or https:// URL without traversal or unsafe schemes.',
      };
    }
  }

  let resolvedPreset: V4ThemePresetId | undefined;
  if (
    typeof branding.defaultPreset === 'string' &&
    branding.defaultPreset.trim().length > 0
  ) {
    const candidate = branding.defaultPreset.trim();
    if (!isV4ThemePresetId(candidate)) {
      return {
        valid: false,
        error: `Invalid defaultPreset "${candidate}": must be one of ${V4_THEME_PRESET_IDS.join(', ')}.`,
      };
    }
    resolvedPreset = candidate;
  }

  const rawPrimary = branding.primaryHex;
  if (rawPrimary === undefined || rawPrimary === null || rawPrimary.trim() === '') {
    return resolvedPreset ? { valid: true, presetId: resolvedPreset } : { valid: true };
  }

  const primaryHex = rawPrimary.trim().toUpperCase();
  if (!isValidHex6(primaryHex)) {
    return {
      valid: false,
      error: `Invalid primaryHex "${rawPrimary}": must be a strict 6-digit hex color (e.g. #1D5E4C).`,
    };
  }

  const { lightSurfaces, darkSurfaces } = resolveTargetSurfaces(resolvedPreset);
  const lightWhiteRatio = contrastRatio(primaryHex, LIGHT_SURFACE_HEX);
  const worstLightRatio = minContrastAgainst(primaryHex, lightSurfaces);

  if (worstLightRatio < WCAG_AA_NORMAL_CONTRAST) {
    const suggestedPrimaryHex =
      snapToAccessibleShade(primaryHex, resolvedPreset) ?? undefined;
    return {
      valid: false,
      ...(resolvedPreset ? { presetId: resolvedPreset } : {}),
      primaryHex,
      lightRatio: roundRatio(lightWhiteRatio),
      lightCanvasRatio: roundRatio(worstLightRatio),
      suggestedPrimaryHex,
      error: `Primary color ${primaryHex} has insufficient contrast (${roundRatio(worstLightRatio)}:1 worst-case light) against v4 light surfaces; minimum is ${WCAG_AA_NORMAL_CONTRAST}:1.${suggestedPrimaryHex ? ` Suggested AA shade: ${suggestedPrimaryHex}.` : ''}`,
    };
  }

  const tokens = deriveBrandTokenBundle(primaryHex, resolvedPreset);
  const worstDarkRatio = minContrastAgainst(tokens.primaryDark, darkSurfaces);

  return {
    valid: true,
    ...(resolvedPreset ? { presetId: resolvedPreset } : {}),
    primaryHex: tokens.primary,
    lightRatio: roundRatio(lightWhiteRatio),
    lightCanvasRatio: roundRatio(worstLightRatio),
    darkHex: tokens.primaryDark,
    darkRatio: roundRatio(worstDarkRatio),
    hoverHex: tokens.primaryHover,
    hoverDarkHex: tokens.primaryHoverDark,
    subtleHex: tokens.accentSubtle,
    subtleDarkHex: tokens.accentSubtleDark,
    accentTextHex: tokens.accentText,
    accentTextDarkHex: tokens.accentTextDark,
    accentForegroundHex: tokens.accentForeground,
    accentForegroundDarkHex: tokens.accentForegroundDark,
    tokens,
  };
}
