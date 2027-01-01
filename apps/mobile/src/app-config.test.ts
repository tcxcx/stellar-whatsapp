import { describe, expect, test } from 'bun:test';
import appConfig from '../app.config';

describe('mobile app.config.ts release metadata', () => {
  test('sets iOS bundle identifier, version 1.0.0, and buildNumber 4', () => {
    expect(appConfig.version).toBe('1.0.0');
    expect(appConfig.ios?.bundleIdentifier).toBe('app.pasillo.wallet');
    expect(appConfig.ios?.buildNumber).toBe('4');
    expect(appConfig.ios?.supportsTablet).toBe(true);
    expect(appConfig.ios?.infoPlist?.['ITSAppUsesNonExemptEncryption']).toBe(false);
  });
});
