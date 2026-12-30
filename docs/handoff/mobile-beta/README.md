# Pasillo 1.0.0 beta handoff

Hold TestFlight External Testing and Google Play Internal Testing until the owner approves the specific signed builds. Production and privacy declarations need separate approval.

## What was tested

The December 29, 2026 unsigned builds came from 49f82c2 on `feat/film-parity`. Both use `app.pasillo.wallet` and build number 1. Confirm the next build numbers in the store accounts. The [draft release notes](release-notes.md) cover this snapshot.

- The release checks passed 1,953 tests, all 12 harness checks and 23 API probes. The mobile suite included 155 tests. The two Rust crates passed 29 tests.
- The iPhone archive included English, Spanish and Portuguese camera, photo and Bluetooth usage text. The simulator cleared temporary receipt and history files on launch and preserved an unrelated control file.
- Bundletool validated the Android bundle. Its target SDK is 36. The packaged manifest excludes the overlay, microphone and storage permissions. The generated Gradle template assigns a debug key to Release by default. We removed this assignment for the local unsigned build.
- The later backend merge 2445373 passed 1,983 tests. Both platforms' exported Hermes instructions matched after normalizing temporary paths. The subsequent test money change b682f4b affects mobile code. Rebuild and retest before including it in any distribution.

## Verify the service before asking testers to sign in

A signed-out iPhone showed the connection error in all three languages. Tapping Retry returned to the same screen. The configured service passed its health check but returned 404 on the other five routes below. The readiness check reported 33 pending testnet migrations at 49f82c2, including nearby meetings, wallet history and splits. Reconcile the database and deployment against the intended source before making changes. See the [release checks](../PASILLO-RELEASE.md).

Run these read-only checks from the project root against the intended testnet origin. Do not send real funds.

```sh
bun run wallet:readiness --remote --testnet
origin=https://stellar-whatsapp-api.tomas-cordero-esp.workers.dev
for route in health v1/wallet/overview v1/pasillo/config privacy terms data-deletion
do
  curl --silent --show-error --max-time 15 --output /dev/null \
    --write-out "%{http_code} $route\n" "$origin/$route"
done
```

Without a session, `/v1/wallet/overview` should return 401. The app uses that response to open the login form. Expect 200 on the other routes. Check the WhatsApp contact in the configuration response and the content of each legal page.

Install the candidate on a signed-out test device. Run the [Maestro check](signed-out.yaml) with its device ID. This checks the screen and button states without sending a message, entering a login code or clearing stored data.

```sh
maestro --udid "$DEVICE_ID" test docs/handoff/mobile-beta/signed-out.yaml
```

## Before distributing

1. Verify two test accounts, repeatable reviewer access, a fictional receipt and isolated balances. Follow the [two-phone instructions](../../../apps/mobile/README.md) on physical devices. Check pairing, cancellation, passkey approval, a bill split, history and sign-out. The simulator cannot prove Bluetooth range.
2. Confirm receipt processing and consent. If the phone cannot balance a bill, it can send a JPEG to the configured vision service. Verify retention, deletion, identity checks, custody and provider obligations before the owner approves privacy answers.
3. Sign and validate with the team's Apple distribution credentials and Android upload key. Keep keys, binaries, logs and individual tester details out of Git. Confirm the external TestFlight group, Play internal list, feedback address and review contact.
4. After approval, record the actual store build identifiers and monitor processing, review and tester availability. Report any rejection with the affected build and store message. Leave production untouched.
