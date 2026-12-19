import { createSqliteStore, ensureSqliteMigrations } from '@zapo-js/store-sqlite'
import { SessionDatabase } from '../../src/services/session_storage/database'
import { sqliteSdkConnection } from '../../src/services/session_storage/native_migration'
import { isBackupVersionPair } from '../../src/services/mobile_primary/backup_compatibility'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const phone = '14155550101'
const bytes = (size = 32) => new Uint8Array(size).fill(65)
const credentials = () => ({
  noiseKeyPair: { pubKey: bytes(), privKey: bytes() },
  registrationInfo: { registrationId: 123, identityKeyPair: { pubKey: bytes(33), privKey: bytes() } },
  signedPreKey: { keyId: 7, keyPair: { pubKey: bytes(33), privKey: bytes() }, signature: bytes(64), uploaded: false },
  advSecretKey: bytes(), meJid: `${phone}:1@s.whatsapp.net`, pushName: 'Synthetic only',
})

test('store 1.5 adds account-type metadata to a 1.4-shaped database without replacing identity', async () => {
  const db = new SessionDatabase(':memory:'), connection = sqliteSdkConnection(db)
  try {
    const first = createSqliteStore({ connection })
    await first.stores.auth(phone).save(credentials())
    // The official 1.4 -> 1.5 auth-schema diff is exactly this optional column
    // and its 0023 migration marker. Build the old shape in an isolated DB.
    db.exec('ALTER TABLE auth_credentials DROP COLUMN adv_account_type')
    db.run('DELETE FROM wa_migrations WHERE id=?', ['0023_auth_credentials_adv_account_type'])
    const before = db.get('SELECT registration_id,noise_pub_key,me_jid FROM auth_credentials WHERE session_id=?', [phone])
    await ensureSqliteMigrations(connection, ['auth'])
    const second = createSqliteStore({ connection })
    expect(await second.stores.auth(phone).load()).toMatchObject(credentials())
    expect(db.get('SELECT registration_id,noise_pub_key,me_jid FROM auth_credentials WHERE session_id=?', [phone])).toEqual(before)
    await second.stores.auth(phone).save({ ...credentials(), advAccountType: 2 })
    expect((await second.stores.auth(phone).load())?.advAccountType).toBe(2)
    await ensureSqliteMigrations(connection, ['auth'])
    expect(db.get('SELECT COUNT(*) n FROM wa_migrations WHERE id=?', ['0023_auth_credentials_adv_account_type'])?.n).toBe(1)
    expect((await second.stores.auth(phone).load())?.advAccountType).toBe(2)
  } finally { db.close() }
})

test('current SDK/store pair is pinned while 1.13 archives keep their explicit compatibility', () => {
  expect(require('zapo-js/package.json').version).toBe('1.14.0')
  expect(JSON.parse(readFileSync(join(dirname(require.resolve('@zapo-js/store-sqlite')), '../package.json'), 'utf8')).version).toBe('1.5.0')
  expect(isBackupVersionPair('1.14.0', '1.5.0')).toBe(true)
  expect(isBackupVersionPair('1.13.0', '1.4.0')).toBe(true)
  expect(isBackupVersionPair('1.14.0', '1.4.0')).toBe(false)
})
