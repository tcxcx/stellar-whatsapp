import { type NativeModule, requireNativeModule } from 'expo';

export type Access = 'ready' | 'denied' | 'off' | 'unsupported';
export type Sighting = { uuid: string; rssi: number };
export type Subscription = { remove(): void };

/** The `code` of every rejection the native side produces on purpose. */
export type BeaconErrorCode =
  | 'ERR_BEACON_BAD_UUID'
  | 'ERR_BEACON_NOT_READY'
  | 'ERR_BEACON_DENIED'
  | 'ERR_BEACON_OFF'
  | 'ERR_BEACON_UNSUPPORTED'
  | 'ERR_BEACON_LOCATION_OFF'
  | 'ERR_BEACON_STOPPED'
  | 'ERR_BEACON_FAILED';

/** What a phone can say and hear without connecting to another one. */
export type Bluetooth = {
  /** Whether Bluetooth can be used without showing the permission prompt. */
  isAllowed(): boolean;
  requestAccess(): Promise<Access>;
  startAdvertising(uuid: string): Promise<void>;
  stopAdvertising(): Promise<void>;
  startScanning(): Promise<void>;
  stopScanning(): Promise<void>;
  onSighting(listener: (sighting: Sighting) => void): Subscription;
  onAccess(listener: (access: Access) => void): Subscription;
  /** Android can refuse a scan after accepting it. iOS never says so. */
  onScanFailed(listener: () => void): Subscription;
};

declare class NearbyBeaconModule extends NativeModule<{
  onSighting(sighting: Sighting): void;
  onAccess(event: { access: Access }): void;
  onScanFailed(event: object): void;
}> {
  isAllowed(): boolean;
  requestAccess(): Promise<Access>;
  startAdvertising(uuid: string): Promise<void>;
  stopAdvertising(): Promise<void>;
  startScanning(): Promise<void>;
  stopScanning(): Promise<void>;
}

function builtIn(): Bluetooth {
  const native = requireNativeModule<NearbyBeaconModule>('NearbyBeacon');
  return {
    isAllowed: () => native.isAllowed(),
    requestAccess: () => native.requestAccess(),
    startAdvertising: (uuid) => native.startAdvertising(uuid),
    stopAdvertising: () => native.stopAdvertising(),
    startScanning: () => native.startScanning(),
    stopScanning: () => native.stopScanning(),
    onSighting: (listener) => native.addListener('onSighting', listener),
    onAccess: (listener) => native.addListener('onAccess', ({ access }) => listener(access)),
    onScanFailed: (listener) => native.addListener('onScanFailed', listener),
  };
}

const air = process.env.EXPO_PUBLIC_PASILLO_AIR;
export const bluetooth: Bluetooth =
  __DEV__ && air ? (require('./air') as typeof import('./air')).throughTheComputer(air) : builtIn();
