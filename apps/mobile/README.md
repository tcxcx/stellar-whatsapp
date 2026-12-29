# Pasillo for iOS and Android

Two people send money by holding their phones together. Bluetooth finds the
other phone, both people match a number, and the sender approves on the usual
passkey page. Being close never approves anything.

## Run it on a phone

You need Xcode for iOS or the Android SDK for Android. Expo Go cannot load the
Bluetooth module, and simulators have no usable Bluetooth. Testing a payment takes
two phones.

```bash
bun install
cd apps/mobile
export EXPO_PUBLIC_PASILLO_ORIGIN=https://your-wallet-origin
bunx expo run:ios --device
bunx expo run:android --device
```

The origin must be https and must match `PASILLO_WALLET_ORIGIN` on the server.
Apply migration `0037_nearby_meetings.sql` to that server first.

## Add the magnet

The magnet kit is licensed and stays out of git. Without it, Bluetooth alone moves
the drop. Install it before a native build:

```bash
bun scripts/add-magnetkit.ts <MagnetKit-React-Native-0.2.zip> <Magnet-1.0.zip>
```

The magnet changes only how the drop moves. It cannot start a meeting or a payment.

## Tune the feel

Long-press the logo in a development build to see live readings and share a trace.
`src/drop/tuning.ts` holds the motion values. `src/meeting/closeness.ts` holds the
Bluetooth thresholds, which have not been measured on real phones.
