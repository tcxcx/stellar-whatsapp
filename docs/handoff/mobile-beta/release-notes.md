# Pasillo 1.0.0 (1) • Beta copy

Draft for TestFlight External Testing and Google Play Internal Testing. Hold this copy until the team has verified access to the test environment. Use only test accounts, test balances and fictional receipts.

## What's new • English

Hold two phones together to find the recipient, match the number on both screens and approve with your passkey. Split a bill from a photo or enter the total by hand. Friends can join your table from a nearby phone. Review your history, export it to a spreadsheet and sign out from your phone. Pasillo now speaks English, Spanish and Portuguese. Pasillo clears temporary copies of bill photos and history exports.

## Novedades • Español

Acerca los dos teléfonos, comprueba que el número coincida y aprueba el envío con tu llave de acceso. Para dividir una cuenta, toma una foto o escribe el total. Tus amigos pueden unirse a la mesa acercando su teléfono. Consulta tu historial, expórtalo a una hoja de cálculo y cierra sesión desde el teléfono. Pasillo está disponible en español, inglés y portugués. Pasillo borra las copias temporales de las fotos de cuentas y los archivos exportados.

## Novidades • Português

Aproxime os dois celulares, confira se o número é o mesmo nas duas telas e aprove o envio com sua chave de acesso. Para dividir uma conta, tire uma foto ou digite o total. Seus amigos podem entrar na mesa aproximando o celular. Consulte o histórico, exporte os dados para uma planilha e saia da conta pelo celular. O Pasillo está disponível em português, espanhol e inglês. O Pasillo apaga as cópias temporárias das fotos de contas e dos arquivos exportados.

## TestFlight beta description

Pasillo connects to your wallet through WhatsApp. You can find a friend nearby, check who will receive a payment and divide a restaurant bill at the table. Bringing phones together finds the other person. The sender approves each transfer with a passkey.

## What to test

Use only the test accounts and balances provided by the team. Never use real money or a personal receipt.

1. Open Pasillo in your phone’s language. Check the WhatsApp code screen and connect your test wallet.
2. On two Bluetooth phones, choose Send on one and Receive on the other. Bring the top edges together. Verify the name and number on both screens. Cancel once before approving. Check that no money moved.
3. Try again with a small test amount. Approve with your passkey. Check that both phones show the same amount and each history contains one entry.
4. Choose Split a bill. Try a fictional receipt with uppercase text, then enter a total manually. Join from the second phone. Check the amounts, including tax and tip, before confirming.
5. Export History to a spreadsheet. Check for duplicate entries. Sign out and reopen Pasillo.

When reporting a problem, include the phone model, OS version, language, steps and the last screen you saw. Leave out login codes, phone numbers, account details and payment links.

## Commit record for the release team

These drafts summarize the 18 non-merge commits touching apps/mobile on feat/film-parity at 49f82c2 since its common ancestor with origin/main (d0122e0 at preparation). No previous store build or release tag was available as a baseline.

| Change                                                    | Commits                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------- |
| Nearby pairing, approval and synchronized animation       | f5d7b64, b14a389, e076196, 7f883b6, 4d24be7                   |
| Bill photo, item review, tables and payment status        | c4ebef8, ca4c626, e006aab, 8855de0, cb96c4a, ffe3287, d85f318 |
| History export and duplicate handling                     | 51ed811, c76a2c4                                              |
| Languages, sign-out, permission prompts and button labels | cdeba56, a1d37f3, b15d0d0                                     |
| Temporary file cleanup and phone permissions              | fcaf840                                                       |
| Shared localized amount formatting                        | 53d96d5, merged in 49f82c2                                    |
