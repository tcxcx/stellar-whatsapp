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

declare class NearbyBeaconModule extends NativeModule<{
  onSighting(sighting: Sighting): void;
  onAccess(event: { access: Access }): void;
  /** Android can refuse a scan after accepting it. iOS never says so. */
  onScanFailed(event: object): void;
}> {
  isAllowed(): boolean;
  requestAccess(): Promise<Access>;
  startAdvertising(uuid: string): Promise<void>;
  stopAdvertising(): Promise<void>;
  startScanning(): Promise<void>;
  stopScanning(): Promise<void>;
}

const native = requireNativeModule<NearbyBeaconModule>('NearbyBeacon');

/** Whether Bluetooth can be used without showing the permission prompt. */
export const isAllowed = (): boolean => native.isAllowed();
export const requestAccess = (): Promise<Access> => native.requestAccess();
export const startAdvertising = (uuid: string): Promise<void> => native.startAdvertising(uuid);
export const stopAdvertising = (): Promise<void> => native.stopAdvertising();
export const startScanning = (): Promise<void> => native.startScanning();
export const stopScanning = (): Promise<void> => native.stopScanning();

export const addSightingListener = (listener: (sighting: Sighting) => void): Subscription =>
  native.addListener('onSighting', listener);

export const addScanFailedListener = (listener: () => void): Subscription =>
  native.addListener('onScanFailed', listener);

export const addAccessListener = (listener: (access: Access) => void): Subscription =>
  native.addListener('onAccess', ({ access }) => listener(access));
