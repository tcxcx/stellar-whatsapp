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
Apply the database migrations to that server first.

## Add the magnet

The magnet kit is licensed and stays out of git. Without it, Bluetooth alone moves
the drop. Install it before a native build:

```bash
bun scripts/add-magnetkit.ts <MagnetKit-React-Native-0.2.zip> <Magnet-1.0.zip>
```

The magnet changes only how the drop moves. It cannot start a meeting or a payment.

## Tune the feel

Long-press the logo in a development build to see live readings and share a trace.
`src/lava/tuning.ts` holds the motion values. `src/meeting/closeness.ts` holds the
Bluetooth thresholds, which have not been measured on real phones.

## See the lava without a phone

```bash
bun run preview
```

This opens the app's own drawing code in a browser, with two phones held top to
top. Add `?at=8.4` to hold one moment.

A viscous fluid solver in `scripts/fluid.ts` computes how the money pours. It is too
heavy to run on a phone, so `bun run bake` runs it once and the app plays the result.
Run it again after you change the solver, `scripts/bake.ts` or `src/lava/shape.ts`.
A test fails until you do.
