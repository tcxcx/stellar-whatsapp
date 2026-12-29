import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';

const migrations = new URL('../migrations/', import.meta.url);

test('requests created before notes were kept get the note their owner wrote', async () => {
  const sqlite = new Database(':memory:');
  try {
    const files = readdirSync(migrations).sort();
    const last = files.findIndex((file) => file.endsWith('_wallet_history.sql'));
    const read = (file: string) => Bun.file(new URL(file, migrations)).text();
    for (const file of files.slice(0, last)) sqlite.exec(await read(file));
    const session = sqlite.prepare(`INSERT INTO wallet_approval_sessions
      (intent_id,workspace_id,customer_id,session_kind,token_hash,recipient_display_name,bank_display_name,
       destination_city,prepared_json,simulation_json,steps_json,execution_result_json,expires_at,created_at)
      VALUES (?,'ws',?,'payment_request',?,'','','',?,'{}','[]',?,'2026-12-20','2026-12-20')`);
    const link = sqlite.prepare(`INSERT INTO claimable_payment_links
      (id,workspace_id,sender_customer_id,kind,claim_code_hash,amount_cents,expires_at,created_at,updated_at)
      VALUES (?,'ws','ana','payment_request',?,1500,'2026-12-20','2026-12-20','2026-12-20')`);
    for (const id of ['cpl_dinner', 'cpl_plain']) link.run(id, id);
    const metadata = (mode: string, note?: string) =>
      JSON.stringify({ actionMetadata: { mode, note } });
    const result = (id: string) => JSON.stringify({ claimableLink: { id } });
    session.run('created', 'ana', 'a', metadata('create', 'Dinner'), result('cpl_dinner'));
    session.run('plain', 'ana', 'b', metadata('create'), result('cpl_plain'));
    session.run('paid', 'diego', 'c', metadata('pay', 'Not the owner'), result('cpl_plain'));
    session.run('waiting', 'ana', 'd', metadata('create', 'Later'), null);

    sqlite.exec(await read(files[last]!));

    expect(sqlite.query('SELECT id, note FROM claimable_payment_links ORDER BY id').all()).toEqual([
      { id: 'cpl_dinner', note: 'Dinner' },
      { id: 'cpl_plain', note: null },
    ]);
  } finally {
    sqlite.close();
  }
});
