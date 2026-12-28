import { describe, expect, it } from 'vitest';
import {
  DARK_SURFACE_HEX,
  LIGHT_SURFACE_HEX,
  WCAG_AA_NORMAL_CONTRAST,
  contrastRatio,
  isValidHex6,
  relativeLuminance,
  validateTenantBranding,
} from './contrast-guard.util';

describe('contrast-guard.util', () => {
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
  });

  describe('validateTenantBranding', () => {
    it('accepts empty branding input', () => {
      expect(validateTenantBranding({})).toEqual({ valid: true });
      expect(
        validateTenantBranding({ primaryHex: null, logoObjectKey: null }),
      ).toEqual({ valid: true });
    });

    it('rejects invalid hex formats and low-contrast light primary colors', () => {
      const badFormat = validateTenantBranding({ primaryHex: '#123' });
      expect(badFormat.valid).toBe(false);
      expect(badFormat.error).toContain('strict 6-digit hex');

      const lowContrast = validateTenantBranding({ primaryHex: '#FACC15' });
      expect(lowContrast.valid).toBe(false);
      expect(lowContrast.lightRatio).toBeLessThan(WCAG_AA_NORMAL_CONTRAST);
      expect(lowContrast.error).toContain('insufficient contrast');
    });

    it('approves accessible primaryHex and auto-derives dark, hover, and subtle tokens', () => {
      const result = validateTenantBranding({
        primaryHex: '#1e40af',
        logoObjectKey: 'tenants/t_01/branding/logo.png',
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
    });

    it('validates logoObjectKey safety rules', () => {
      expect(
        validateTenantBranding({
          logoObjectKey: 'https://cdn.nexhr.io/tenants/logo.svg',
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
    });
  });
});
