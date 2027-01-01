import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ExpoConfig } from 'expo/config';
import { withXcodeProject } from 'expo/config-plugins';

const id = 'app.pasillo.wallet';
/** What the system shows when it asks somebody for permission. The languages are those of src/words. */
const permissions = {
  en: {
    NSCameraUsageDescription: 'Pasillo uses the camera to read a bill you want to split.',
    NSPhotoLibraryUsageDescription:
      'Pasillo reads the photo you choose of a bill you want to split.',
    NSBluetoothAlwaysUsageDescription:
      'Pasillo uses Bluetooth to find the phone you hold next to yours when you send or receive money.',
  },
  es: {
    NSCameraUsageDescription: 'Pasillo usa la cámara para leer una cuenta que quieres dividir.',
    NSPhotoLibraryUsageDescription:
      'Pasillo lee la foto que eliges de una cuenta que quieres dividir.',
    NSBluetoothAlwaysUsageDescription:
      'Pasillo usa el Bluetooth para encontrar el teléfono que acercas al tuyo cuando envías o recibes dinero.',
  },
  pt: {
    NSCameraUsageDescription: 'O Pasillo usa a câmera para ler uma conta que você quer dividir.',
    NSPhotoLibraryUsageDescription:
      'O Pasillo lê a foto que você escolhe de uma conta que quer dividir.',
    NSBluetoothAlwaysUsageDescription:
      'O Pasillo usa o Bluetooth para encontrar o celular que você aproxima do seu ao enviar ou receber dinheiro.',
  },
};
const cameraPermission = permissions.en.NSCameraUsageDescription;
/** The system's photo picker never asks, but Apple can want the text once the picker's code is in. */
const photosPermission = permissions.en.NSPhotoLibraryUsageDescription;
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
    buildNumber: '4',
    supportsTablet: true,
    infoPlist: {
      UISupportedInterfaceOrientations: [
        'UIInterfaceOrientationPortrait',
        'UIInterfaceOrientationPortraitUpsideDown',
        'UIInterfaceOrientationLandscapeLeft',
        'UIInterfaceOrientationLandscapeRight',
      ],
      NSBluetoothAlwaysUsageDescription: permissions.en.NSBluetoothAlwaysUsageDescription,
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: id,
    allowBackup: false,
    blockedPermissions: [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      // Only React Native's error window draws over other apps, and debug builds add it again.
      'android.permission.SYSTEM_ALERT_WINDOW',
    ],
    adaptiveIcon: { foregroundImage: './assets/adaptive.png', backgroundColor: '#0b071b' },
  },
  locales: { es: { ios: permissions.es }, pt: { ios: permissions.pt } },
  plugins: [
    // No screen is laid out from right to left, so a phone set to Arabic must not mirror them.
    ['expo-localization', { supportedLocales: Object.keys(permissions), supportsRTL: false }],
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
    ['expo-image-picker', { cameraPermission, photosPermission, microphonePermission: false }],
    ['expo-dev-client', { launchMode: 'most-recent' }],
    ...withMagnet,
  ],
  extra: { walletOrigin: process.env.EXPO_PUBLIC_PASILLO_ORIGIN ?? null },
};

/** Expo gives the translated texts a file type called "undefined". Xcode does not know it and leaves them out. */
export default withXcodeProject(config, (project) => {
  const files: Record<string, string | { explicitFileType?: string }> =
    project.modResults.pbxFileReferenceSection();
  for (const file of Object.values(files))
    if (typeof file === 'object' && file.explicitFileType === undefined)
      delete file.explicitFileType;
  return project;
});
