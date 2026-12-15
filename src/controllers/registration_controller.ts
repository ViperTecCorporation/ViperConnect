import { Request, Response } from 'express'
import { Webhook, getConfig, configs, type connectionType } from '../services/config'
import { getConfig as getStoredConfig, setConfig } from '../services/redis'
import logger from '../services/logger'
import { Logout } from '../services/logout'
import { Reload } from '../services/reload'
import { resolveSessionPhoneByMetaId } from '../services/meta_alias'
import { resolveSessionProvider, resolveWhatsAppEngine } from '../services/providers/provider_resolver'
import { resolveRegistrationConnectionType } from '../services/providers/connection_type_policy'
import { isProviderRuntimeEnabled } from '../services/providers/provider_runtime_policy'
import { isWebhookOnlyUpdate } from '../services/webhook_only_update'
import { mergeMobileWebhooks } from '../services/mobile_primary/integration_policy'
import { MobileDeviceError } from '../services/mobile_device_service'
import { normalizeZapoWebClientProfile } from '../services/zapo/zapo_web_client_profile'
import { normalizeZapoWebVersion } from '../services/zapo/zapo_connection_policy'
import { UNOAPI_SERVER_NAME } from '../defaults'
import { createProvisionPending, confirmSessionStorageProvision } from '../services/session_storage/provisioning'
import { SessionStorageError } from '../services/session_storage/types'
import { SendError } from '../services/send_error'
import { isDeepStrictEqual } from 'node:util'
import { sessionReloadIntent } from '../services/session_reload_intent'

export class RegistrationController {
  private static readonly REGISTER_DEBOUNCE_MS = 15000
  private static readonly inFlightByPhone: Set<string> = new Set()
  private static readonly lastRegisterAtByPhone: Map<string, number> = new Map()

  private getConfig: getConfig
  private logout: Logout
  private reload: Reload

  constructor(getConfig: getConfig, reload: Reload, logout: Logout) {
    this.getConfig = getConfig
    this.reload = reload
    this.logout = logout
  }

  public async register(req: Request, res: Response) {
    logger.debug('register method %s', req.method)
    logger.debug('register headers %s', JSON.stringify(req.headers))
    logger.debug('register params %s', JSON.stringify(req.params))
    logger.debug('register body %s', JSON.stringify(req.body))
    logger.debug('register query %s', JSON.stringify(req.query))
    const phone = await resolveSessionPhoneByMetaId(req.params.phone)
    try {
      const previousConfig = await this.getConfig(phone)
      const hasWebVersion = Object.prototype.hasOwnProperty.call(req.body, 'zapoWebVersion')
      const webVersion = hasWebVersion ? normalizeZapoWebVersion(req.body.zapoWebVersion) : undefined
      if (previousConfig.mobilePrimaryDraftId && webVersion) return res.status(409).json({ status: 'error', message: 'zapo_web_version_mobile_primary_not_supported' })
      if (['sessionStorage', 'sessionStorageUnlinked', 'sessionStorageTaskId', 'sessionStorageProvisionPending', 'sessionStorageProvisioned'].some(key => req.body[key] !== undefined)) return res.status(400).json({ status: 'error', message: 'session_storage_internal_fields' })
      if (previousConfig.sessionStorage?.fixture || process.env.UNOAPI_STORAGE_SYNTHETIC_ONLY === 'true') return res.status(409).json({ status: 'error', message: 'session_storage_fixture_external_effects_forbidden' })
      const storedConfig = await getStoredConfig(phone)
      const unlinkedSqlite = storedConfig?.sessionStorage?.backend === 'sqlite' && storedConfig.sessionStorage.state === 'offline'
        && storedConfig.sessionStorageUnlinked === true && storedConfig.autoConnect === false && !storedConfig.mobilePrimaryDraftId
      if (previousConfig.sessionStorage && ['migrating', 'restoring', 'deleting'].includes(previousConfig.sessionStorage.state)) {
        return res.status(409).json({ status: 'error', message: 'session_storage_operation_in_progress' })
      }
      if (previousConfig.sessionStorage?.backend === 'sqlite' && req.body.server !== undefined && req.body.server !== previousConfig.server
        && !(storedConfig?.mobilePrimaryDraftId && req.body.server === 'server_1')) {
        return res.status(409).json({ status: 'error', message: 'session_storage_owner_change_requires_transfer' })
      }
      if (storedConfig?.mobilePrimaryDeleting) return res.status(409).json({ status: 'error', message: 'mobile_deletion_in_progress' })
      if (req.body.mobilePrimaryDraftId !== undefined || req.body.mobilePrimaryImported !== undefined || req.body.mobilePrimaryDeleting !== undefined) {
        return res.status(400).json({ status: 'error', message: 'mobile_primary_internal_fields' })
      }
      // Legacy clients send server_1 by default; preserve the existing primary owner.
      const labServerAlias = !!storedConfig?.mobilePrimaryDraftId &&
        req.body.server === 'server_1'
      if (storedConfig?.mobilePrimaryDraftId && (
        (req.body.provider !== undefined && req.body.provider !== previousConfig.provider) ||
        (req.body.server !== undefined && req.body.server !== previousConfig.server && !labServerAlias) ||
        req.body.mobilePrimaryDraftId !== undefined || req.body.mobilePrimaryImported !== undefined
      )) {
        return res.status(409).json({ status: 'error', message: 'mobile_primary_configuration_protected' })
      }
      if (storedConfig && !isProviderRuntimeEnabled(previousConfig.provider)) {
        return res.status(409).json({
          status: 'error',
          message: 'baileys_provider_disabled_deregister_required',
        })
      }
      const connectionType = resolveRegistrationConnectionType({
        hasStoredConfig: !!storedConfig && !unlinkedSqlite,
        previousProvider: resolveWhatsAppEngine(previousConfig.provider),
        previousConnectionType: previousConfig.connectionType,
        requestedConnectionType: req.body.connectionType as connectionType | undefined,
      })
      let previousWebClientProfile
      let requestedWebClientProfile
      try {
        previousWebClientProfile = normalizeZapoWebClientProfile(previousConfig.zapoWebClientProfile)
        requestedWebClientProfile = normalizeZapoWebClientProfile(req.body.zapoWebClientProfile ?? previousWebClientProfile)
      } catch {
        return res.status(400).json({ status: 'error', message: 'zapo_web_client_profile_invalid' })
      }
      const effectiveConnectionType = connectionType.value ?? previousConfig.connectionType
      if (storedConfig && !unlinkedSqlite && requestedWebClientProfile !== previousWebClientProfile) {
        return res.status(409).json({ status: 'error', message: 'zapo_web_client_profile_deregister_required' })
      }
      if (storedConfig?.mobilePrimaryDraftId && requestedWebClientProfile !== 'default') {
        return res.status(409).json({ status: 'error', message: 'zapo_web_client_profile_mobile_primary_not_supported' })
      }
      if (requestedWebClientProfile !== 'default' && effectiveConnectionType !== 'qrcode') {
        return res.status(400).json({ status: 'error', message: 'zapo_web_client_profile_requires_qrcode' })
      }
      const requestedProvider = req.body.provider ?? previousConfig.provider
      const provider = (!storedConfig || storedConfig.sessionStorageProvisionPending) && !isProviderRuntimeEnabled(requestedProvider)
        ? resolveSessionProvider(undefined)
        : requestedProvider
      if (previousConfig.sessionStorage?.backend === 'sqlite' && provider !== previousConfig.provider) {
        return res.status(409).json({ status: 'error', message: 'session_storage_provider_change_not_supported' })
      }
      if (provider !== requestedProvider) {
        logger.warn(
          'Replaced disabled provider %s with %s for new session %s',
          requestedProvider,
          provider,
          phone,
        )
      }
      const requestedConfig = {
        ...req.body,
        ...(hasWebVersion ? { zapoWebVersion: webVersion } : {}),
        ...(req.body.server === undefined && (!storedConfig || storedConfig.server === undefined)
          ? { server: UNOAPI_SERVER_NAME }
          : {}),
        ...(labServerAlias ? { server: previousConfig.server } : {}),
        ...(storedConfig?.mobilePrimaryDraftId ? { autoConnect: true } : {}),
        ...(storedConfig?.mobilePrimaryDraftId && req.body.webhooks !== undefined ? {
          webhooks: mergeMobileWebhooks(storedConfig.webhooks || [], req.body.webhooks), overrideWebhooks: true,
        } : {}),
        provider,
        ...(unlinkedSqlite ? { sessionStorageUnlinked: false, autoConnect: true } : {}),
        zapoWebClientProfile: requestedWebClientProfile,
        ...(connectionType.value ? { connectionType: connectionType.value } : {}),
      }
      if (connectionType.locked) {
        logger.warn(
          'Ignored connectionType change for existing Zapo session %s (%s -> %s); deregister is required',
          phone,
          previousConfig.connectionType,
          req.body.connectionType,
        )
      }
      const newZapo = (!storedConfig || storedConfig.sessionStorageProvisionPending) && provider === 'zapo'
      const requestedAutoConnect = req.body.autoConnect ?? storedConfig?.sessionStorageProvisionPending?.autoConnect ?? previousConfig.autoConnect
      const desiredAutoConnect = requestedAutoConnect === 'true' ? true : requestedAutoConnect === 'false' ? false : requestedAutoConnect
      const pending = newZapo ? { ...createProvisionPending(desiredAutoConnect),
        ...(typeof storedConfig?.sessionStorageProvisionPending?.id === 'string' ? { id: storedConfig.sessionStorageProvisionPending.id } : {}) } : undefined
      // Do not expose a connectable Redis session while its owner selects SQLite.
      await setConfig(phone, newZapo ? { ...requestedConfig, autoConnect: false, sessionStorageProvisionPending: pending } : requestedConfig)
      if (newZapo) {
        let selected: { backend?: 'redis' | 'sqlite' } | undefined
        try {
          configs.delete(phone)
          const { sessionStorageRpc } = module.require('../services/session_storage/rpc') as typeof import('../services/session_storage/rpc')
          selected = await sessionStorageRpc(phone, await this.getConfig(phone), 'provision', [{ provisionId: pending!.id }])
        } catch { /* Only a durable, attempt-bound owner receipt can resolve an ambiguous reply. */ }
        try { await confirmSessionStorageProvision(phone, pending!.id, requestedConfig.server ?? storedConfig?.server ?? previousConfig.server, selected?.backend) }
        catch { return res.status(503).json({ status: 'error', message: 'session_storage_provision_unconfirmed' }) }
        configs.delete(phone)
      }
      const config = await this.getConfig(phone)
      if (storedConfig?.mobilePrimaryDraftId) {
        // Await publication; a 200 does not mean WhatsApp has connected yet.
        if (!previousConfig.autoConnect || !isWebhookOnlyUpdate(previousConfig, config) || !Array.isArray(req.body.webhooks)) await this.reload.run(phone)
        return res.status(200).json(config)
      }
      if (storedConfig && config.provider === 'zapo' && Array.isArray(req.body.webhooks) && isWebhookOnlyUpdate(previousConfig, config)) {
        // setConfig publishes cache invalidation to every process. The webhook
        // pipeline reads the fresh config; the WhatsApp socket need not restart.
        logger.info('Applied webhook configuration without reconnect phone=%s', phone)
        return res.status(200).json(config)
      }
      const providerChanged = resolveWhatsAppEngine(previousConfig.provider) !== resolveWhatsAppEngine(config.provider)
      const intentChanged = !isDeepStrictEqual(sessionReloadIntent(previousConfig), sessionReloadIntent(config))
      const now = Date.now()
      const last = RegistrationController.lastRegisterAtByPhone.get(phone) || 0
      const inFlight = RegistrationController.inFlightByPhone.has(phone)
      const inDebounceWindow = (now - last) < RegistrationController.REGISTER_DEBOUNCE_MS

      if (!providerChanged && !unlinkedSqlite && !intentChanged && (inFlight || inDebounceWindow)) {
        logger.warn(
          'register suppressed for %s (inFlight=%s debounceMs=%s)',
          phone,
          inFlight,
          Math.max(0, RegistrationController.REGISTER_DEBOUNCE_MS - (now - last))
        )
        return res.status(202).json({ ...config, registerSuppressed: true })
      }

      RegistrationController.inFlightByPhone.add(phone)
      RegistrationController.lastRegisterAtByPhone.set(phone, now)
      this.reload.run(phone)
        .catch((err) => logger.error(`register reload failed for ${phone}: ${err.message}`))
        .finally(() => {
          RegistrationController.inFlightByPhone.delete(phone)
        })

      return res.status(200).json(config)
    } catch (e) {
      if (e instanceof MobileDeviceError) return res.status(e.status).json({ status: 'error', message: e.code })
      if (e instanceof SessionStorageError || e instanceof SendError) return res.status(e instanceof SessionStorageError ? e.status : e.code).json({ status: 'error', message: e instanceof SessionStorageError ? e.code : e.title })
      return res.status(400).json({ status: 'error', message: `${phone} could not create, error: ${e.message}` })
    }
  }

  public async deregister(req: Request, res: Response) {
    logger.debug('deregister method %s', req.method)
    logger.debug('deregister headers %s', JSON.stringify(req.headers))
    logger.debug('deregister params %s', JSON.stringify(req.params))
    logger.debug('deregister body %s', JSON.stringify(req.body))
    logger.debug('deregister query %s', JSON.stringify(req.query))
    const phone = await resolveSessionPhoneByMetaId(req.params.phone)
    const storedConfig = await getStoredConfig(phone)
    if (storedConfig?.mobilePrimaryDraftId) {
      try {
        // setConfig archives the previous destinations through webhook history.
        // Deregistration suspends the whole connection, not one integration.
        await setConfig(phone, { webhooks: [], overrideWebhooks: true, autoConnect: false })
        // Reconcile desired state on the owning worker, never publish logout.
        await this.reload.run(phone)
        return res.status(204).send()
      } catch (error) {
        const code = error instanceof MobileDeviceError ? error.status : 503
        return res.status(code).json({ status: 'error', message: error instanceof MobileDeviceError ? error.message : 'mobile_suspend_publication_failed' })
      }
    }
    await this.logout.run(phone)
    return res.status(204).send()
  }

  public async updateWebhook(req: Request, res: Response) {
    logger.debug('updateWebhook method %s', req.method)
    logger.debug('updateWebhook params %s', JSON.stringify(req.params))
    logger.debug('updateWebhook body %s', JSON.stringify(req.body))
    const phone = await resolveSessionPhoneByMetaId(req.params.phone)
    const webhookId = `${req.params.webhook_id || ''}`.trim()
    const enabled = this.resolveWebhookEnabled(req.body)

    if (!webhookId) {
      return res.status(400).json({ status: 'error', message: 'webhook_id is required' })
    }
    if (enabled === undefined) {
      return res.status(400).json({ status: 'error', message: 'enabled or disabled boolean is required' })
    }

    const config = await this.getConfig(phone)
    const webhooks = (config.webhooks || []) as Webhook[]
    const index = webhooks.findIndex((webhook) => webhook.id === webhookId)

    if (index < 0) {
      return res.status(404).json({ status: 'error', message: `webhook ${webhookId} not found` })
    }

    const updatedWebhooks = webhooks.map((webhook, currentIndex) => {
      if (currentIndex !== index) return webhook
      const rest = { ...webhook }
      delete rest.disabled
      return { ...rest, enabled }
    })

    await setConfig(phone, { webhooks: updatedWebhooks, overrideWebhooks: true })
    const updatedConfig = await this.getConfig(phone)
    return res.status(200).json({
      status: 'ok',
      phone,
      webhook: updatedConfig.webhooks.find((webhook) => webhook.id === webhookId),
      webhooks: updatedConfig.webhooks,
    })
  }

  private resolveWebhookEnabled(body: unknown): boolean | undefined {
    const value = body as { enabled?: unknown, disabled?: unknown } | undefined
    if (typeof value?.enabled === 'boolean') return value.enabled
    if (typeof value?.disabled === 'boolean') return !value.disabled
    return undefined
  }
}
