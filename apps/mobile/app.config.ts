import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ExpoConfig } from 'expo/config';

const id = 'app.pasillo.wallet';
const cameraPermission = 'Pasillo uses the camera to read a bill you want to split.';
const night = '#05030d';
/** Licensed, gitignored and optional. scripts/add-magnetkit.ts installs it. */
const magnetKit = './modules/react-native-magnetkit';
const withMagnet: NonNullable<ExpoConfig['plugins']> = existsSync(join(__dirname, magnetKit))
  ? [[`${magnetKit}/app.plugin.js`, { model: `${magnetKit}/Magnet.mfxl` }]]
  : [];

const config: ExpoConfig = {
  name: 'Pasillo',
  slug: 'pasillo',
  scheme: 'pasillo',
  version: '1.0.0',
  platforms: ['ios', 'android'],
  orientation: 'portrait',
  userInterfaceStyle: 'dark',
  backgroundColor: night,
  icon: './assets/icon.png',
  ios: {
    bundleIdentifier: id,
    supportsTablet: false,
    infoPlist: {
      NSBluetoothAlwaysUsageDescription:
        'Pasillo uses Bluetooth to find the phone you hold next to yours when you send or receive money.',
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: id,
    allowBackup: false,
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ],
    adaptiveIcon: { foregroundImage: './assets/adaptive.png', backgroundColor: '#0b071b' },
  },
  plugins: [
    'expo-font',
    'expo-web-browser',
    [
      'expo-camera',
      {
        cameraPermission,
        microphonePermission: false,
        recordAudioAndroid: false,
        barcodeScannerEnabled: false,
      },
    ],
    [
      'expo-image-picker',
      { cameraPermission, photosPermission: false, microphonePermission: false },
    ],
    ['expo-dev-client', { launchMode: 'most-recent' }],
    ...withMagnet,
  ],
  extra: { walletOrigin: process.env.EXPO_PUBLIC_PASILLO_ORIGIN ?? null },
};

export default config;
