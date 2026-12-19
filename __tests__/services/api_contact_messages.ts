import express from 'express'
import request from 'supertest'
import { apiMessage } from '../../src/services/api_messages'
import { apiErrorLocalization, localizeApiError } from '../../src/services/api_error_localization'
import { ContactsController } from '../../src/controllers/contacts_controller'
import type { Contact } from '../../src/services/contact'
import { SendError } from '../../src/services/send_error'
import { ApiClient } from '../../frontend/core/api'
import { saveContactName } from '../../frontend/features/contact_editor'

const missingIdentity = 'Não foi possível localizar o identificador WhatsApp deste contato. Confira o número com DDI e DDD. O contato não foi salvo; isso não confirma que o número não usa WhatsApp.'
const workerConflict = 'A sessão está sob responsabilidade de outro worker. Atualize o estado e confira a configuração dos workers antes de tentar novamente.'
const cases = [
  ['zapo_contact_phone_not_found', missingIdentity, 'Could not resolve'],
  ['contact_phone_number_must_have_7_to_15_digits', 'Informe o telefone com código do país, usando de 7 a 15 dígitos.', '7 to 15 digits'],
  ['contact_phone_number_is_required', 'Informe o telefone do contato com código do país e DDD.', 'country code'],
  ['contact_full_name_must_have_1_to_256_characters', 'Informe o nome do contato, com 1 a 256 caracteres.', '1 to 256 characters'],
  ['contact_full_name_is_required', 'Informe o nome do contato.', 'contact name'],
  ['contact_first_name_must_have_at_most_128_characters', 'O primeiro nome deve ter no máximo 128 caracteres.', '128 characters'],
  ['contact_user_id_must_be_a_lid', 'Use o identificador LID retornado pela lista de contatos, sem substituí-lo por telefone ou username.', 'LID identifier'],
  ['contact_username_must_have_at_most_64_characters', 'O username do contato deve ter no máximo 64 caracteres.', '64 characters'],
  ['contact_book_not_configured', 'O cadastro na agenda não está disponível nesta instância. Verifique a configuração do serviço.', 'not available'],
  ['contact_directory_not_configured', 'A listagem de contatos não está disponível nesta instância. Verifique a configuração do serviço.', 'not available'],
  ['limit_must_be_between_1_and_200', 'Escolha de 1 a 200 itens por página.', '1 to 200'],
  ['cursor_must_be_numeric', 'A posição da página de contatos é inválida. Atualize a lista.', 'Refresh the list'],
  ['search_must_have_at_least_3_characters', 'Digite pelo menos 3 caracteres para pesquisar contatos.', 'at least 3'],
  ['search_must_have_at_most_100_characters', 'A pesquisa deve ter no máximo 100 caracteres.', '100 characters'],
  ['contact_not_found', 'O contato não foi encontrado no cache desta sessão. Atualize a lista antes de continuar.', 'session cache'],
  ['contact_crypto_confirmation_required', 'Confirme o aviso antes de recuperar a criptografia do contato.', 'Confirm the warning'],
  ['contact_crypto_requires_zapo', 'A recuperação de criptografia está disponível apenas para sessões Zapo.', 'only for Zapo'],
  ['contact_crypto_recovery_cooldown', 'Aguarde 5 minutos desde a última tentativa de recuperação deste contato, inclusive se houve falha.', '5 minutes'],
  ['contact_crypto_recovery_failed', 'Não foi possível concluir a recuperação de criptografia. O estado pode ter sido alterado; aguarde 5 minutos e consulte o estado antes de tentar novamente.', 'may have changed'],
  ['contact_crypto_recovery_unconfirmed', 'O worker não confirmou a recuperação de criptografia. A operação pode continuar em andamento; não repita imediatamente.', 'may still be running'],
  ['contact_save_failed', 'O salvamento do contato não foi confirmado. Atualize a agenda e confira o resultado antes de repetir.', 'before retrying'],
  ['contact_verification_failed', 'Não foi possível concluir a verificação dos contatos. Confira a conexão da sessão e consulte novamente mais tarde.', 'verification'],
  ['zapo_session_owned_by_another_worker', workerConflict, 'another worker'],
]

describe('contact errors at the panel boundary', () => {
  test.each(cases)('translates %s without showing private suffixes', (code, portuguese, englishPart) => {
    const original = `${code}: private-detail-123`
    expect(apiMessage(original, 'pt-BR')).toBe(portuguese)
    expect(apiMessage(original, 'en')).toContain(englishPart)
    expect(apiMessage(original, 'en')).not.toContain('private-detail-123')
    expect(localizeApiError({ error: original })).toEqual({ error: portuguese, error_code: code })
  })

  test('keeps unknown internal failures sanitized without guessing an identity or recipient cause', () => {
    const error = 'Transport failed https://private.invalid/?token=synthetic-secret\nstack: sensitive path'
    const result = localizeApiError({ error })
    expect(result.error).toBe(apiMessage('internal_error'))
    expect(JSON.stringify(result)).not.toMatch(/private\.invalid|synthetic-secret|sensitive path|não usa WhatsApp/)
  })

  test.each([
    [404, 'zapo_contact_phone_not_found', missingIdentity],
    [503, 'zapo_contact_lookup_unavailable', 'A consulta de contatos está temporariamente indisponível. Tente novamente mais tarde.'],
    [409, 'zapo_session_owned_by_another_worker', workerConflict],
  ])('carries HTTP %s from the controller to the editor without retrying', async (status, code, message) => {
    const save = jest.fn().mockRejectedValue(new SendError(Number(status), String(code)))
    const controller = new ContactsController({} as Contact, undefined, { save })
    const app = express()
    app.use(express.json(), apiErrorLocalization)
    app.post('/:phone/contacts/import', (req, res) => controller.save(req, res))
    const response = await request(app).post('/15550000001/contacts/import').send({ phone_number: '15550000002', full_name: 'Example' })
    expect(response.status).toBe(status)
    expect(response.body).toEqual({ error: message, error_code: code })
    const fetcher = jest.fn().mockImplementation(async () => new Response(JSON.stringify(response.body), { status: Number(status) }))
    const api = new ApiClient('https://example.invalid', fetcher)
    api.setToken('synthetic')
    await expect(saveContactName(api, '15550000001', { phone_number: '15550000002' }, 'Example'))
      .rejects.toMatchObject({ message, status, code })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ phone_number: '15550000002', full_name: 'Example' })
  })

  test('explains invalid input without calling the contact service', async () => {
    const save = jest.fn()
    const controller = new ContactsController({} as Contact, undefined, { save })
    const app = express()
    app.use(express.json(), apiErrorLocalization)
    app.post('/:phone/contacts/import', (req, res) => controller.save(req, res))
    const response = await request(app).post('/15550000001/contacts/import').send({ phone_number: '15550000002', full_name: '' })
    expect(response.status).toBe(400)
    expect(response.body).toEqual({ error_code: 'contact_full_name_must_have_1_to_256_characters', error: 'Informe o nome do contato, com 1 a 256 caracteres.' })
    expect(save).not.toHaveBeenCalled()
  })

  test('explains unsupported registration without treating it as a saved contact', async () => {
    const controller = new ContactsController({} as Contact)
    const app = express()
    app.use(express.json(), apiErrorLocalization)
    app.post('/:phone/contacts/import', (req, res) => controller.save(req, res))
    const response = await request(app).post('/15550000001/contacts/import').send({ phone_number: '15550000002', full_name: 'Example' })
    expect(response.status).toBe(501)
    expect(response.body).toEqual({ error_code: 'contact_book_not_configured', error: apiMessage('contact_book_not_configured') })
    expect(response.body.success).toBeUndefined()
  })
})
