import { describe, expect, it } from 'vitest';
import {
  DARK_SURFACE_HEX,
  LIGHT_SURFACE_HEX,
  V4_PRESET_SURFACES,
  V4_THEME_PRESET_IDS,
  WCAG_AA_NORMAL_CONTRAST,
  contrastRatio,
  deriveBrandTokenBundle,
  isValidHex6,
  relativeLuminance,
  snapToAccessibleShade,
  validateTenantBranding,
} from './contrast-guard.util';

describe('contrast-guard.util (DESIGN.md v4 unified WCAG AA)', () => {
  describe('hex & WCAG math', () => {
    it('validates strict 6-digit hex colors', () => {
      expect(isValidHex6('#1E40AF')).toBe(true);
      expect(isValidHex6('#abcdef')).toBe(true);
      expect(isValidHex6('1E40AF')).toBe(false);
      expect(isValidHex6('#FFF')).toBe(false);
      expect(isValidHex6('#1E40AF80')).toBe(false);
      expect(isValidHex6('#ZZZZZZ')).toBe(false);
    });

    it('computes exact WCAG 2.1 luminance and contrast ratio', () => {
      expect(relativeLuminance('#000000')).toBeCloseTo(0, 6);
      expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 6);
      expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 6);
      expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 6);
      expect(contrastRatio('#1E40AF', '#FFFFFF')).toBeGreaterThan(8);
    });

    it('replaces legacy v3 #141219 with all 5 canonical v4 preset surfaces', () => {
      expect(DARK_SURFACE_HEX).toBe('#121B18');
      expect(V4_PRESET_SURFACES['nordic-pine'].darkSurfaceHex).toBe('#121B18');
      expect(V4_PRESET_SURFACES['cobalt-ledger'].darkSurfaceHex).toBe('#111A2C');
      expect(V4_PRESET_SURFACES['jade-carbon'].darkSurfaceHex).toBe('#141518');
      expect(V4_PRESET_SURFACES['marine-amber'].darkSurfaceHex).toBe('#0E1B2D');
      expect(V4_PRESET_SURFACES['swiss-vermilion'].darkSurfaceHex).toBe('#121212');
    });
  });

  describe('v4 presets token derivation & snapToAccessibleShade', () => {
    it('verifies full light & dark WCAG AA token bundles across all 5 v4 presets', () => {
      for (const presetId of V4_THEME_PRESET_IDS) {
        const preset = V4_PRESET_SURFACES[presetId];
        const validation = validateTenantBranding({
          primaryHex: preset.defaultPrimaryHex,
          defaultPreset: presetId,
        });

        expect(validation.valid).toBe(true);
        expect(validation.presetId).toBe(presetId);
        expect(validation.tokens).toBeDefined();

        const t = validation.tokens!;
        expect(contrastRatio(t.primary, preset.lightElevatedHex)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_CONTRAST,
        );
        expect(contrastRatio(t.primary, preset.lightCanvasHex)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_CONTRAST,
        );
        expect(contrastRatio(t.accentText, t.accentSubtle)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_CONTRAST,
        );
        expect(contrastRatio(t.accentForeground, t.primary)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_CONTRAST,
        );
        expect(contrastRatio(t.primaryDark, preset.darkSurfaceHex)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_CONTRAST,
        );
        expect(contrastRatio(t.accentTextDark, t.accentSubtleDark)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_CONTRAST,
        );
        expect(contrastRatio(t.accentForegroundDark, t.primaryDark)).toBeGreaterThanOrEqual(
          WCAG_AA_NORMAL_CONTRAST,
        );
      }
    });

    it('snaps low-contrast colors to the nearest WCAG AA shade deterministically', () => {
      const snappedYellow = snapToAccessibleShade('#FACC15', 'nordic-pine');
      expect(snappedYellow).toMatch(/^#[0-9A-F]{6}$/);
      expect(contrastRatio(snappedYellow!, '#FFFFFF')).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_CONTRAST,
      );
      expect(contrastRatio(snappedYellow!, '#F7F8F7')).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_CONTRAST,
      );

      // Already accessible shade is returned unchanged (normalized uppercase)
      expect(snapToAccessibleShade('#1d5e4c', 'nordic-pine')).toBe('#1D5E4C');

      // Invalid hex returns null
      expect(snapToAccessibleShade('not-a-color')).toBeNull();

      // Snapped shade passes full validation across all 5 v4 presets
      const snappedGlobal = snapToAccessibleShade('#38BDF8');
      expect(snappedGlobal).not.toBeNull();
      const validated = validateTenantBranding({ primaryHex: snappedGlobal });
      expect(validated.valid).toBe(true);
      expect(validated.tokens?.primaryDark).toMatch(/^#[0-9A-F]{6}$/);
      expect(deriveBrandTokenBundle(snappedGlobal!).primary).toBe(snappedGlobal);
    });
  });

  describe('validateTenantBranding', () => {
    it('accepts empty branding input', () => {
      expect(validateTenantBranding({})).toEqual({ valid: true });
      expect(
        validateTenantBranding({ primaryHex: null, logoObjectKey: null }),
      ).toEqual({ valid: true });
    });

    it('rejects invalid hex formats, invalid preset, and low-contrast light primary colors with AA suggestion', () => {
      const badFormat = validateTenantBranding({ primaryHex: '#123' });
      expect(badFormat.valid).toBe(false);
      expect(badFormat.error).toContain('strict 6-digit hex');

      const badPreset = validateTenantBranding({ defaultPreset: 'neon-purple' });
      expect(badPreset.valid).toBe(false);
      expect(badPreset.error).toContain('Invalid defaultPreset');

      const lowContrast = validateTenantBranding({ primaryHex: '#FACC15' });
      expect(lowContrast.valid).toBe(false);
      expect(lowContrast.lightRatio).toBeLessThan(WCAG_AA_NORMAL_CONTRAST);
      expect(lowContrast.suggestedPrimaryHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(lowContrast.error).toContain('insufficient contrast');
    });

    it('approves accessible primaryHex and auto-derives full dark, hover, subtle, text & foreground tokens', () => {
      const result = validateTenantBranding({
        primaryHex: '#1e40af',
        logoObjectKey: 'tenants/t_01/branding/logo.png',
        stampObjectKey: 'tenants/t_01/branding/stamp.png',
      });

      expect(result.valid).toBe(true);
      expect(result.primaryHex).toBe('#1E40AF');
      expect(result.lightRatio).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_CONTRAST);
      expect(contrastRatio(result.primaryHex!, LIGHT_SURFACE_HEX)).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_CONTRAST,
      );

      expect(result.darkHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.darkRatio).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_CONTRAST);
      expect(contrastRatio(result.darkHex!, DARK_SURFACE_HEX)).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_CONTRAST,
      );

      expect(result.hoverHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.hoverDarkHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.subtleHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.subtleDarkHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.accentTextHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.accentTextDarkHex).toMatch(/^#[0-9A-F]{6}$/);
      expect(result.accentForegroundHex).toBe('#FFFFFF');
      expect(result.accentForegroundDarkHex).toMatch(/^#(FFFFFF|121212)$/);
    });

    it('validates logoObjectKey & stampObjectKey safety rules', () => {
      expect(
        validateTenantBranding({
          logoObjectKey: 'https://cdn.nexhr.io/tenants/logo.png',
        }).valid,
      ).toBe(true);
      expect(
        validateTenantBranding({
          logoObjectKey: 'tenants/abc-123/logo_v2.png',
        }).valid,
      ).toBe(true);

      expect(
        validateTenantBranding({ logoObjectKey: 'javascript:alert(1)' }).valid,
      ).toBe(false);
      expect(
        validateTenantBranding({
          logoObjectKey: 'data:image/svg+xml;base64,PHN2Zz4=',
        }).valid,
      ).toBe(false);
      expect(
        validateTenantBranding({ logoObjectKey: '../secrets/key.pem' }).valid,
      ).toBe(false);
      expect(
        validateTenantBranding({ logoObjectKey: 'tenants/../other/logo.png' })
          .valid,
      ).toBe(false);
      expect(
        validateTenantBranding({ logoObjectKey: 'http://insecure.example/logo.png' })
          .valid,
      ).toBe(false);
      expect(
        validateTenantBranding({ logoObjectKey: 'tenants\\abc\\logo.png' }).valid,
      ).toBe(false);
      expect(
        validateTenantBranding({ logoObjectKey: 'tenants/abc/\u0000logo.png' }).valid,
      ).toBe(false);
      expect(
        validateTenantBranding({ stampObjectKey: '../etc/passwd' }).valid,
      ).toBe(false);
    });
  });
});
