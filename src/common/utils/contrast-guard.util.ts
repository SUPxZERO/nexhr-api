/**
 * Pure WCAG 2.1 contrast math and tenant branding guard utilities.
 * Layer-safe: no database, HTTP framework, or ORM imports.
 */

export const LIGHT_SURFACE_HEX = '#FFFFFF';
export const DARK_SURFACE_HEX = '#141219';
export const WCAG_AA_NORMAL_CONTRAST = 4.5;

const HEX_6_REGEX = /^#[0-9A-Fa-f]{6}$/;
const SAFE_RELATIVE_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export interface TenantBrandingInput {
  primaryHex?: string | null;
  logoObjectKey?: string | null;
}

export interface TenantBrandingValidationResult {
  valid: boolean;
  primaryHex?: string;
  lightRatio?: number;
  darkHex?: string;
  darkRatio?: number;
  hoverHex?: string;
  hoverDarkHex?: string;
  subtleHex?: string;
  subtleDarkHex?: string;
  error?: string;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

interface HslColor {
  h: number;
  s: number;
  l: number;
}

/**
 * Strict 6-digit hex validator (requires leading `#`).
 */
export function isValidHex6(value: string): boolean {
  return HEX_6_REGEX.test(value);
}

function hexToRgb(hex: string): RgbColor {
  if (!isValidHex6(hex)) {
    throw new Error(`Invalid 6-digit hex color: ${hex}`);
  }
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function rgbToHex({ r, g, b }: RgbColor): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const toHex = (v: number) => clamp(v).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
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
  const rLin = srgbChannelToLinear(r);
  const gLin = srgbChannelToLinear(g);
  const bLin = srgbChannelToLinear(b);
  return 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;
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

function rgbToHsl({ r, g, b }: RgbColor): HslColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return { h: 0, s: 0, l };
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;

  if (max === rn) {
    h = (gn - bn) / delta + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / delta + 2;
  } else {
    h = (rn - gn) / delta + 4;
  }

  return { h: h * 60, s, l };
}

function hslToRgb({ h, s, l }: HslColor): RgbColor {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;

  let rn = 0;
  let gn = 0;
  let bn = 0;

  if (h >= 0 && h < 60) {
    rn = c;
    gn = x;
  } else if (h >= 60 && h < 120) {
    rn = x;
    gn = c;
  } else if (h >= 120 && h < 180) {
    gn = c;
    bn = x;
  } else if (h >= 180 && h < 240) {
    gn = x;
    bn = c;
  } else if (h >= 240 && h < 300) {
    rn = x;
    bn = c;
  } else {
    rn = c;
    bn = x;
  }

  return {
    r: (rn + m) * 255,
    g: (gn + m) * 255,
    b: (bn + m) * 255,
  };
}

function roundRatio(ratio: number): number {
  return Math.round(ratio * 100) / 100;
}

function deriveDarkHex(primaryHex: string): string {
  if (contrastRatio(primaryHex, DARK_SURFACE_HEX) >= WCAG_AA_NORMAL_CONTRAST) {
    return primaryHex;
  }

  const base = rgbToHsl(hexToRgb(primaryHex));
  let candidate = primaryHex;

  for (let step = 1; step <= 100; step += 1) {
    const nextL = Math.min(1, base.l + step * 0.01);
    candidate = rgbToHex(hslToRgb({ h: base.h, s: base.s, l: nextL }));
    if (contrastRatio(candidate, DARK_SURFACE_HEX) >= WCAG_AA_NORMAL_CONTRAST) {
      return candidate;
    }
  }

  return '#FFFFFF';
}

function deriveHoverLightHex(primaryHex: string): string {
  const base = rgbToHsl(hexToRgb(primaryHex));
  const nextL = Math.max(0.05, base.l - 0.08);
  return rgbToHex(hslToRgb({ h: base.h, s: base.s, l: nextL }));
}

function deriveHoverDarkHex(darkHex: string): string {
  const base = rgbToHsl(hexToRgb(darkHex));
  const nextL = Math.min(0.96, base.l + 0.08);
  return rgbToHex(hslToRgb({ h: base.h, s: base.s, l: nextL }));
}

function deriveSubtleLightHex(primaryHex: string): string {
  const base = rgbToHsl(hexToRgb(primaryHex));
  return rgbToHex(
    hslToRgb({
      h: base.h,
      s: Math.min(base.s, 0.3),
      l: 0.94,
    }),
  );
}

function deriveSubtleDarkHex(darkHex: string): string {
  const base = rgbToHsl(hexToRgb(darkHex));
  return rgbToHex(
    hslToRgb({
      h: base.h,
      s: Math.min(base.s, 0.25),
      l: 0.18,
    }),
  );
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

function isSafeLogoObjectKey(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }

  // Reject control characters, backslashes, and directory traversal segments
  if (hasControlCharOrBackslash(trimmed) || trimmed.includes('..')) {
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
 * Validates tenant branding inputs (`primaryHex` and `logoObjectKey`) and derives
 * accessible Light/Dark/Hover/Subtle theme tokens when `primaryHex` is valid.
 */
export function validateTenantBranding(
  branding: TenantBrandingInput,
): TenantBrandingValidationResult {
  const rawLogo = branding.logoObjectKey;
  if (typeof rawLogo === 'string' && rawLogo.trim().length > 0) {
    if (!isSafeLogoObjectKey(rawLogo)) {
      return {
        valid: false,
        error:
          'Invalid logoObjectKey: must be a safe relative storage key or https:// URL without traversal or unsafe schemes.',
      };
    }
  }

  const rawPrimary = branding.primaryHex;
  if (rawPrimary === undefined || rawPrimary === null || rawPrimary.trim() === '') {
    return { valid: true };
  }

  const primaryHex = rawPrimary.trim().toUpperCase();
  if (!isValidHex6(primaryHex)) {
    return {
      valid: false,
      error: `Invalid primaryHex "${rawPrimary}": must be a strict 6-digit hex color (e.g. #1E40AF).`,
    };
  }

  const lightRatio = contrastRatio(primaryHex, LIGHT_SURFACE_HEX);
  if (lightRatio < WCAG_AA_NORMAL_CONTRAST) {
    return {
      valid: false,
      primaryHex,
      lightRatio: roundRatio(lightRatio),
      error: `Primary color ${primaryHex} has insufficient contrast (${roundRatio(lightRatio)}:1) against ${LIGHT_SURFACE_HEX}; minimum is ${WCAG_AA_NORMAL_CONTRAST}:1.`,
    };
  }

  const darkHex = deriveDarkHex(primaryHex);
  const darkRatio = contrastRatio(darkHex, DARK_SURFACE_HEX);
  const hoverHex = deriveHoverLightHex(primaryHex);
  const hoverDarkHex = deriveHoverDarkHex(darkHex);
  const subtleHex = deriveSubtleLightHex(primaryHex);
  const subtleDarkHex = deriveSubtleDarkHex(darkHex);

  return {
    valid: true,
    primaryHex,
    lightRatio: roundRatio(lightRatio),
    darkHex,
    darkRatio: roundRatio(darkRatio),
    hoverHex,
    hoverDarkHex,
    subtleHex,
    subtleDarkHex,
  };
}
