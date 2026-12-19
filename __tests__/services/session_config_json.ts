import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SESSION_CONFIG_JSON_LUA } from '../../src/services/session_config_json'

test.each(['session_storage/provisioning.ts', 'session_storage/catalog.ts', 'session_storage/connection_state.ts',
  'session_storage/migrated_connection.ts', 'session_storage/migration_completion.ts', 'session_storage/reconciliation.ts',
  'session_storage/deletion_runtime.ts', 'mobile_primary/deletion_service.ts', 'session_transfer/backup_recovery.ts', 'session_transfer/runtime.ts'])('configuration writer %s uses the shared webhook list encoder', file => {
  const source = readFileSync(resolve(__dirname, '../../src/services', file), 'utf8')
  expect(source).toContain('SESSION_CONFIG_JSON_LUA')
  expect(source).toContain('encode_session_config(cfg)')
  expect(source).not.toMatch(/cjson\.encode\(cfg\)/)
})

test('helper is scoped to webhooks and does not change unrelated object/array contracts', () => {
  expect(SESSION_CONFIG_JSON_LUA).toContain('type(hooks)')
  expect(SESSION_CONFIG_JSON_LUA).toContain('next(hooks)==nil')
  expect(SESSION_CONFIG_JSON_LUA).toContain('cfg.webhooks=hooks')
})
