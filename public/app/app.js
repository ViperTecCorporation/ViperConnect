import { ApiClient, ApiError } from './core/api.js?v=4.0.52-975f2991';
import { loadAiModels } from './domain/ai_providers.js?v=4.0.52-975f2991';
import { inferBrazilianDialingDefaults } from './domain/dialing_defaults.js?v=4.0.52-975f2991';
import { renderContactEditor, saveContactName } from './features/contact_editor.js?v=4.0.52-975f2991';
import { recoverContactCrypto } from './features/contact_crypto.js?v=4.0.52-975f2991';
import { MobileCompanionsPanel, formatCompanionCode } from './features/mobile_companions_panel.js?v=4.0.52-975f2991';
import { digitsOnly, escapeHtml, messageRecipient } from './core/html.js?v=4.0.52-975f2991';
import { getLocale, normalizeLocale, setLocale, t } from './core/i18n.js?v=4.0.52-975f2991';
import { SocketBridge } from './core/socket.js?v=4.0.52-975f2991';
import { renderLayout, renderLogin } from './components/layout.js?v=4.0.52-975f2991';
import { renderSettings, renderGoogleMapsSettings } from './pages/settings.js?v=4.0.52-975f2991';
import { updateProfileHours } from './features/profile_hours.js?v=4.0.52-975f2991';
import { isLegacySession, isSessionStorageFixture, sessionPhone, sessionLabel } from './domain/session.js?v=4.0.52-975f2991';
import { mergeRedisTreeLevel, redisParentPrefix } from './domain/redis_tree.js?v=4.0.52-975f2991';
import { shouldRenderBackgroundUpdate } from './domain/render_policy.js?v=4.0.52-975f2991';
import { OwnProfilePanel } from './features/own_profile.js?v=4.0.52-975f2991';
import { SessionMessagesPanel } from './features/session_messages.js?v=4.0.52-975f2991';
import { ContactPictureLoader } from './domain/contact_picture_loader.js?v=4.0.52-975f2991';
import { sessionConfigPayload } from './features/session_config.js?v=4.0.52-975f2991';
import { renderConfirmDeregisterModal, renderConnectionModal, renderMessageModal, renderNewSessionModal } from './features/session_modals.js?v=4.0.52-975f2991';
import { renderWebhookModal, webhookPayload } from './features/webhooks.js?v=4.0.52-975f2991';
import { renderDashboard } from './pages/dashboard.js?v=4.0.52-975f2991';
import { renderResourcesPage } from './pages/resources.js?v=4.0.52-975f2991';
import { DOCUMENTATION_ORIGIN, renderDocumentationPage } from './pages/documentation.js?v=4.0.52-975f2991';
import { renderSessionPage } from './pages/session.js?v=4.0.52-975f2991';
import { renderQueuePurgeModal, renderQueuesPage } from './pages/queues.js?v=4.0.52-975f2991';
import { renderSessionWebhooks, sessionDestinationPayload } from './pages/session_webhooks.js?v=4.0.52-975f2991';
import { renderWebhookHistory } from './features/webhook_history.js?v=4.0.52-975f2991';
import { renderRedisDeleteModal, renderRedisEditorModal, renderRedisPage } from './pages/redis.js?v=4.0.52-975f2991';
import { CONTACT_SEARCH_MIN_LENGTH, filterContacts, filterGroups } from './features/entities.js?v=4.0.52-975f2991';
import { renderVoipCredentialsModal, renderVoipPage, renderVoipRecordingSettingsModal, renderVoipResourceModal, } from './pages/voip.js?v=4.0.52-975f2991';
import { icon } from './components/icons.js?v=4.0.52-975f2991';
import { ManagerPage, managerIdentity } from './features/manager.js?v=4.0.52-975f2991';
import { MobileDevicesPanel } from './features/mobile_devices.js?v=4.0.52-975f2991';
import { SessionTransfersPanel, describeSessionBackup } from './features/session_transfers.js?v=4.0.52-975f2991';
import { SessionStoragePanel } from './features/session_storage.js?v=4.0.52-975f2991';
import { VoipBackupPanel } from './features/voip_backups.js?v=4.0.52-975f2991';
import { moveOutboundPriority, outboundPriorityPayload, refreshOutboundPriority } from './features/voip_outbound_priority.js?v=4.0.52-975f2991';
import { ResourceMetricsPanel } from './features/resource_metrics.js?v=4.0.52-975f2991';
import { renderScopedVoip, scopedExtensions, scopedRegistrations, canDisconnectScopedRegistration } from './pages/voip_scoped.js?v=4.0.52-975f2991';
import { scopedHistoryItems, scopedRecording } from './domain/voip_history.js?v=4.0.52-975f2991';
import { renderWebhookDiagnostics, replayWebhookPayload } from './features/voip_webhook_diagnostics.js?v=4.0.52-975f2991';
const TOKEN_KEY = 'whatsappApiToken';
const THEME_KEY = 'viperconnect_theme';
const SIDEBAR_KEY = 'viperconnect_sidebar_collapsed';
const LOCALE_KEY = 'viperconnect_locale';
const REFRESH_SECONDS = 15;
const PAGE_SIZE = 20;
const VERSION_REFRESH_MS = 15 * 60 * 1000;
const QUEUE_REFRESH_SECONDS = 30;
const QUEUE_MESSAGE_PAGE_SIZE = 20;
const QUEUE_MESSAGE_MAX = 200;
const VOIP_REFRESH_SECONDS = 15;
const SAVE_FORM_NAMES = new Set([
    'contact-name',
    'session-destination',
    'session-config',
    'webhook',
    'redis-save',
    'voip-resource',
    'voip-console-json',
    'voip-resource-fields',
    'voip-sip-mode',
    'voip-recording-settings',
]);
const emptyContactState = () => ({
    items: [],
    cursor: '0',
    hasMore: false,
    totalCount: 0,
});
const emptyVersionStatus = () => ({
    installed_version: '',
    update_available: false,
    status: 'unknown',
    checked_at: '',
});
const generatedVoipResourceId = () => globalThis.crypto?.randomUUID?.()
    || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
        const random = Math.floor(Math.random() * 16);
        return (character === 'x' ? random : (random & 0x3) | 0x8).toString(16);
    });
export class ViperConnectApp {
    constructor(root, baseUrl = window.location.origin, api = new ApiClient(baseUrl), socket = new SocketBridge(baseUrl)) {
        this.root = root;
        this.identity = null;
        this.sessions = [];
        this.selectedPhone = '';
        this.tab = 'overview';
        this.query = '';
        this.statusFilter = 'all';
        this.contacts = emptyContactState();
        this.contactCountRevision = 0;
        this.contactsQuery = '';
        this.contactsVisibleLimit = PAGE_SIZE;
        this.groups = [];
        this.groupsCursor = '0';
        this.groupsHasMore = false;
        this.groupsQuery = '';
        this.sessionVisibleLimit = PAGE_SIZE;
        this.view = 'dashboard';
        this.sessionDestinations = [];
        this.editingSessionDestination = '';
        this.sessionDestinationError = '';
        this.voip = { bridges: [], calls: [] };
        this.voipLoading = false;
        this.voipError = '';
        this.voipTab = 'overview';
        this.voipQueries = {};
        this.showOfflineAutomaticExtensions = false;
        this.voipRecordingUrls = {};
        this.voipTransferAudioUrls = {};
        this.voipRefreshIn = VOIP_REFRESH_SECONDS;
        this.queues = [];
        this.queueMessages = [];
        this.selectedQueue = '';
        this.queueQuery = '';
        this.queueSession = '';
        this.queueVisibleLimit = PAGE_SIZE;
        this.queueRefreshIn = QUEUE_REFRESH_SECONDS;
        this.queuesLoading = false;
        this.queueMessagesLoading = false;
        this.queueMessageLimit = QUEUE_MESSAGE_PAGE_SIZE;
        this.queueMessageOrder = 'oldest';
        this.queueMetricFilter = 'all';
        this.queueError = '';
        this.redisKeys = [];
        this.redisTree = {};
        this.redisExpandedPrefixes = new Set();
        this.redisSearchCollapsedPrefixes = new Set();
        this.redisQuery = '';
        this.webhookHistorySnapshots = [];
        this.webhookHistoryLoading = false;
        this.webhookHistoryError = '';
        this.webhookHistoryRequest = 0;
        this.redisSession = '';
        this.redisQueryResult = undefined;
        this.redisLoading = false;
        this.redisRefreshIn = QUEUE_REFRESH_SECONDS;
        this.redisError = '';
        this.loading = false;
        this.loadingSection = false;
        this.sectionError = '';
        this.loginError = '';
        this.refreshIn = REFRESH_SECONDS;
        this.connectionLoading = false;
        this.collapsed = localStorage.getItem(SIDEBAR_KEY) === 'true';
        this.mobileOpen = false;
        this.versionStatus = emptyVersionStatus();
        this.api = api;
        this.manager = new ManagerPage(api, () => this.render());
        this.mobileDevices = new MobileDevicesPanel(api, () => this.render());
        this.sessionTransfers = new SessionTransfersPanel(api, () => this.render());
        this.voipBackups = new VoipBackupPanel(api, () => this.render());
        this.resources = new ResourceMetricsPanel(api, () => {
            if (this.view === 'resources' && !this.modal && !this.manager?.pending && !this.sessionStorage?.modal && !this.voipBackups?.open && !this.mobileDevices?.modal && !this.sessionTransfers?.modal)
                this.render();
        });
        this.sessionStorage = new SessionStoragePanel(api, () => this.render(), 120, () => this.view === 'dashboard' && this.tab === 'overview' && this.selectedPhone === this.sessionStorage?.phone && document.visibilityState !== 'hidden', async (phone) => {
            if (this.selectedPhone === phone) {
                this.selectedPhone = '';
                this.sessionStorage.reset();
            }
            this.showToast('Sessão SQLite excluída. Backups e mídias no S3 foram preservados.');
            await this.loadSessions();
            this.render();
        });
        this.mobileCompanions = new MobileCompanionsPanel(api, () => this.render(), this.root);
        this.ownProfile = new OwnProfilePanel(api, () => this.render(), this.root);
        this.messages = new SessionMessagesPanel(api, this.root);
        this.socket = socket;
        this.contactPictures = new ContactPictureLoader((phone, pictureId) => this.api.profilePicture(phone, pictureId));
        setLocale(normalizeLocale(localStorage.getItem(LOCALE_KEY) || navigator.language));
        document.documentElement.lang = getLocale();
        this.bindEvents();
    }
    async start() {
        this.applySavedTheme();
        const token = sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
        if (!token) {
            this.render();
            return;
        }
        this.api.setToken(token);
        try {
            this.identity = await managerIdentity(this.api);
            await this.loadSessions(true);
            sessionStorage.setItem(TOKEN_KEY, token);
            localStorage.removeItem(TOKEN_KEY);
            this.startRefreshTimer();
            this.startVersionTimer();
        }
        catch (error) {
            this.logout(false);
            this.loginError = this.messageFor(error);
            this.render();
        }
    }
    bindEvents() {
        window.addEventListener('message', (event) => {
            if (event.origin !== DOCUMENTATION_ORIGIN || event.data?.type !== 'viperconnect:docs-ready')
                return;
            const frame = this.root.querySelector('.documentation-embed__frame');
            if (!frame?.contentWindow || event.source !== frame.contentWindow)
                return;
            frame.contentWindow.postMessage({
                type: 'viperconnect:docs-config',
                apiUrl: window.location.origin,
                token: this.api.getToken(),
            }, DOCUMENTATION_ORIGIN);
        });
        this.root.addEventListener('click', (event) => {
            void this.handleClick(event);
        });
        for (const name of ['input', 'change'])
            this.root.addEventListener(name, (event) => {
                if (event.target.closest?.('.profile-editor'))
                    this.ownProfile.markDirty();
                const target = event.target;
                if (this.identity?.role === 'admin' && target.matches?.('[data-log-filter]')) {
                    const input = target;
                    this.resources.logs.draft(input.name, input.value);
                }
                if (name === 'change' && target.matches?.('[data-session-backup-file]')) {
                    const input = target, file = input.files?.[0];
                    const feedback = input.closest('form')?.querySelector('[data-session-backup-feedback]');
                    if (feedback && file && this.identity?.role === 'admin') {
                        feedback.textContent = 'Identificando o formato do arquivo…';
                        void this.sessionTransfers.selectRestoreFile(file).then(async (handled) => { if (!handled && input.files?.[0] === file)
                            feedback.textContent = await describeSessionBackup(file); })
                            .catch(() => { if (input.files?.[0] === file)
                            feedback.textContent = 'Não foi possível ler o cabeçalho do arquivo. Selecione novamente.'; });
                    }
                    else if (feedback)
                        feedback.textContent = 'Selecione um arquivo .vipersession.';
                }
                if (name === 'change' && target.matches?.('input[data-profile-image]')) {
                    const input = target;
                    const file = input.files?.[0];
                    const kind = input.dataset.profileImage;
                    if (file && (kind === 'picture' || kind === 'cover')) {
                        const data = new FormData();
                        data.set('image', file);
                        this.showToast('Enviando imagem…');
                        void this.ownProfile.submit(kind, data).catch(e => this.showToast(this.messageFor(e), 'error'));
                    }
                    input.value = '';
                }
                if (name === 'change' && target.matches?.('[data-hours-control]')) {
                    const form = target.closest('form');
                    if (form)
                        updateProfileHours(form);
                }
            });
        this.root.addEventListener('submit', (event) => {
            void this.handleSubmit(event);
        });
        this.root.addEventListener('input', (event) => this.handleFilter(event));
        this.root.addEventListener('paste', (event) => {
            const input = event.target;
            if (!input.matches('[data-companion-code]') || !event.clipboardData)
                return;
            event.preventDefault();
            const start = input.selectionStart ?? 0, end = input.selectionEnd ?? input.value.length;
            input.value = formatCompanionCode(input.value.slice(0, start) + event.clipboardData.getData('text') + input.value.slice(end));
            input.setSelectionRange(input.value.length, input.value.length);
        });
        this.root.addEventListener('change', (event) => this.handleFilter(event));
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                this.root.querySelectorAll('.profile-image-menu:not([hidden])').forEach(menu => {
                    menu.hidden = true;
                    const button = menu.parentElement?.querySelector('[aria-expanded]');
                    button?.setAttribute('aria-expanded', 'false');
                    button?.focus();
                });
            }
            if (event.key === 'Escape' && this.mobileDevices.modal) {
                this.mobileDevices.action('mobile-close');
                return;
            }
            if (event.key === 'Escape' && this.sessionTransfers.modal) {
                void this.sessionTransfers.action('transfer-close', '');
                return;
            }
            if (event.key === 'Escape' && this.sessionStorage.modal) {
                void this.sessionStorage.action('storage-close');
                return;
            }
            if (event.key === 'Escape' && this.voipBackups?.open) {
                void this.voipBackups.action('voip-backup-close');
                return;
            }
            if (event.key === 'Escape' && this.manager.pending && !this.manager.busy) {
                this.manager.pending = undefined;
                this.render();
                return;
            }
            if (event.key === 'Escape' && this.resources?.logs?.opened) {
                void this.resources.action('resources-logs-close');
                return;
            }
            if (event.key === 'Escape' && this.resources?.control?.opened) {
                void this.resources.action('resources-control-close');
                return;
            }
            if (event.key === 'Escape' && this.resources?.open) {
                void this.resources.action('resources-close');
                return;
            }
            if (event.key === 'Escape' && this.modal)
                this.closeModal();
        });
    }
    async handleClick(event) {
        const target = event.target;
        const actionElement = target.closest('[data-action]');
        const closeModal = target.closest('[data-close-modal]');
        if (closeModal) {
            if (this.manager?.pending) {
                if (!this.manager.busy)
                    this.manager.pending = undefined;
                this.render();
                return;
            }
            this.closeModal();
            return;
        }
        if (target.matches('[data-modal-backdrop]'))
            return;
        if (!actionElement)
            return;
        const action = actionElement.dataset.action || '';
        if (action === 'move-voip-outbound-line') {
            moveOutboundPriority(actionElement);
            return;
        }
        if (action.startsWith('open-') || ['go-dashboard', 'manage-session'].includes(action))
            this.resources?.logs?.reset();
        if (action === 'open-resources' && this.identity?.role !== 'admin')
            return;
        if (action.startsWith('resources-')) {
            if (this.identity?.role === 'admin')
                await this.resources.action(action, actionElement.dataset.id || '');
            return;
        }
        this.root?.querySelectorAll?.('.profile-image-menu:not([hidden])').forEach(menu => {
            if (!menu.parentElement?.contains(actionElement)) {
                menu.hidden = true;
                menu.parentElement?.querySelector('[aria-expanded]')?.setAttribute('aria-expanded', 'false');
            }
        });
        if (action.startsWith('profile-')) {
            if (action === 'profile-map-open') {
                if (this.identity?.role === 'admin')
                    await this.ownProfile.openMap();
            }
            else if (action === 'profile-maps-status' || action === 'profile-maps-remove') {
                if (this.identity?.role !== 'admin')
                    return;
                if (action === 'profile-maps-remove' && !window.confirm('Remover a chave Google Maps de toda esta instância?'))
                    return;
                try {
                    await this.ownProfile.mapsSettings(action === 'profile-maps-status' ? 'GET' : 'DELETE');
                }
                catch (e) {
                    this.showToast(this.messageFor(e), 'error');
                }
            }
            else if (action === 'profile-tab') {
                this.ownProfile.selectTab(actionElement.dataset.profileTab || '');
            }
            else if (action === 'profile-edit-picture' || action === 'profile-edit-cover') {
                this.ownProfile.markDirty();
                const editor = document.getElementById(`profile-menu-${action.slice(13)}`);
                if (editor) {
                    editor.hidden = !editor.hidden;
                    actionElement.setAttribute('aria-expanded', String(!editor.hidden));
                    if (!editor.hidden)
                        editor.querySelector('a, button:not([disabled])')?.focus();
                }
            }
            else if (action === 'profile-upload-picture' || action === 'profile-upload-cover') {
                const editor = document.getElementById(`profile-image-${action.slice(15)}`);
                actionElement.closest('.profile-image-menu')?.setAttribute('hidden', '');
                actionElement.closest('.profile-image-actions')?.querySelector('[aria-expanded]')?.setAttribute('aria-expanded', 'false');
                if (editor instanceof HTMLInputElement) {
                    editor.value = '';
                    editor.click();
                }
            }
            else if (action === 'profile-reload') {
                if (window.confirm('Consultar novamente? Alterações não salvas serão descartadas.'))
                    await this.ownProfile.open(this.selectedPhone, true);
            }
            else if (action.startsWith('profile-delete-') && window.confirm('Remover este dado do seu perfil no WhatsApp?')) {
                const data = new FormData();
                if (action === 'profile-delete-cover')
                    data.set('value', actionElement.dataset.coverId || '');
                try {
                    await this.ownProfile.submit(action.slice(8), data);
                }
                catch (e) {
                    this.showToast(this.messageFor(e), 'error');
                }
            }
            return;
        }
        if (action.startsWith('companion-')) {
            if (this.identity?.role === 'admin')
                await this.mobileCompanions.action(action, actionElement.dataset.id || '');
            return;
        }
        const phone = actionElement.dataset.phone || '';
        if (['connect-session', 'test-message'].includes(action) && (isSessionStorageFixture(this.findSession(phone || this.selectedPhone)) || (this.sessionStorage?.phone === (phone || this.selectedPhone) && this.sessionStorage.status?.fixture))) {
            this.showToast('Dados de teste – conexão/envios bloqueados.', 'error');
            return;
        }
        if (this.identity?.role === 'user' && (/(redis|queue|session-webhook)/.test(action) || action === 'new-session' || action === 'open-users'))
            return;
        if (this.identity?.role === 'user' && action.includes('voip') && !['open-voip', 'refresh-voip', 'scoped-voip-command', 'show-voip-credentials', 'drop-voip-registration', 'voip-history-page', 'reset-voip-history', 'play-voip-recording', 'download-voip-recording'].includes(action))
            return;
        if (this.identity?.role === 'user' && ['voip-history-page', 'reset-voip-history'].includes(action) && this.voip?.capabilities?.history !== true)
            return;
        if (this.identity?.role === 'user' && ['play-voip-recording', 'download-voip-recording'].includes(action) && !this.canAccessScopedRecording(actionElement.dataset.recordId || ''))
            return;
        if (this.identity?.role === 'user' && action === 'show-voip-credentials'
            && (!this.voip.capabilities?.extensionCredentials || !scopedExtensions(this.voip).some(extension => extension.id === actionElement.dataset.id)))
            return;
        if (this.identity?.role === 'user' && action === 'drop-voip-registration'
            && (!canDisconnectScopedRegistration(this.voip) || !scopedRegistrations(this.voip).some(row => row.id === actionElement.dataset.extensionId
                && row.registrationId === actionElement.dataset.registrationId && row.transport === actionElement.dataset.registrationType)))
            return;
        if (action === 'scoped-voip-command') {
            const command = actionElement.dataset.command || '';
            const session = actionElement.dataset.session || '';
            const callId = actionElement.dataset.callId || '';
            if (!this.voip.capabilities?.callCommands || !this.voip.calls.some(call => call.session === session && call.callId === callId))
                return;
            if (!['accept', 'reject', 'end', 'mute', 'unmute'].includes(command))
                return;
            actionElement.setAttribute('disabled', '');
            try {
                await this.api.voipCommand(session, callId, (command === 'unmute' ? 'mute' : command), command === 'mute' || command === 'unmute' ? { muted: command === 'mute' } : {});
                await this.loadVoip();
            }
            catch (error) {
                this.showToast(this.messageFor(error), 'error');
            }
            finally {
                actionElement.removeAttribute('disabled');
            }
            return;
        }
        if (this.identity?.role === 'user' && action === 'load-webhook-history')
            return;
        if (phone && this.identity?.role === 'user' && !this.findSession(phone))
            return;
        if (action.startsWith('manager-')) {
            if (!this.identity)
                return;
            if (this.api.getToken().startsWith('mgr_key_'))
                return;
            await this.manager.action(action, actionElement.dataset.id || '', this.identity.role === 'admin');
            return;
        }
        if (action.startsWith('transfer-')) {
            if (action === 'transfer-view-restored' && this.identity?.role === 'admin') {
                const restoredPhone = this.sessionTransfers.restoredPhone();
                if (restoredPhone && restoredPhone === actionElement.dataset.id) {
                    await this.sessionTransfers.action('transfer-close', '');
                    await this.loadSessions(true);
                    await this.openSession(restoredPhone);
                }
                return;
            }
            if (this.identity?.role === 'admin') {
                this.modal = undefined;
                await this.sessionTransfers.action(action, actionElement.dataset.id || '');
            }
            return;
        }
        if (action.startsWith('voip-backup-')) {
            if (this.identity?.role === 'admin') {
                this.modal = undefined;
                this.sessionStorage.reset();
                await this.voipBackups.action(action, actionElement.dataset.id || '');
            }
            return;
        }
        if (action.startsWith('storage-')) {
            if (this.identity?.role === 'admin') {
                if (action === 'storage-redis-open') {
                    this.redisSession = actionElement.dataset.id || this.selectedPhone;
                    this.redisQuery = '';
                    this.selectedRedisKey = undefined;
                    this.sessionStorage.reset();
                    this.selectedPhone = '';
                    this.view = 'redis';
                    this.mobileOpen = false;
                    this.render();
                    await this.loadRedisKeys();
                    return;
                }
                this.modal = undefined;
                this.mobileDevices.modal = undefined;
                this.sessionTransfers.modal = undefined;
                if (actionElement.dataset.backupId)
                    await this.sessionStorage.action(action, actionElement.dataset.id || this.selectedPhone, actionElement.dataset.backupId);
                else
                    await this.sessionStorage.action(action, actionElement.dataset.id || this.selectedPhone);
            }
            return;
        }
        if (action.startsWith('mobile-')) {
            if (this.identity?.role === 'admin')
                this.mobileDevices.action(action, actionElement.dataset.id || '');
            return;
        }
        if (action === 'open-google-maps') {
            if (this.identity?.role !== 'admin')
                return;
            this.sessionStorage?.reset();
            this.view = 'google-maps';
            this.selectedPhone = '';
            this.mobileOpen = false;
            this.render();
            try {
                await this.ownProfile.mapsSettings('GET');
            }
            catch (e) {
                this.showToast(this.messageFor(e), 'error');
            }
            return;
        }
        if (action === 'open-users' || action === 'open-settings' || action === 'open-account') {
            if (!this.identity || (action !== 'open-account') !== (this.identity.role === 'admin'))
                return;
            if (this.api.getToken().startsWith('mgr_key_'))
                return;
            this.sessionStorage?.reset();
            this.manager.reset();
            this.manager.knownPhones = this.sessions.map(session => ({ phone: sessionPhone(session), label: sessionLabel(session) }));
            this.view = action === 'open-account' ? 'account' : 'users';
            this.selectedPhone = '';
            this.mobileOpen = false;
            await this.manager.load(this.identity.role === 'admin');
            if (phone && this.view === 'users' && this.identity?.role === 'admin')
                this.manager.focusAssignment(phone);
            return;
        }
        if (['go-dashboard', 'open-resources', 'open-documentation', 'open-queues', 'open-redis', 'open-voip', 'open-session-webhooks', 'manage-session'].includes(action))
            this.manager?.reset();
        if (['go-dashboard', 'open-resources', 'open-documentation', 'open-queues', 'open-redis', 'open-voip', 'open-session-webhooks', 'manage-session', 'open-users'].includes(action)) {
            this.sessionStorage?.reset();
            this.voipBackups?.reset();
        }
        if (action === 'load-webhook-history') {
            await this.loadWebhookHistory();
        }
        else if (action === 'open-session-webhooks' || action === 'refresh-session-webhooks') {
            this.view = 'session-webhooks';
            this.mobileOpen = false;
            await this.loadSessionDestinations();
        }
        else if (action === 'edit-session-webhook') {
            this.editingSessionDestination = actionElement.dataset.id || '';
            this.render();
        }
        else if (action === 'delete-session-webhook') {
            if (window.confirm('Excluir este destino e cancelar suas entregas pendentes? As sessões não serão removidas.')) {
                try {
                    await this.api.deleteSessionDestination(actionElement.dataset.id || '');
                    this.editingSessionDestination = '';
                    await this.loadSessionDestinations();
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                }
            }
        }
        else if (action === 'select-current-session-webhooks') {
            const form = actionElement.closest('form');
            const server = form?.querySelector('[name="server"]')?.value.trim();
            form?.querySelectorAll('[name="session_ids"]').forEach(input => { input.checked = input.dataset.server === server; });
        }
        else if (action === 'toggle-sidebar') {
            this.collapsed = !this.collapsed;
            localStorage.setItem(SIDEBAR_KEY, `${this.collapsed}`);
            this.render();
        }
        else if (action === 'toggle-mobile-menu') {
            this.mobileOpen = !this.mobileOpen;
            this.render();
        }
        else if (action === 'toggle-theme') {
            this.toggleTheme();
        }
        else if (action === 'toggle-language') {
            this.toggleLanguage();
        }
        else if (action === 'logout') {
            this.logout();
        }
        else if (action === 'go-dashboard') {
            this.selectedPhone = '';
            this.view = 'dashboard';
            this.tab = 'overview';
            this.mobileOpen = false;
            this.render();
            globalThis.window?.scrollTo?.({ top: 0, left: 0 });
        }
        else if (action === 'open-resources') {
            this.selectedPhone = '';
            this.view = 'resources';
            this.mobileOpen = false;
            this.render();
            globalThis.window?.scrollTo?.({ top: 0, left: 0 });
            await this.resources.refresh();
        }
        else if (action === 'open-queues') {
            this.selectedPhone = '';
            this.view = 'queues';
            this.mobileOpen = false;
            this.render();
            await this.loadQueues();
        }
        else if (action === 'open-redis') {
            this.selectedPhone = '';
            this.view = 'redis';
            this.mobileOpen = false;
            this.render();
            await this.loadRedisKeys();
        }
        else if (action === 'open-documentation') {
            this.selectedPhone = '';
            this.view = 'documentation';
            this.mobileOpen = false;
            this.render();
        }
        else if (action === 'open-voip') {
            this.selectedPhone = '';
            this.view = 'voip';
            this.mobileOpen = false;
            this.render();
            await this.loadVoip();
        }
        else if (action === 'refresh-voip') {
            await this.loadVoip();
        }
        else if (action === 'voip-tab') {
            this.voipTab = actionElement.dataset.tab;
            this.render();
        }
        else if (action === 'new-voip-resource') {
            this.modal = { type: 'voip-resource', resource: actionElement.dataset.resource, id: generatedVoipResourceId(), isNew: true };
            this.render();
        }
        else if (action === 'refresh-voip-ai-models') {
            const form = actionElement.closest('form[data-form="voip-resource-fields"]');
            if (!form || this.modal?.type !== 'voip-resource' || this.modal.resource !== 'companies')
                return;
            for (const purpose of ['Transcription', 'Summary']) {
                if (form.querySelector(`[name="ai${purpose}Provider"]`)?.value === 'openrouter') {
                    void loadAiModels(form, purpose, path => this.api.voipConsole(path));
                }
            }
        }
        else if (action === 'show-voip-webhook-diagnostics' || action === 'refresh-voip-webhook-diagnostics') {
            const companyId = action === 'show-voip-webhook-diagnostics' ? actionElement.dataset.companyId || '' : this.modal?.type === 'voip-webhook-diagnostics' ? this.modal.companyId : '';
            if (!companyId)
                return;
            this.modal = { type: 'voip-webhook-diagnostics', companyId, loading: true };
            this.render();
            await this.refreshWebhookDiagnostics(companyId);
        }
        else if (action === 'prepare-voip-webhook-replay' && this.modal?.type === 'voip-webhook-diagnostics') {
            const eventId = actionElement.dataset.eventId || '';
            if (!this.modal.value?.items?.some(item => item.eventId === eventId && item.replayAllowed === true && item.destinationMatches === true && ['dead', 'pending'].includes(item.status)))
                return;
            this.modal.confirmIds = [eventId];
            this.modal.requestId = crypto.randomUUID();
            this.render();
        }
        else if (action === 'cancel-voip-webhook-replay' && this.modal?.type === 'voip-webhook-diagnostics') {
            this.modal.confirmIds = undefined;
            this.modal.requestId = undefined;
            this.render();
        }
        else if (action === 'confirm-voip-webhook-replay' && this.modal?.type === 'voip-webhook-diagnostics') {
            const modal = this.modal;
            if (modal.loading || !modal.confirmIds?.length || !modal.requestId)
                return;
            modal.loading = true;
            this.render();
            try {
                await this.api.voipConsole(`companies/${encodeURIComponent(modal.companyId)}/viperchat-webhook/replay`, 'POST', replayWebhookPayload(modal.confirmIds, modal.requestId));
                this.showToast('Reprocessamento agendado para o destino original.', 'success');
                await this.refreshWebhookDiagnostics(modal.companyId);
            }
            catch {
                if (this.modal === modal) {
                    modal.loading = false;
                    modal.error = 'Não foi possível agendar. Confira permissões, estado e destino; atualize o diagnóstico antes de tentar novamente.';
                    this.render();
                }
            }
        }
        else if (action === 'edit-voip-resource') {
            this.modal = { type: 'voip-resource', resource: actionElement.dataset.resource, id: actionElement.dataset.id || '' };
            this.render();
        }
        else if (action === 'toggle-voip-offline-automatic') {
            this.showOfflineAutomaticExtensions = !this.showOfflineAutomaticExtensions;
            this.render();
        }
        else if (action === 'show-voip-credentials') {
            try {
                const value = await this.api.voipConsole(`extensions/${encodeURIComponent(actionElement.dataset.id || '')}/credentials`);
                this.modal = { type: 'voip-credentials', value };
                this.render();
            }
            catch (error) {
                this.showToast(this.messageFor(error));
            }
        }
        else if (action === 'drop-voip-registration') {
            const extensionId = actionElement.dataset.extensionId || '';
            const registrationId = actionElement.dataset.registrationId || '';
            const registrationType = actionElement.dataset.registrationType || '';
            if (extensionId && registrationId && window.confirm('Desconectar este registro de ramal?')) {
                try {
                    await this.api.voipConsole(`extensions/${encodeURIComponent(extensionId)}/registrations/${encodeURIComponent(registrationId)}?type=${encodeURIComponent(registrationType)}`, 'DELETE');
                    this.showToast(t('Registro de ramal desconectado.'));
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error));
                }
            }
        }
        else if (action === 'edit-voip-recording-settings') {
            this.modal = { type: 'voip-recording-settings' };
            this.render();
        }
        else if (action === 'delete-voip-resource') {
            const resource = actionElement.dataset.resource || '';
            const id = actionElement.dataset.id || '';
            if (resource && id && window.confirm(`Excluir ${id}?`)) {
                try {
                    await this.api.voipConsole(`${encodeURIComponent(resource)}/${encodeURIComponent(id)}`, 'DELETE');
                    this.modal = undefined;
                    this.showToast(t('Configuração removida.'));
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error));
                }
            }
        }
        else if (action === 'play-voip-recording') {
            const recordId = actionElement.dataset.recordId || '';
            try {
                const blob = await this.api.voipRecording(recordId);
                if (this.identity?.role === 'user' && !this.canAccessScopedRecording(recordId))
                    return;
                if (this.voipRecordingUrls[recordId])
                    URL.revokeObjectURL(this.voipRecordingUrls[recordId]);
                this.voipRecordingUrls[recordId] = URL.createObjectURL(blob);
                this.render();
                void this.root
                    .querySelector(`[data-recording-player="${CSS.escape(recordId)}"]`)
                    ?.play()
                    .catch(() => undefined);
            }
            catch (error) {
                this.showToast(this.messageFor(error));
            }
        }
        else if (action === 'play-voip-transfer-audio') {
            const id = actionElement.dataset.id || '';
            try {
                const blob = await this.api.voipTransferAudio(id);
                if (this.voipTransferAudioUrls[id])
                    URL.revokeObjectURL(this.voipTransferAudioUrls[id]);
                this.voipTransferAudioUrls[id] = URL.createObjectURL(blob);
                this.render();
                void this.root
                    .querySelector(`[data-transfer-player="${CSS.escape(id)}"]`)
                    ?.play()
                    .catch(() => undefined);
            }
            catch (error) {
                this.showToast(this.messageFor(error));
            }
        }
        else if (action === 'download-voip-recording') {
            const recordId = actionElement.dataset.recordId || '';
            try {
                const blob = await this.api.voipRecording(recordId);
                if (this.identity?.role === 'user' && !this.canAccessScopedRecording(recordId))
                    return;
                const url = URL.createObjectURL(blob);
                const anchor = document.createElement('a');
                anchor.href = url;
                anchor.download = `${actionElement.dataset.callId || recordId}.${actionElement.dataset.recordingExtension || 'mp3'}`;
                anchor.click();
                window.setTimeout(() => URL.revokeObjectURL(url), 5000);
            }
            catch (error) {
                this.showToast(this.messageFor(error));
            }
        }
        else if (action === 'end-voip-call') {
            const session = actionElement.dataset.session || '';
            const callId = actionElement.dataset.callId || '';
            try {
                await this.api.voipCommand(session, callId, 'end');
                await this.loadVoip();
            }
            catch (error) {
                this.showToast(this.messageFor(error));
            }
        }
        else if (action === 'voip-history-page') {
            await this.loadVoipHistory(Number(actionElement.dataset.page || 1));
        }
        else if (action === 'reset-voip-history') {
            await this.loadVoipHistory(1, { search: '', startDate: '', endDate: '' });
        }
        else if (action === 'release-voip-router-lock') {
            const lockId = actionElement.dataset.lockId || '';
            if (lockId && window.confirm('Liberar esta reserva de roteamento?')) {
                try {
                    const result = await this.api.voipConsole(`router/locks/${encodeURIComponent(lockId)}`, 'DELETE');
                    this.voip = { ...this.voip, router: { ...(this.voip.router || {}), locks: result?.locks || [] } };
                    this.showToast('Reserva liberada.');
                    this.render();
                }
                catch (error) {
                    this.showToast(this.messageFor(error));
                }
            }
        }
        else if (action === 'refresh-queues') {
            await this.loadQueues();
        }
        else if (action === 'load-more-queues') {
            this.queueVisibleLimit += PAGE_SIZE;
            this.render();
        }
        else if (action === 'filter-queues-metric') {
            const metric = actionElement.dataset.metric;
            this.queueMetricFilter = this.queueMetricFilter === metric ? 'all' : metric;
            this.queueVisibleLimit = PAGE_SIZE;
            this.render();
        }
        else if (action === 'inspect-queue') {
            await this.inspectQueue(actionElement.dataset.queue || '');
        }
        else if (action === 'back-to-queues') {
            this.selectedQueue = '';
            this.queueMessages = [];
            this.queueMessageLimit = QUEUE_MESSAGE_PAGE_SIZE;
            this.queueMessageOrder = 'oldest';
            this.queueError = '';
            this.render();
        }
        else if (action === 'load-more-queue-messages') {
            this.queueMessageLimit = Math.min(QUEUE_MESSAGE_MAX, this.queueMessageLimit + QUEUE_MESSAGE_PAGE_SIZE);
            await this.inspectQueue(this.selectedQueue, false);
        }
        else if (action === 'open-queue-purge') {
            this.modal = { type: 'queue-purge', queue: actionElement.dataset.queue || '' };
            this.render();
        }
        else if (action === 'refresh-redis') {
            await this.loadRedisKeys();
        }
        else if (action === 'toggle-redis-node') {
            await this.toggleRedisNode(actionElement.dataset.prefix || '');
        }
        else if (action === 'select-redis-key') {
            await this.loadRedisKey(actionElement.dataset.key || '');
        }
        else if (action === 'add-redis-key') {
            this.selectedRedisKey = undefined;
            this.modal = { type: 'redis-editor' };
            this.render();
        }
        else if (action === 'edit-redis-key') {
            if (this.selectedRedisKey) {
                this.modal = { type: 'redis-editor' };
                this.render();
            }
        }
        else if (action === 'delete-redis-key') {
            if (this.selectedRedisKey) {
                this.modal = { type: 'redis-delete', key: this.selectedRedisKey.key };
                this.render();
            }
        }
        else if (action === 'delete-redis-prefix') {
            const prefix = actionElement.dataset.prefix || '';
            if (prefix) {
                this.modal = { type: 'redis-delete-prefix', prefix };
                this.render();
            }
        }
        else if (action === 'refresh') {
            await this.loadSessions().catch(() => undefined);
        }
        else if (action === 'load-more-sessions') {
            this.sessionVisibleLimit += PAGE_SIZE;
            this.render();
        }
        else if (action === 'new-session') {
            this.modal = { type: 'new-session' };
            this.render();
        }
        else if (action === 'manage-session') {
            await this.openSession(phone);
        }
        else if (action === 'session-tab') {
            await this.openSessionTab(actionElement.dataset.tab);
        }
        else if (action === 'connect-session') {
            await this.openConnection(phone);
        }
        else if (action === 'request-connection') {
            await this.requestConnection(phone);
        }
        else if (action === 'test-message') {
            this.modal = { type: 'message', phone, recipient: actionElement.dataset.recipient };
            this.render();
        }
        else if (action === 'add-contact') {
            if (this.selectedPhone) {
                this.modal = { type: 'contact-name', phone: this.selectedPhone };
                this.render();
            }
        }
        else if (action === 'recover-contact-crypto') {
            const contact = this.contacts.items.find(item => item.user_id === actionElement.dataset.recipient);
            const button = actionElement;
            if (!contact || !this.selectedPhone || button.disabled)
                return;
            button.disabled = true;
            try {
                if (await recoverContactCrypto(this.api, this.selectedPhone, contact)) {
                    this.showToast(t('Criptografia reconstruída para este LID. Nenhuma mensagem foi reenviada; a entrega não foi confirmada.'), 'success');
                }
            }
            catch (error) {
                this.showToast(this.messageFor(error), 'error');
            }
            finally {
                button.disabled = false;
            }
        }
        else if (action === 'edit-contact-name') {
            const contact = this.contacts.items.find(item => item.user_id === actionElement.dataset.recipient);
            if (contact?.phone_number && this.selectedPhone) {
                this.modal = { type: 'contact-name', phone: this.selectedPhone, contact };
                this.render();
            }
        }
        else if (action === 'deregister-session') {
            this.modal = { type: 'deregister', phone };
            this.render();
        }
        else if (action === 'confirm-deregister') {
            await this.deregister(phone);
        }
        else if (action === 'reload-contacts') {
            await this.loadContacts(true);
        }
        else if (action === 'load-more-contacts') {
            const target = this.contactsVisibleLimit + PAGE_SIZE;
            while (filterContacts(this.contacts.items, this.contactsQuery).length < target && this.contacts.hasMore) {
                const previousCursor = this.contacts.cursor;
                const previousCount = this.contacts.items.length;
                await this.loadContacts(false);
                if (this.contacts.cursor === previousCursor && this.contacts.items.length === previousCount)
                    break;
            }
            this.contactsVisibleLimit = target;
            this.render();
        }
        else if (action === 'reload-groups') {
            await this.loadGroups(true);
        }
        else if (action === 'load-more-groups') {
            await this.loadGroups(false);
        }
        else if (action === 'new-webhook') {
            this.modal = { type: 'webhook', phone: this.selectedPhone, index: -1 };
            this.render();
        }
        else if (action === 'edit-webhook') {
            this.modal = {
                type: 'webhook',
                phone: this.selectedPhone,
                index: Number(actionElement.dataset.webhookIndex),
            };
            this.render();
        }
        else if (action === 'delete-webhook') {
            await this.deleteWebhook(Number(actionElement.dataset.webhookIndex));
        }
        else if (action === 'toggle-tooltip') {
            this.toggleTooltip(actionElement);
        }
        else if (action === 'toggle-secret') {
            this.toggleSecret(actionElement);
        }
        else if (action === 'copy-secret') {
            await this.copySecret(actionElement);
        }
        else if (action === 'copy-value') {
            await this.copyValue(actionElement);
        }
    }
    async handleSubmit(event) {
        const form = event.target;
        if (!(form instanceof HTMLFormElement) || !form.dataset.form)
            return;
        event.preventDefault();
        const data = new FormData(form);
        if (form.dataset.form === 'resource-logs') {
            if (this.identity?.role === 'admin')
                this.resources.logs.submit(data);
            return;
        }
        if (form.dataset.form === 'profile-maps-settings') {
            if (this.identity?.role !== 'admin')
                return;
            try {
                await this.ownProfile.mapsSettings('PUT', String(data.get('mapsApiKey') || ''));
                this.showToast('Chave Google Maps salva.');
            }
            catch (e) {
                this.showToast(this.messageFor(e), 'error');
            }
            return;
        }
        if (form.dataset.form.startsWith('profile-')) {
            if (form.dataset.form === 'profile-delete-cover' && !window.confirm('Remover esta capa do WhatsApp?'))
                return;
            const editor = form.closest('fieldset');
            if (editor)
                editor.disabled = true;
            try {
                await this.ownProfile.submit(form.dataset.form.slice(8), data);
            }
            catch (e) {
                this.showToast(this.messageFor(e), 'error');
            }
            finally {
                if (editor)
                    editor.disabled = false;
            }
            return;
        }
        if (form.dataset.form.startsWith('companion-')) {
            if (this.identity?.role === 'admin')
                await this.mobileCompanions.submit(form.dataset.form, data);
            return;
        }
        if (form.dataset.form.startsWith('transfer-')) {
            if (this.identity?.role === 'admin')
                await this.sessionTransfers.submit(form.dataset.form, data);
            return;
        }
        if (form.dataset.form === 'voip-backup-confirm') {
            if (this.identity?.role === 'admin')
                await this.voipBackups.submit(data);
            return;
        }
        if (form.dataset.form.startsWith('storage-')) {
            if (this.identity?.role === 'admin')
                await this.sessionStorage.submit(form.dataset.form, data);
            return;
        }
        if (form.dataset.form.startsWith('mobile-')) {
            if (this.identity?.role === 'admin')
                await this.mobileDevices.submit(form.dataset.form, data);
            return;
        }
        if (form.dataset.form.startsWith('manager-')) {
            if (this.api.getToken().startsWith('mgr_key_'))
                return;
            if (this.identity)
                await this.manager.form(form.dataset.form, data, this.identity.role === 'admin');
            if (this.manager.passwordChanged) {
                this.logout(false);
                this.loginError = 'Senha alterada. Entre novamente com a nova senha.';
                this.render();
            }
            return;
        }
        if (this.identity?.role === 'user') {
            if (form.dataset.form === 'voip-sip-mode') {
                if (!this.canEditScopedSipMode(`${data.get('extensionId') || ''}`))
                    return;
                if (!['extension', 'trunk'].includes(`${data.get('sipEndpointMode') || ''}`))
                    return;
            }
            else if (form.dataset.form === 'voip-history-filter') {
                if (this.voip.capabilities?.history !== true)
                    return;
            }
            else if (/(redis|queue|voip)/.test(form.dataset.form) || ['new-session', 'session-destination'].includes(form.dataset.form))
                return;
        }
        const finishSubmitFeedback = SAVE_FORM_NAMES.has(form.dataset.form) ? this.beginSubmitFeedback(form) : undefined;
        try {
            if (form.dataset.form === 'contact-name') {
                if (this.modal?.type !== 'contact-name')
                    return;
                const editing = this.modal;
                try {
                    await saveContactName(this.api, editing.phone, editing.contact || { phone_number: `${data.get('phone_number') || ''}` }, `${data.get('full_name') || ''}`);
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                    return;
                }
                if (this.modal === editing)
                    this.modal = undefined;
                if (this.selectedPhone === editing.phone) {
                    if (!editing.contact)
                        this.contactsQuery = '';
                    await this.loadContacts(true);
                }
                this.showToast(t('Nome do contato salvo.'), 'success');
            }
            else if (form.dataset.form === 'session-destination') {
                try {
                    await this.api.saveSessionDestination(sessionDestinationPayload(data), `${data.get('id') || ''}`);
                    this.editingSessionDestination = '';
                    await this.loadSessionDestinations();
                    this.showToast('Destino salvo.', 'success');
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                }
            }
            else if (form.dataset.form === 'login') {
                await this.loginWithPassword(`${data.get('username') || ''}`, `${data.get('password') || ''}`);
            }
            else if (form.dataset.form === 'legacy-login') {
                await this.login(`${data.get('token') || ''}`);
            }
            else if (form.dataset.form === 'new-session') {
                await this.createSession(data);
            }
            else if (form.dataset.form === 'session-config') {
                await this.saveSessionConfig(data);
            }
            else if (form.dataset.form === 'restore-webhook-history') {
                await this.restoreWebhookHistory(data);
            }
            else if (form.dataset.form === 'webhook') {
                await this.saveWebhook(data, Number(form.dataset.webhookIndex));
            }
            else if (form.dataset.form === 'test-message') {
                await this.sendTestMessage(data);
            }
            else if (form.dataset.form === 'queue-purge') {
                await this.purgeQueue(data);
            }
            else if (form.dataset.form === 'redis-save') {
                await this.saveRedisKey(data);
            }
            else if (form.dataset.form === 'redis-delete') {
                await this.deleteRedisKey(data);
            }
            else if (form.dataset.form === 'redis-delete-prefix') {
                await this.deleteRedisPrefix(data);
            }
            else if (form.dataset.form === 'redis-query') {
                await this.runRedisQuery(data);
            }
            else if (form.dataset.form === 'voip-call') {
                try {
                    await this.api.voipStartCall(`${data.get('session') || ''}`, `${data.get('peerJid') || ''}`, `${data.get('extensionId') || ''}`);
                    this.showToast(t('Chamada iniciada.'));
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error));
                }
            }
            else if (form.dataset.form === 'voip-transfer') {
                try {
                    await this.api.voipTransfer(`${data.get('callId') || ''}`, `${data.get('targetExtensionId') || ''}`);
                    this.showToast(t('Transferência iniciada.'));
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error));
                }
            }
            else if (form.dataset.form === 'voip-resource') {
                try {
                    const resource = `${data.get('resource') || ''}`;
                    const id = `${data.get('id') || ''}`.trim();
                    const payload = JSON.parse(`${data.get('payload') || '{}'}`);
                    if (!resource || !id)
                        throw new Error('resource_and_id_required');
                    await this.api.voipConsole(`${encodeURIComponent(resource)}/${encodeURIComponent(id)}`, 'PUT', payload);
                    this.showToast(t('Configuração salva.'), 'success');
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                }
            }
            else if (form.dataset.form === 'voip-resource-delete') {
                try {
                    const resource = `${data.get('resource') || ''}`;
                    const id = `${data.get('id') || ''}`;
                    await this.api.voipConsole(`${encodeURIComponent(resource)}/${encodeURIComponent(id)}`, 'DELETE');
                    this.showToast(t('Configuração removida.'));
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error));
                }
            }
            else if (form.dataset.form === 'voip-console-json') {
                try {
                    await this.api.voipConsole(`${data.get('path') || ''}`, 'PUT', JSON.parse(`${data.get('payload') || '{}'}`));
                    this.showToast(t('Configuração salva.'), 'success');
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                }
            }
            else if (form.dataset.form === 'voip-resource-fields') {
                try {
                    const resource = `${data.get('resource') || ''}`;
                    const editingId = this.modal?.type === 'voip-resource' && this.modal.resource === resource ? this.modal.id : '';
                    const id = editingId || `${data.get('id') || ''}`.trim();
                    if (!resource || !id)
                        throw new Error('resource_and_id_required');
                    const payload = this.voipResourcePayload(resource, data);
                    payload.id = id;
                    await this.api.voipConsole(`${encodeURIComponent(resource)}/${encodeURIComponent(id)}`, 'PUT', payload);
                    const transferAudioFile = data.get('transferAudioFile');
                    if (resource === 'extensionGroups' && transferAudioFile instanceof File && transferAudioFile.size > 0) {
                        const supported = ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/wave', 'audio/x-wav', 'application/octet-stream'];
                        if (transferAudioFile.type && !supported.includes(transferAudioFile.type))
                            throw new Error('unsupported_transfer_audio_type');
                        await this.api.voipUploadTransferAudio(id, transferAudioFile);
                    }
                    this.modal = undefined;
                    this.showToast(t('Configuração salva.'), 'success');
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                }
            }
            else if (form.dataset.form === 'voip-sip-mode') {
                try {
                    const extensionId = `${data.get('extensionId') || ''}`.trim();
                    const sipEndpointMode = `${data.get('sipEndpointMode') || ''}`;
                    if (!extensionId)
                        throw new Error('extension_id_required');
                    if (!['extension', 'trunk'].includes(sipEndpointMode))
                        throw new Error('Modo SIP inválido.');
                    await this.api.voipConsole(`extensions/${encodeURIComponent(extensionId)}/sip-mode`, 'PUT', { sipEndpointMode });
                    this.modal = undefined;
                    this.showToast(t('Configuração salva.'), 'success');
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                }
            }
            else if (form.dataset.form === 'voip-recording-settings') {
                try {
                    await this.api.voipConsole('recording/settings', 'PUT', this.voipRecordingSettingsPayload(data));
                    this.modal = undefined;
                    this.showToast(t('Configuração salva.'), 'success');
                    await this.loadVoip();
                }
                catch (error) {
                    this.showToast(this.messageFor(error), 'error');
                }
            }
            else if (form.dataset.form === 'voip-history-filter') {
                await this.loadVoipHistory(1, {
                    search: `${data.get('search') || ''}`.trim(),
                    startDate: `${data.get('startDate') || ''}`.trim(),
                    endDate: `${data.get('endDate') || ''}`.trim(),
                });
            }
            else if (form.dataset.form === 'voip-router-inbound') {
                await this.simulateVoipRoute('inbound', {
                    sessionId: `${data.get('sessionId') || ''}`,
                    callId: `console-${Date.now()}`,
                });
            }
            else if (form.dataset.form === 'voip-router-outbound') {
                await this.simulateVoipRoute('outbound', {
                    extensionId: `${data.get('extensionId') || ''}`,
                    target: `${data.get('target') || ''}`,
                });
            }
        }
        finally {
            finishSubmitFeedback?.();
        }
    }
    async refreshWebhookDiagnostics(companyId) {
        try {
            const value = await this.api.voipConsole(`companies/${encodeURIComponent(companyId)}/viperchat-webhook/diagnostics?status=all&limit=50`);
            if (this.modal?.type === 'voip-webhook-diagnostics' && this.modal.companyId === companyId) {
                this.modal = { type: 'voip-webhook-diagnostics', companyId, value };
            }
        }
        catch {
            if (this.modal?.type === 'voip-webhook-diagnostics' && this.modal.companyId === companyId) {
                this.modal.loading = false;
                this.modal.error = 'Diagnóstico indisponível. Confira a conexão e a permissão administrativa.';
            }
        }
        this.render();
    }
    voipResourcePayload(resource, data) {
        const value = (name) => `${data.get(name) || ''}`.trim();
        const values = (name) => data
            .getAll(name)
            .map((item) => `${item}`)
            .filter(Boolean);
        const payload = { id: value('id'), enabled: data.has('enabled') };
        const put = (...names) => names.forEach((name) => {
            if (value(name))
                payload[name] = value(name);
        });
        const putEditable = (...names) => names.forEach((name) => {
            payload[name] = value(name);
        });
        if (resource === 'companies') {
            payload.viperchatWebhook = voipWebhookPayload(data);
            putEditable('label', 'timeZone', 'aiTranscriptionProvider', 'aiSummaryProvider', 'aiTranscriptionBaseUrl', 'aiTranscriptionModel', 'aiTranscriptionLanguage', 'aiSummaryBaseUrl', 'aiSummaryModel', 'aiSummaryPrompt');
            put('aiTranscriptionApiKey', 'aiSummaryApiKey');
            payload.aiSummaryEnabled = data.has('aiSummaryEnabled');
            payload.aiIncludeTranscript = data.has('aiIncludeTranscript');
        }
        if (resource === 'accounts') {
            putEditable('defaultDdi', 'defaultDdd');
            putEditable('label', 'companyId', 'phoneNumber', 'outboundAccessPrefix');
            payload.maxConcurrentCalls = this.voipConcurrentCallLimit(data.get('maxConcurrentCalls'));
            if (!data.has('chatwootRecordingInactive')) {
                putEditable('chatwootBaseUrl', 'chatwootAccountId', 'chatwootInboxId');
                put('chatwootApiAccessToken');
                payload.chatwootRecordingEnabled = data.has('chatwootRecordingEnabled');
                payload.chatwootPrivateNote = data.has('chatwootPrivateNote');
            }
        }
        if (resource === 'lineGroups') {
            put('label', 'companyId');
            payload.inboundSessionIds = values('inboundSessionIds');
            payload.outboundPrioritySessionIds = outboundPriorityPayload(data);
            payload.targetExtensionGroupIds = values('targetExtensionGroupIds');
        }
        if (resource === 'extensionGroups') {
            put('label', 'companyId');
            const extensionIds = values('extensionIds');
            payload.extensionIds = extensionIds;
            payload.extensionPermissions = voipGroupPermissionsPayload(data, extensionIds, 'extension');
            payload.extensionDistances = Object.fromEntries(extensionIds.map(extensionId => {
                const raw = Number(value(`extensionDistance:${extensionId}`));
                return [extensionId, Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 1];
            }));
        }
        if (resource === 'sessions') {
            put('label', 'unoSession', 'companyId', 'accountId');
            payload.extensions = values('extensions');
            payload.ringTimeoutSeconds = Number(value('ringTimeoutSeconds') || 20);
            payload.basicInboundEnabled = !data.has('disableBasicInbound');
        }
        if (resource === 'extensions') {
            putEditable('defaultDdi', 'defaultDdd');
            put('displayName', 'dialNumber', 'username', 'password', 'companyId', 'type', 'sipEndpointMode');
            const groupIds = values('extensionGroupIds');
            const extensionId = this.modal?.type === 'voip-resource' && this.modal.resource === 'extensions' ? this.modal.id : value('id');
            const current = (this.voip.extensions || []).find((item) => `${item.id}` === extensionId);
            payload.extensionGroupIds = groupIds;
            payload.extensionGroupPermissions = voipGroupPermissionsPayload(data, groupIds, 'group');
            payload.extensionGroupDistances = Object.fromEntries(groupIds.map((groupId, index) => {
                const raw = value(`extensionGroupDistance:${groupId}`);
                const currentDistance = Number(current?.extensionGroupDistances?.[groupId]);
                const distance = raw ? Number(raw) : Number.isFinite(currentDistance) && currentDistance > 0 ? currentDistance : index + 1;
                return [groupId, Math.max(1, Number.isFinite(distance) ? distance : index + 1)];
            }));
        }
        return payload;
    }
    voipConcurrentCallLimit(value) {
        const parsed = Number(value);
        return Math.min(32, Math.max(2, Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 2));
    }
    voipRecordingSettingsPayload(data) {
        const value = (name) => `${data.get(name) || ''}`.trim();
        const payload = {
            enabled: data.has('enabled'),
            provider: value('provider'),
            format: value('format'),
            localDir: value('localDir'),
            retentionDays: Number(value('retentionDays') || 0),
            stereo: data.has('stereo'),
            deleteLocalAfterUpload: data.has('deleteLocalAfterUpload'),
            s3Endpoint: value('s3Endpoint'),
            s3Region: value('s3Region'),
            s3Bucket: value('s3Bucket'),
            s3AccessKeyId: value('s3AccessKeyId'),
            s3ForcePathStyle: data.has('s3ForcePathStyle'),
            s3PublicBaseUrl: value('s3PublicBaseUrl'),
            s3PresignTtlSeconds: Math.max(60, Number(value('s3PresignTtlSeconds') || 3600)),
        };
        if (value('s3SecretAccessKey'))
            payload.s3SecretAccessKey = value('s3SecretAccessKey');
        return payload;
    }
    handleFilter(event) {
        const input = event.target;
        if (event.type === 'change' && input.matches('input[type="checkbox"][name="confirm"]') && input.closest('form[data-form^="storage-"]')) {
            if (this.identity?.role === 'admin')
                this.sessionStorage.setConfirmed(input.checked);
            return;
        }
        const dialingForm = input.closest('form[data-form="voip-resource-fields"]');
        if (dialingForm && input.name.startsWith('viperchatWebhook.')) {
            syncVoipWebhookFields(dialingForm);
            return;
        }
        if (dialingForm && ['aiTranscriptionProvider', 'aiSummaryProvider'].includes(input.name)) {
            void loadAiModels(dialingForm, input.name === 'aiTranscriptionProvider' ? 'Transcription' : 'Summary', path => this.api.voipConsole(path), true);
            return;
        }
        if (dialingForm && (input.name === 'defaultDdi' || input.name === 'defaultDdd')) {
            input.dataset.manuallyEdited = 'true';
        }
        if (dialingForm && input.name === 'phoneNumber') {
            const defaults = inferBrazilianDialingDefaults(input.value);
            for (const name of ['defaultDdi', 'defaultDdd']) {
                const field = dialingForm.querySelector(`[name="${name}"]`);
                if (field && !field.dataset.manuallyEdited && (!field.value || field.dataset.suggested)) {
                    field.value = defaults[name];
                    field.dataset.suggested = 'true';
                }
            }
        }
        if (input.matches('[data-companion-history]')) {
            this.mobileCompanions.setSendHistory(input.checked);
            return;
        }
        if (input.matches('[data-companion-code]')) {
            const field = input;
            const position = formatCompanionCode(field.value.slice(0, field.selectionStart ?? field.value.length)).length;
            field.value = formatCompanionCode(field.value);
            field.setSelectionRange(position, position);
            return;
        }
        if (input.dataset.filter === 'voip-options') {
            const picker = input.closest('[data-voip-option-picker]');
            const query = input.value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
            const selectedCompanyId = input.closest('form')?.querySelector('[data-voip-company-choice]:checked')?.value || picker?.dataset.selectedCompanyId || '';
            let visible = 0;
            picker?.querySelectorAll('[data-voip-option]').forEach(option => {
                const companyId = option.dataset.companyId || '';
                const strictCompany = picker.hasAttribute('data-voip-strict-company');
                const companyMatches = !picker.hasAttribute('data-voip-company-dependent')
                    || !selectedCompanyId
                    || (strictCompany ? companyId === selectedCompanyId : !companyId || companyId === selectedCompanyId);
                const matches = companyMatches && (!query || `${option.dataset.search || ''}`.includes(query));
                option.hidden = !matches;
                if (matches)
                    visible += 1;
            });
            const empty = picker?.querySelector('[data-voip-options-empty]');
            if (empty)
                empty.hidden = visible > 0;
            return;
        }
        if (input.matches('[data-voip-company-choice]')) {
            const form = input.closest('form');
            const selectedCompanyId = input.value;
            const dropdown = input.closest('[data-searchable-dropdown]');
            const dropdownLabel = dropdown?.querySelector('[data-searchable-dropdown-label]');
            const optionLabel = input.closest('[data-voip-option]')?.querySelector('[data-voip-option-label]');
            if (dropdownLabel && optionLabel)
                dropdownLabel.textContent = optionLabel.textContent || 'Selecione';
            if (dropdown)
                dropdown.open = false;
            form?.querySelectorAll('[data-voip-company-dependent]').forEach(picker => {
                picker.dataset.selectedCompanyId = selectedCompanyId;
                const search = picker.querySelector('[data-filter="voip-options"]');
                if (search)
                    search.value = '';
                let visible = 0;
                picker.querySelectorAll('[data-voip-option]').forEach(option => {
                    const companyId = option.dataset.companyId || '';
                    const matches = picker.hasAttribute('data-voip-strict-company')
                        ? companyId === selectedCompanyId
                        : !companyId || companyId === selectedCompanyId;
                    option.hidden = !matches;
                    const choice = option.querySelector('input[type="checkbox"], input[type="radio"]');
                    if (!matches && choice?.checked) {
                        choice.checked = false;
                        if (choice.type === 'checkbox')
                            this.refreshVoipMembershipDistance(choice);
                        const dependentDropdown = choice.closest('[data-searchable-dropdown]');
                        const dependentLabel = dependentDropdown?.querySelector('[data-searchable-dropdown-label]');
                        if (dependentLabel)
                            dependentLabel.textContent = 'Selecione';
                    }
                    if (matches)
                        visible += 1;
                });
                const empty = picker.querySelector('[data-voip-options-empty]');
                if (empty)
                    empty.hidden = visible > 0;
                this.refreshVoipMultiSelectLabel(picker);
                refreshOutboundPriority(picker);
            });
            this.refreshVoipGroupDistanceFields(form);
            return;
        }
        if (input.matches('[data-searchable-multiselect] input[type="checkbox"]')) {
            if (input.hasAttribute('data-voip-direction'))
                return;
            this.refreshVoipMultiSelectLabel(input);
            refreshOutboundPriority(input);
            this.refreshVoipMembershipDistance(input);
            this.refreshVoipGroupDistanceFields(input.closest('form'));
            return;
        }
        if (input.dataset.filter === 'mobile-query') {
            this.mobileDevices.query = input.value;
            this.renderAndRestoreFilter('mobile-query');
        }
        else if (input.dataset.filter === 'mobile-status') {
            this.mobileDevices.statusFilter = input.value;
            this.render();
        }
        else if (input.dataset.filter === 'query') {
            this.query = input.value;
            this.sessionVisibleLimit = PAGE_SIZE;
            this.render();
            const next = this.root.querySelector('[data-filter="query"]');
            next?.focus();
            next?.setSelectionRange(next.value.length, next.value.length);
        }
        else if (input.dataset.filter === 'status') {
            this.statusFilter = input.value;
            this.sessionVisibleLimit = PAGE_SIZE;
            this.render();
        }
        else if (input.dataset.filter === 'contacts-query') {
            const previousQueryLength = this.contactsQuery.trim().length;
            this.contactsQuery = input.value;
            this.renderAndRestoreFilter('contacts-query');
            if (this.contactSearchTimer)
                window.clearTimeout(this.contactSearchTimer);
            const queryLength = this.contactsQuery.trim().length;
            if (queryLength > 0 && queryLength < CONTACT_SEARCH_MIN_LENGTH && previousQueryLength < CONTACT_SEARCH_MIN_LENGTH)
                return;
            this.contactSearchTimer = window.setTimeout(() => {
                void this.loadContacts(true);
            }, 300);
        }
        else if (input.dataset.filter === 'groups-query') {
            this.groupsQuery = input.value;
            this.renderAndRestoreFilter('groups-query');
            if (this.groupSearchTimer)
                window.clearTimeout(this.groupSearchTimer);
            this.groupSearchTimer = window.setTimeout(() => {
                void this.loadGroups(true);
            }, 300);
        }
        else if (input.dataset.filter === 'voip-query') {
            this.voipQueries[this.voipTab] = input.value;
            this.renderAndRestoreFilter('voip-query');
        }
        else if (input.dataset.filter === 'queues-query') {
            this.queueQuery = input.value;
            this.queueVisibleLimit = PAGE_SIZE;
            this.renderAndRestoreFilter('queues-query');
        }
        else if (input.dataset.filter === 'queues-session') {
            this.queueSession = input.value;
            this.queueVisibleLimit = PAGE_SIZE;
            this.queueMessages = [];
            this.queueMessageLimit = QUEUE_MESSAGE_PAGE_SIZE;
            if (this.selectedQueue)
                void this.inspectQueue(this.selectedQueue);
            else
                this.render();
        }
        else if (input.dataset.filter === 'queue-message-order') {
            this.queueMessageOrder = input.value === 'sample_newest' ? 'sample_newest' : 'oldest';
            this.render();
        }
        else if (input.dataset.filter === 'redis-query') {
            this.redisQuery = input.value;
            this.redisSearchCollapsedPrefixes.clear();
            this.renderAndRestoreFilter('redis-query');
            if (this.redisSearchTimer)
                window.clearTimeout(this.redisSearchTimer);
            this.redisSearchTimer = window.setTimeout(() => {
                void this.loadRedisKeys();
            }, 300);
        }
        else if (input.dataset.filter === 'redis-session') {
            this.redisSession = input.value;
            this.redisSearchCollapsedPrefixes.clear();
            void this.loadRedisKeys();
        }
    }
    refreshVoipMultiSelectLabel(container) {
        const dropdown = container.closest('[data-searchable-multiselect]');
        const label = dropdown?.querySelector('[data-searchable-dropdown-label]');
        if (!dropdown || !label)
            return;
        const count = dropdown.querySelectorAll('input[type="checkbox"]:checked:not([data-voip-direction])').length;
        label.textContent = count === 0 ? 'Nenhum selecionado' : count === 1 ? '1 selecionado' : `${count} selecionados`;
    }
    refreshVoipMembershipDistance(input) {
        const row = input.closest('[data-voip-membership-row]');
        const distance = row?.querySelector('[data-voip-membership-distance]');
        const distanceInput = distance?.querySelector('input');
        if (!row || !distance || !distanceInput)
            return;
        distance.hidden = !input.checked;
        distanceInput.disabled = !input.checked;
        const permissions = row.querySelector('[data-voip-permissions]');
        if (permissions) {
            permissions.hidden = !input.checked;
            permissions.querySelectorAll('input').forEach(field => { field.disabled = !input.checked; });
        }
    }
    refreshVoipGroupDistanceFields(form) {
        form?.querySelectorAll('[data-voip-group-distance]').forEach(field => {
            const groupId = field.dataset.groupId || '';
            const choice = Array.from(form.querySelectorAll('input[name="extensionGroupIds"]'))
                .find(input => input.value === groupId);
            const distanceInput = field.querySelector('input');
            const visible = choice?.checked === true;
            field.hidden = !visible;
            if (distanceInput)
                distanceInput.disabled = !visible;
            const permissions = field.querySelector('[data-voip-permissions]');
            if (permissions) {
                permissions.hidden = !visible;
                permissions.querySelectorAll('input').forEach(input => { input.disabled = !visible; });
            }
        });
    }
    async loginWithPassword(username, password) {
        this.loginError = '';
        try {
            const result = await this.api.request('/manager/login', {
                method: 'POST', body: JSON.stringify({ username: username.trim(), password }),
            });
            await this.login(result.token);
        }
        catch (error) {
            this.loginError = this.messageFor(error);
            this.render();
        }
    }
    async login(token) {
        this.api.setToken(token);
        this.loginError = '';
        try {
            this.identity = await managerIdentity(this.api);
            await this.loadSessions(true);
            sessionStorage.setItem(TOKEN_KEY, token.trim());
            localStorage.removeItem(TOKEN_KEY);
            this.startRefreshTimer();
            this.startVersionTimer();
        }
        catch (error) {
            this.logout(false);
            this.loginError = this.messageFor(error);
            this.render();
        }
    }
    logout(notifyServer = true) {
        if (notifyServer && this.identity)
            void this.api.request('/manager/logout', { method: 'POST' }).catch(() => undefined);
        localStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(TOKEN_KEY);
        this.api.setToken('');
        this.identity = null;
        this.voipBackups?.reset();
        this.resources?.reset();
        this.manager.reset();
        this.contacts = emptyContactState();
        this.mobileDevices?.reset();
        this.sessionTransfers?.reset();
        this.sessionStorage?.reset();
        this.groups = [];
        this.query = '';
        this.statusFilter = 'all';
        this.contactsQuery = '';
        this.groupsQuery = '';
        this.groupsCursor = '0';
        this.groupsHasMore = false;
        this.tab = 'overview';
        this.loading = false;
        this.loadingSection = false;
        this.sectionError = '';
        this.toast = undefined;
        this.loginError = '';
        this.connectionEvent = undefined;
        this.connectionLoading = false;
        this.webhookHistoryRequest++;
        this.webhookHistorySnapshots = [];
        this.webhookHistoryError = '';
        this.webhookHistoryLoading = false;
        this.queues = [];
        this.queueMessages = [];
        this.selectedQueue = '';
        this.queueError = '';
        this.queueQuery = '';
        this.queueSession = '';
        this.redisKeys = [];
        this.redisTree = {};
        this.redisExpandedPrefixes.clear();
        this.redisSearchCollapsedPrefixes.clear();
        this.selectedRedisKey = undefined;
        this.redisQueryResult = undefined;
        this.redisError = '';
        this.redisQuery = '';
        this.redisSession = '';
        this.voip = { bridges: [], calls: [] };
        this.voipRouterResult = undefined;
        this.voipError = '';
        this.voipQueries = {};
        Object.values(this.voipRecordingUrls).forEach(url => URL.revokeObjectURL(url));
        Object.values(this.voipTransferAudioUrls).forEach(url => URL.revokeObjectURL(url));
        this.voipRecordingUrls = {};
        this.voipTransferAudioUrls = {};
        for (const timer of [this.redisSearchTimer, this.groupSearchTimer, this.contactSearchTimer])
            if (timer)
                window.clearTimeout(timer);
        if (this.refreshTimer)
            window.clearInterval(this.refreshTimer);
        this.refreshTimer = undefined;
        this.sessions = [];
        this.sessionDestinations = [];
        this.editingSessionDestination = '';
        this.sessionDestinationError = '';
        this.selectedPhone = '';
        this.view = 'dashboard';
        this.modal = undefined;
        this.socket.clear();
        this.contactPictures.clear();
        if (this.versionTimer)
            window.clearInterval(this.versionTimer);
        this.versionTimer = undefined;
        this.versionStatus = emptyVersionStatus();
        this.render();
    }
    async loadSessions(initial = false) {
        if (this.loading)
            return;
        this.loading = true;
        if (!initial && !this.sessionStorage?.modal && !this.voipBackups?.open)
            this.render();
        const token = this.api.getToken();
        try {
            const sessions = await this.api.sessions();
            if (token !== this.api.getToken())
                return;
            this.sessions = sessions;
            await this.mobileDevices.load(this.identity?.role === 'admin');
            if (this.identity?.role === 'admin')
                await this.sessionTransfers.refresh();
            if (token !== this.api.getToken())
                return;
            this.refreshIn = REFRESH_SECONDS;
            this.loginError = '';
            if (this.selectedPhone) {
                const selected = this.findSession(this.selectedPhone);
                if (!selected)
                    this.selectedPhone = '';
            }
        }
        catch (error) {
            if (token !== this.api.getToken())
                return;
            if (error instanceof ApiError && [401, 403].includes(error.status)) {
                this.logout(false);
                this.loginError = t('Token inválido ou sem permissão.');
            }
            else {
                this.showToast(this.messageFor(error));
            }
            throw error;
        }
        finally {
            this.loading = false;
            if (shouldRenderBackgroundUpdate(this.tab === 'profile' || !!this.modal || !!this.sessionStorage?.modal || !!this.voipBackups?.open || !!this.mobileDevices?.modal || !!this.sessionTransfers?.modal || !!this.mobileCompanions?.isCapturing))
                this.render();
        }
    }
    tickRefresh() {
        if (this.view === 'resources') {
            if (this.api.getToken() && this.identity?.role === 'admin' && !this.resources?.logs?.opened && document.visibilityState !== 'hidden')
                void this.resources?.control?.poll();
            if (this.api.getToken() && this.identity?.role === 'admin' && !this.resources?.open && !this.resources?.logs?.opened && !this.modal && document.visibilityState !== 'hidden')
                void this.resources?.refresh();
            return;
        }
        if (!this.api.getToken() || this.modal || this.sessionStorage?.modal || this.voipBackups?.open || this.manager?.pending || this.mobileDevices.modal || this.mobileDevices.busy || this.sessionTransfers.modal || this.sessionTransfers.busy)
            return;
        if (this.view === 'documentation' || this.view === 'session-webhooks' || this.view === 'users' || this.view === 'account' || this.view === 'google-maps')
            return;
        if (this.view === 'queues') {
            if (this.queuesLoading || this.queueMessagesLoading)
                return;
            this.queueRefreshIn -= 1;
            if (this.queueRefreshIn <= 0) {
                void this.loadQueues().catch(() => undefined);
                return;
            }
            const label = this.root.querySelector('[data-refresh-countdown]');
            if (label)
                label.textContent = `${this.queueRefreshIn}s`;
            return;
        }
        if (this.view === 'redis') {
            if (this.redisLoading)
                return;
            this.redisRefreshIn -= 1;
            if (this.redisRefreshIn <= 0) {
                void this.loadRedisKeys().catch(() => undefined);
                return;
            }
            const label = this.root.querySelector('[data-refresh-countdown]');
            if (label)
                label.textContent = `${this.redisRefreshIn}s`;
            return;
        }
        if (this.view === 'voip') {
            if (this.voipLoading)
                return;
            const audioPlaying = Array.from(this.root.querySelectorAll('.voip-audio')).some((player) => !player.paused && !player.ended);
            if (audioPlaying)
                return;
            this.voipRefreshIn -= 1;
            if (this.voipRefreshIn <= 0) {
                void this.loadVoip(true).catch(() => undefined);
            }
            return;
        }
        if (this.selectedPhone || this.loading)
            return;
        this.refreshIn -= 1;
        if (this.refreshIn <= 0) {
            void this.loadSessions().catch(() => undefined);
            return;
        }
        const label = this.root.querySelector('[data-refresh-countdown]');
        if (label)
            label.textContent = `${this.refreshIn}s`;
    }
    async openSession(phone) {
        this.voipBackups?.reset();
        this.mobileCompanions?.reset();
        this.sessionStorage?.reset();
        const session = this.findSession(phone);
        if (!session)
            return;
        this.selectedPhone = phone;
        this.overviewContactCount = undefined;
        this.contactCountRevision = (this.contactCountRevision || 0) + 1;
        this.webhookHistoryRequest = (this.webhookHistoryRequest || 0) + 1;
        this.webhookHistorySnapshots = [];
        this.webhookHistoryError = '';
        this.webhookHistoryLoading = false;
        this.view = 'dashboard';
        this.tab = 'overview';
        this.contacts = emptyContactState();
        this.contactsQuery = '';
        this.contactsVisibleLimit = PAGE_SIZE;
        this.groups = [];
        this.groupsCursor = '0';
        this.groupsHasMore = false;
        this.groupsQuery = '';
        this.sectionError = '';
        this.render();
        if (isLegacySession(session))
            return;
        if (this.identity?.role === 'admin') {
            void this.sessionStorage.load(phone);
            this.sessionStorage.startMetrics(phone);
        }
        void this.loadOverviewContactCount(phone, this.contactCountRevision);
        try {
            const detail = await this.api.session(phone);
            this.replaceSession(phone, {
                ...session,
                ...detail,
                id: session.id || phone,
                phone,
                phone_number_id: detail.phone_number_id || detail.id || phone,
            });
            if (this.selectedPhone === phone && this.view === 'dashboard' && this.tab === 'overview'
                && shouldRenderBackgroundUpdate(!!this.modal || !!this.sessionStorage?.modal || !!this.voipBackups?.open))
                this.render();
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
    }
    async openSessionTab(tab) {
        this.messages?.close();
        this.ownProfile?.reset();
        this.mobileCompanions?.reset();
        this.tab = tab;
        this.sectionError = '';
        this.render();
        if (tab === 'devices' && this.identity?.role === 'admin') {
            const id = this.findSession(this.selectedPhone)?.mobilePrimaryDraftId;
            if (id)
                this.mobileCompanions.open(id);
        }
        if (tab === 'overview' && this.selectedPhone)
            void this.loadOverviewContactCount(this.selectedPhone, ++this.contactCountRevision);
        if (tab === 'profile')
            await this.ownProfile.open(this.selectedPhone);
        if (tab === 'messages')
            await this.messages.open(this.selectedPhone, isSessionStorageFixture(this.findSession(this.selectedPhone)) || !!this.sessionStorage.status?.fixture);
        if (tab === 'contacts' && !this.contacts.items.length)
            await this.loadContacts(true);
        if (tab === 'groups' && !this.groups.length)
            await this.loadGroups(true);
        if (tab === 'webhooks')
            await this.loadWebhookHistory();
    }
    async loadOverviewContactCount(phone, revision) {
        try {
            const page = await this.api.contacts(phone, '0', 1, '');
            if (phone !== this.selectedPhone || revision !== this.contactCountRevision)
                return;
            this.overviewContactCount = page.total_count;
            if (this.view === 'dashboard' && this.tab === 'overview' && !this.modal && !this.sessionStorage?.modal && !this.voipBackups?.open)
                this.render();
        }
        catch {
        }
    }
    async loadWebhookHistory() {
        if (this.identity?.role === 'user')
            return;
        const phone = this.selectedPhone;
        if (!phone)
            return;
        const request = ++this.webhookHistoryRequest;
        this.webhookHistoryLoading = true;
        this.webhookHistoryError = '';
        this.webhookHistorySnapshots = [];
        this.render();
        try {
            const result = await this.api.webhookHistory(phone);
            if (request === this.webhookHistoryRequest && phone === this.selectedPhone)
                this.webhookHistorySnapshots = result.snapshots;
        }
        catch {
            if (request === this.webhookHistoryRequest && phone === this.selectedPhone)
                this.webhookHistoryError = 'Histórico indisponível ou acesso administrativo necessário.';
        }
        finally {
            if (request === this.webhookHistoryRequest && phone === this.selectedPhone) {
                this.webhookHistoryLoading = false;
                if (this.tab === 'webhooks' && !this.modal)
                    this.render();
            }
        }
    }
    async restoreWebhookHistory(data) {
        const phone = this.selectedPhone;
        const ids = data.getAll('webhook_ids').map(String);
        if (!ids.length) {
            this.showToast('Selecione pelo menos um webhook.');
            return;
        }
        if (!window.confirm('Restaurar os webhooks selecionados como desativados? IDs existentes só serão substituídos se você autorizou.'))
            return;
        try {
            await this.api.restoreWebhookHistory(phone, { snapshot_id: data.get('snapshot_id'), webhook_ids: ids, replace_existing: data.has('replace_existing') });
            const detail = await this.api.session(phone);
            if (this.selectedPhone !== phone)
                return;
            this.replaceSession(phone, { ...this.findSession(phone), ...detail, phone });
            this.showToast('Webhooks restaurados como desativados. Revise antes de ativar.', 'success');
            await this.loadWebhookHistory();
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
    }
    async loadContacts(reset) {
        if (!this.selectedPhone || this.loadingSection)
            return;
        if (reset) {
            this.contacts = emptyContactState();
            this.contactsVisibleLimit = PAGE_SIZE;
        }
        this.loadingSection = true;
        this.sectionError = '';
        this.render();
        let contactsToHydrate = [];
        const requestedPhone = this.selectedPhone;
        try {
            const page = await this.api.contacts(this.selectedPhone, reset ? '0' : this.contacts.cursor, PAGE_SIZE, this.contactsQuery);
            const byId = new Map(this.contacts.items.map((contact) => [contact.user_id, contact]));
            page.contacts.forEach((contact) => byId.set(contact.user_id, contact));
            this.contacts = {
                items: [...byId.values()],
                cursor: page.next_cursor,
                hasMore: page.has_more,
                totalCount: page.total_count,
            };
            contactsToHydrate = page.contacts;
        }
        catch (error) {
            this.sectionError = this.messageFor(error);
        }
        finally {
            this.loadingSection = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
        if (contactsToHydrate.length > 0) {
            void this.contactPictures.hydrate(requestedPhone, contactsToHydrate).then(() => {
                if (this.selectedPhone === requestedPhone && this.tab === 'contacts' && shouldRenderBackgroundUpdate(!!this.modal)) {
                    this.render();
                }
            });
        }
    }
    async loadGroups(reset) {
        if (!this.selectedPhone || this.loadingSection)
            return;
        if (reset) {
            this.groups = [];
            this.groupsCursor = '0';
            this.groupsHasMore = false;
        }
        this.loadingSection = true;
        this.sectionError = '';
        this.render();
        try {
            const page = await this.api.groups(this.selectedPhone, reset ? '0' : this.groupsCursor, PAGE_SIZE, this.groupsQuery);
            const byId = new Map(this.groups.map((group) => [group.id || group.jid || '', group]));
            page.groups.forEach((group) => byId.set(group.id || group.jid || '', group));
            this.groups = [...byId.values()];
            this.groupsCursor = `${page.paging?.cursors?.after || '0'}`;
            this.groupsHasMore = page.paging?.has_more === true || this.groupsCursor !== '0';
        }
        catch (error) {
            this.sectionError = this.messageFor(error);
        }
        finally {
            this.loadingSection = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    async createSession(data) {
        const phone = digitsOnly(data.get('phone'));
        if (!phone) {
            this.showToast(t('Informe um telefone válido.'));
            return;
        }
        const pending = {
            phone,
            id: phone,
            label: `${data.get('label') || phone}`,
            status: 'connecting',
            provider: 'zapo',
            connectionType: `${data.get('connectionType') || 'qrcode'}`,
            zapoWebClientProfile: `${data.get('zapoWebClientProfile') || 'default'}`,
            server: 'server_1',
            webhooks: [],
        };
        if (pending.zapoWebClientProfile !== 'default' && pending.connectionType !== 'qrcode') {
            this.showToast(t('WA Pessoal e WA Business exigem conexão por QR Code.'), 'error');
            return;
        }
        this.sessions = [...this.sessions.filter((session) => sessionPhone(session) !== phone), pending];
        this.modal = { type: 'connection', phone };
        this.connectionEvent = undefined;
        this.connectionLoading = true;
        this.watchConnection(phone);
        this.render();
        try {
            const created = await this.api.register(phone, {
                provider: 'zapo',
                label: pending.label,
                connectionType: pending.connectionType,
                zapoWebClientProfile: pending.zapoWebClientProfile,
                autoConnect: true,
            });
            this.replaceSession(phone, { ...pending, ...created, phone });
            await this.loadSessions();
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
        finally {
            this.connectionLoading = false;
            this.render();
        }
    }
    async saveSessionConfig(data) {
        if (!this.selectedPhone)
            return;
        try {
            const updated = await this.api.register(this.selectedPhone, sessionConfigPayload(data, this.identity?.role === 'user'));
            this.replaceSession(this.selectedPhone, { ...this.findSession(this.selectedPhone), ...updated });
            this.showToast(t('Configuração salva.'), 'success');
        }
        catch (error) {
            this.showToast(this.messageFor(error), 'error');
        }
        this.render();
    }
    async saveWebhook(data, index) {
        const session = this.findSession(this.selectedPhone);
        if (!session)
            return;
        const webhooks = [...(session.webhooks || [])];
        const webhook = webhookPayload(data);
        if (index >= 0)
            webhooks[index] = webhook;
        else
            webhooks.push(webhook);
        try {
            const updated = await this.api.saveWebhooks(this.selectedPhone, webhooks);
            this.replaceSession(this.selectedPhone, { ...session, ...updated, webhooks });
            this.modal = undefined;
            this.showToast(t('Webhook salvo.'), 'success');
        }
        catch (error) {
            this.showToast(this.messageFor(error), 'error');
        }
        this.render();
    }
    async deleteWebhook(index) {
        const session = this.findSession(this.selectedPhone);
        if (!session || index < 0)
            return;
        if (!window.confirm(t('Remover este webhook da sessão?')))
            return;
        const webhooks = (session.webhooks || []).filter((_, current) => current !== index);
        try {
            const updated = await this.api.saveWebhooks(this.selectedPhone, webhooks);
            this.replaceSession(this.selectedPhone, { ...session, ...updated, webhooks });
            this.modal = undefined;
            this.showToast(t('Webhook removido.'));
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
        this.render();
    }
    async sendTestMessage(data) {
        const phone = `${data.get('phone') || ''}`;
        if (isSessionStorageFixture(this.findSession(phone)) || (this.sessionStorage?.phone === phone && this.sessionStorage.status?.fixture)) {
            this.showToast('Dados de teste – conexão/envios bloqueados.', 'error');
            return;
        }
        const to = messageRecipient(data.get('to'));
        const body = `${data.get('body') || ''}`.trim();
        try {
            await this.api.sendText(phone, to, body);
            this.modal = undefined;
            this.showToast(t('Mensagem enviada para processamento.'));
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
        this.render();
    }
    async deregister(phone) {
        try {
            await this.api.deregister(phone);
            this.modal = undefined;
            this.selectedPhone = '';
            this.showToast(t('Sessão desconectada. Um novo pareamento será necessário.'));
            await this.loadSessions();
        }
        catch (error) {
            this.showToast(this.messageFor(error));
            this.render();
        }
    }
    async loadQueues() {
        if (this.queuesLoading)
            return;
        this.queuesLoading = true;
        this.queueError = '';
        this.render();
        try {
            this.queues = await this.api.queues();
            this.queueRefreshIn = QUEUE_REFRESH_SECONDS;
            if (this.selectedQueue && !this.queues.some((queue) => queue.name === this.selectedQueue)) {
                this.selectedQueue = '';
                this.queueMessages = [];
            }
        }
        catch (error) {
            this.queueError = this.messageFor(error);
        }
        finally {
            this.queuesLoading = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    currentVoipHistoryQuery(page, overrides = {}) {
        const current = this.voip.history || {};
        return {
            page: Math.max(1, page || Number(current.page || 1)),
            pageSize: Math.max(1, Number(current.pageSize || 20)),
            search: overrides.search ?? `${current.search || ''}`,
            startDate: overrides.startDate ?? `${current.startDate || ''}`,
            endDate: overrides.endDate ?? `${current.endDate || ''}`,
        };
    }
    async loadVoipHistory(page, overrides = {}) {
        if (this.identity?.role === 'user' && this.voip.capabilities?.history !== true)
            return;
        if (this.voipLoading)
            return;
        this.voipLoading = true;
        this.voipError = '';
        this.render();
        try {
            const history = await this.api.voipHistory(this.currentVoipHistoryQuery(page, overrides));
            this.voip = { ...this.voip, history };
            this.cleanScopedHistory();
            this.voipRefreshIn = VOIP_REFRESH_SECONDS;
        }
        catch (error) {
            this.voipError = this.messageFor(error);
        }
        finally {
            this.voipLoading = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    async simulateVoipRoute(direction, payload) {
        try {
            this.voipRouterResult = await this.api.voipConsole(`router/resolve-${direction}`, 'POST', payload);
            const locks = await this.api.voipConsole('router/locks');
            this.voip = { ...this.voip, router: { ...(this.voip.router || {}), locks: locks?.locks || [] } };
            this.render();
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
    }
    async loadVoip(background = false) {
        if (this.voipLoading)
            return;
        this.voipLoading = true;
        this.voipError = '';
        if (!background && shouldRenderBackgroundUpdate(!!this.modal))
            this.render();
        try {
            const historyQuery = this.currentVoipHistoryQuery();
            const preserveHistory = historyQuery.page > 1 || !!historyQuery.search || !!historyQuery.startDate || !!historyQuery.endDate;
            const next = await this.api.voipBootstrap();
            this.voip = next;
            if (this.identity?.role === 'user') {
                next.history = undefined;
                this.cleanScopedHistory();
                if (next.capabilities?.history === true)
                    next.history = await this.api.voipHistory(historyQuery);
                else
                    next.history = undefined;
                this.cleanScopedHistory();
            }
            else if (preserveHistory)
                next.history = await this.api.voipHistory(historyQuery);
            this.voipRefreshIn = VOIP_REFRESH_SECONDS;
        }
        catch (error) {
            this.voipError = this.messageFor(error);
        }
        finally {
            this.voipLoading = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    async inspectQueue(queue, resetLimit = true) {
        if (!queue || this.queueMessagesLoading)
            return;
        if (resetLimit && queue !== this.selectedQueue) {
            this.queueMessageLimit = QUEUE_MESSAGE_PAGE_SIZE;
            this.queueMessageOrder = 'oldest';
        }
        this.selectedQueue = queue;
        this.queueMessagesLoading = true;
        this.queueError = '';
        this.render();
        try {
            this.queueMessages = await this.api.queueMessages(queue, this.queueSession, this.queueMessageLimit);
        }
        catch (error) {
            this.queueError = this.messageFor(error);
            this.queueMessages = [];
        }
        finally {
            this.queueMessagesLoading = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    async purgeQueue(data) {
        const queue = `${data.get('queue') || ''}`;
        if (`${data.get('confirm') || ''}` !== queue) {
            this.showToast(t('Nome da fila não confere.'));
            return;
        }
        const rawCount = `${data.get('count') || '1'}`;
        const count = rawCount === 'all' ? 'all' : Math.min(50, Math.max(1, Number(rawCount) || 1));
        try {
            const result = await this.api.purgeQueue(queue, count);
            this.modal = undefined;
            this.showToast(t('Mensagens removidas: {count}.', {
                count: result.removed === 'all' ? t('Todas as mensagens prontas') : result.removed,
            }));
            await this.loadQueues();
            if (this.selectedQueue === queue)
                await this.inspectQueue(queue);
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
        this.render();
    }
    async loadRedisKeys() {
        if (this.redisLoading)
            return;
        this.redisLoading = true;
        this.redisError = '';
        this.render();
        try {
            const search = this.redisQuery || this.redisSession;
            if (search) {
                this.redisKeys = await this.api.redisKeys(search);
            }
            else {
                const prefixes = ['', ...this.redisExpandedPrefixes];
                const entries = await Promise.all(prefixes.map(async (prefix) => [prefix, await this.api.redisTree(prefix)]));
                const loadedPrefixes = new Set(Object.keys(this.redisTree));
                entries.forEach(([prefix, nodes]) => {
                    this.redisTree[prefix] = mergeRedisTreeLevel(this.redisTree[prefix] || [], nodes, loadedPrefixes);
                });
                this.redisKeys = [];
            }
            this.redisRefreshIn = QUEUE_REFRESH_SECONDS;
            if (search && this.selectedRedisKey && !this.redisKeys.includes(this.selectedRedisKey.key)) {
                this.selectedRedisKey = undefined;
            }
        }
        catch (error) {
            this.redisError = this.messageFor(error);
        }
        finally {
            this.redisLoading = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    async toggleRedisNode(prefix) {
        if (!prefix)
            return;
        if (this.redisQuery.trim() || this.redisSession) {
            if (this.redisSearchCollapsedPrefixes.has(prefix))
                this.redisSearchCollapsedPrefixes.delete(prefix);
            else
                this.redisSearchCollapsedPrefixes.add(prefix);
            this.render();
            return;
        }
        if (this.redisExpandedPrefixes.has(prefix)) {
            for (const expanded of this.redisExpandedPrefixes) {
                if (expanded === prefix || expanded.startsWith(prefix)) {
                    this.redisExpandedPrefixes.delete(expanded);
                }
            }
            this.render();
            return;
        }
        this.redisExpandedPrefixes.add(prefix);
        if (this.redisTree[prefix]) {
            this.render();
            return;
        }
        this.redisLoading = true;
        this.redisError = '';
        this.render();
        try {
            this.redisTree[prefix] = await this.api.redisTree(prefix);
        }
        catch (error) {
            this.redisExpandedPrefixes.delete(prefix);
            this.redisError = this.messageFor(error);
        }
        finally {
            this.redisLoading = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    async loadRedisKey(key) {
        if (!key || this.redisLoading)
            return;
        this.redisLoading = true;
        this.redisError = '';
        this.render();
        try {
            this.selectedRedisKey = await this.api.redisKey(key);
        }
        catch (error) {
            this.redisError = this.messageFor(error);
        }
        finally {
            this.redisLoading = false;
            if (shouldRenderBackgroundUpdate(!!this.modal))
                this.render();
        }
    }
    async saveRedisKey(data) {
        const key = `${data.get('key') || ''}`.trim();
        if (`${data.get('confirm') || ''}` !== key) {
            this.showToast(t('Nome da chave não confere.'));
            return;
        }
        const raw = `${data.get('value') || ''}`;
        let value = raw;
        try {
            value = JSON.parse(raw);
        }
        catch { }
        try {
            await this.api.saveRedisKey(key, `${data.get('type') || 'string'}`, value, Number(data.get('ttlSeconds') ?? -1));
            this.modal = undefined;
            this.showToast(t('Chave salva.'), 'success');
            await this.loadRedisKeys();
            await this.loadRedisKey(key);
        }
        catch (error) {
            this.showToast(this.messageFor(error), 'error');
        }
    }
    async deleteRedisKey(data) {
        const key = `${data.get('key') || ''}`;
        if (`${data.get('confirm') || ''}` !== key) {
            this.showToast(t('Nome da chave não confere.'));
            return;
        }
        try {
            await this.api.deleteRedisKey(key);
            this.modal = undefined;
            this.selectedRedisKey = undefined;
            this.showToast(t('Chave excluída.'));
            await this.loadRedisKeys();
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
    }
    async deleteRedisPrefix(data) {
        const prefix = `${data.get('prefix') || ''}`;
        if (`${data.get('confirm') || ''}` !== prefix) {
            this.showToast(t('Prefixo Redis não confere.'));
            return;
        }
        try {
            const result = await this.api.deleteRedisPrefix(prefix);
            this.modal = undefined;
            if (this.selectedRedisKey?.key.startsWith(prefix))
                this.selectedRedisKey = undefined;
            for (const expanded of this.redisExpandedPrefixes) {
                if (expanded === prefix || expanded.startsWith(prefix)) {
                    this.redisExpandedPrefixes.delete(expanded);
                }
            }
            Object.keys(this.redisTree).forEach((loadedPrefix) => {
                if (loadedPrefix === prefix || loadedPrefix.startsWith(prefix)) {
                    delete this.redisTree[loadedPrefix];
                }
            });
            const parentPrefix = redisParentPrefix(prefix);
            this.redisTree[parentPrefix] = (this.redisTree[parentPrefix] || []).filter((node) => node.path !== prefix);
            this.redisKeys = this.redisKeys.filter((key) => !key.startsWith(prefix));
            this.showToast(t('Subitens excluídos: {count}.', { count: result.removed }));
            this.render();
        }
        catch (error) {
            this.showToast(this.messageFor(error));
            this.render();
        }
    }
    async runRedisQuery(data) {
        try {
            this.redisQueryResult = await this.api.redisQuery(`${data.get('command') || ''}`, [`${data.get('argument') || ''}`]);
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
        this.render();
    }
    async openConnection(phone) {
        const session = this.findSession(phone);
        if (!session)
            return;
        if (session.mobilePrimaryDraftId) {
            if (this.identity?.role !== 'admin') {
                this.showToast('Solicite ao administrador a conexão do dispositivo principal.');
                return;
            }
            await this.mobileDevices.load(true);
            if (!this.mobileDevices.devices.some(device => device.id === session.mobilePrimaryDraftId)) {
                this.showToast('Cadastro do dispositivo indisponível. Atualize a lista.');
                return;
            }
            this.mobileDevices.action('mobile-details', session.mobilePrimaryDraftId);
            return;
        }
        this.modal = { type: 'connection', phone };
        this.connectionEvent = undefined;
        this.connectionLoading = true;
        this.watchConnection(phone);
        this.render();
        try {
            if (session.status === 'disconnected') {
                await this.api.register(phone);
                return;
            }
            const latest = await this.api.session(phone);
            this.replaceSession(phone, { ...session, ...latest, phone });
            if (['offline', 'disconnected'].includes(`${latest.status || ''}`.toLowerCase())) {
                await this.api.register(phone);
            }
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
        finally {
            this.connectionLoading = false;
            this.render();
        }
    }
    async requestConnection(phone) {
        if (this.findSession(phone)?.mobilePrimaryDraftId) {
            await this.openConnection(phone);
            return;
        }
        this.connectionLoading = true;
        this.connectionEvent = undefined;
        this.watchConnection(phone);
        this.render();
        try {
            await this.api.register(phone);
        }
        catch (error) {
            this.showToast(this.messageFor(error));
        }
        finally {
            this.connectionLoading = false;
            this.render();
        }
    }
    watchConnection(phone) {
        this.socket.subscribe(phone, (event) => {
            this.connectionEvent = event;
            if (event.type === 'status' && /connected|online session/i.test(`${event.content || ''}`)) {
                const current = this.findSession(phone);
                if (current)
                    this.replaceSession(phone, { ...current, status: 'online' });
            }
            this.render();
        });
    }
    closeModal() {
        if (this.modal?.type === 'connection')
            this.socket.clear();
        this.modal = undefined;
        this.connectionEvent = undefined;
        this.connectionLoading = false;
        this.render();
    }
    async loadSessionDestinations() {
        try {
            this.sessionDestinations = (await this.api.sessionDestinations()).destinations;
            this.sessionDestinationError = '';
        }
        catch (error) {
            this.sessionDestinations = [];
            this.sessionDestinationError = this.messageFor(error);
        }
        this.render();
    }
    render() {
        if (!this.api.getToken() || this.tab !== 'messages' || this.view !== 'dashboard' || !this.selectedPhone)
            this.messages?.close();
        else if (this.messages?.prepareRender?.(() => this.render()) === false)
            return;
        if (!this.api.getToken() || this.tab !== 'profile' || this.view !== 'dashboard')
            this.ownProfile?.reset();
        if (this.view !== 'dashboard' || this.tab !== 'devices' || !this.selectedPhone || !this.api.getToken())
            this.mobileCompanions?.reset();
        if (!this.api.getToken()) {
            this.root.innerHTML = renderLogin(escapeHtml(this.loginError));
            return;
        }
        if (this.identity?.role !== 'admin' && ['users', 'google-maps', 'resources'].includes(this.view))
            this.view = 'dashboard';
        if (this.view !== 'resources')
            this.resources?.reset();
        if (this.identity?.role === 'user' && ['queues', 'redis', 'session-webhooks'].includes(this.view))
            this.view = 'dashboard';
        const selected = this.findSession(this.selectedPhone);
        const content = this.view === 'google-maps' ? renderSettings('google-maps', renderGoogleMapsSettings())
            : this.view === 'resources' ? renderResourcesPage(this.resources.html())
                : this.view === 'users' ? renderSettings('users', this.manager.renderPage(true))
                    : this.view === 'account'
                        ? this.manager.renderPage(this.identity?.role === 'admin')
                        : this.view === 'session-webhooks'
                            ? renderSessionWebhooks(this.sessionDestinations, this.sessions, this.editingSessionDestination, this.sessionDestinationError, this.selectedPhone)
                            : this.view === 'documentation'
                                ? renderDocumentationPage()
                                : this.view === 'voip'
                                    ? this.identity?.role === 'user' ? renderScopedVoip(this.voip, this.voipLoading, this.voipError, this.voipRecordingUrls, this.sessions.map(sessionPhone)) : renderVoipPage(this.voip, this.voipLoading, this.voipError, {
                                        tab: this.voipTab,
                                        query: this.voipQueries[this.voipTab] || '',
                                        showOfflineAutomaticExtensions: this.showOfflineAutomaticExtensions,
                                        recordingUrls: this.voipRecordingUrls,
                                        transferAudioUrls: this.voipTransferAudioUrls,
                                        routerResult: this.voipRouterResult,
                                    })
                                    : this.view === 'redis'
                                        ? renderRedisPage({
                                            keys: this.redisKeys,
                                            tree: this.redisTree,
                                            expandedPrefixes: [...this.redisExpandedPrefixes],
                                            searchCollapsedPrefixes: [...this.redisSearchCollapsedPrefixes],
                                            sessions: this.sessions,
                                            sessionFilter: this.redisSession,
                                            query: this.redisQuery,
                                            selected: this.selectedRedisKey,
                                            queryResult: this.redisQueryResult,
                                            loading: this.redisLoading,
                                            refreshIn: this.redisRefreshIn,
                                            error: this.redisError,
                                        })
                                        : this.view === 'queues'
                                            ? renderQueuesPage({
                                                queues: this.queues,
                                                sessions: this.sessions,
                                                sessionPhoneFilter: this.queueSession,
                                                query: this.queueQuery,
                                                loading: this.queuesLoading,
                                                refreshIn: this.queueRefreshIn,
                                                visibleLimit: this.queueVisibleLimit,
                                                selectedQueue: this.selectedQueue,
                                                messages: this.queueMessages,
                                                messagesLoading: this.queueMessagesLoading,
                                                messageLimit: this.queueMessageLimit,
                                                messageOrder: this.queueMessageOrder,
                                                metricFilter: this.queueMetricFilter,
                                                error: this.queueError,
                                            })
                                            : selected
                                                ? renderSessionPage({
                                                    canManageUsers: this.identity?.role === 'admin',
                                                    restricted: this.identity?.role === 'user',
                                                    webhookHistoryHtml: this.identity?.role === 'user' ? '' : renderWebhookHistory(this.webhookHistorySnapshots, this.webhookHistoryLoading, this.webhookHistoryError),
                                                    companionsHtml: this.tab === 'devices' ? this.mobileCompanions.html(selected, this.identity?.role !== 'admin') : '',
                                                    profileHtml: this.tab === 'profile' ? this.ownProfile.html(this.selectedPhone, this.identity?.role === 'admin') : '',
                                                    messagesHtml: this.tab === 'messages' ? this.messages.html() : '',
                                                    storageHtml: this.identity?.role === 'admin' ? this.sessionStorage.html(this.selectedPhone) : '',
                                                    storageFixture: !!this.sessionStorage?.status?.fixture,
                                                    storageBackend: this.sessionStorage?.phone === this.selectedPhone ? this.sessionStorage.status?.backend : undefined,
                                                    session: selected,
                                                    tab: this.tab,
                                                    contacts: filterContacts(this.contacts.items, this.contactsQuery).slice(0, this.contactsVisibleLimit),
                                                    contactsHasMore: this.contacts.hasMore || filterContacts(this.contacts.items, this.contactsQuery).length > this.contactsVisibleLimit,
                                                    contactCount: this.overviewContactCount,
                                                    contactsQuery: this.contactsQuery,
                                                    groups: filterGroups(this.groups, this.groupsQuery),
                                                    groupsHasMore: this.groupsHasMore,
                                                    groupsQuery: this.groupsQuery,
                                                    loadingSection: this.loadingSection,
                                                    sectionError: this.sectionError,
                                                })
                                                : renderDashboard({
                                                    canManageResources: this.identity?.role === 'admin',
                                                    mobileButton: this.identity?.role === 'admin' ? this.mobileDevices.renderButton() : '',
                                                    mobileGrid: this.identity?.role === 'admin' ? this.mobileDevices.renderGrid(this.sessions) : '',
                                                    backupPanel: this.identity?.role === 'admin' ? this.sessionTransfers.html() : '',
                                                    mobileSessionPhones: this.identity?.role === 'admin' ? this.mobileDevices.listedSessionPhones(this.sessions) : [],
                                                    canCreate: this.identity?.role !== 'user',
                                                    sessions: this.sessions,
                                                    query: this.query,
                                                    status: this.statusFilter,
                                                    loading: this.loading,
                                                    refreshIn: this.refreshIn,
                                                    visibleLimit: this.sessionVisibleLimit,
                                                });
        this.root.innerHTML =
            renderLayout({
                identity: this.identity,
                canManageAccount: !this.api.getToken().startsWith('mgr_key_'),
                content,
                collapsed: this.collapsed,
                mobileOpen: this.mobileOpen,
                versionStatus: this.versionStatus,
                activeView: this.view,
            }) +
                this.renderModal() +
                (this.manager?.renderConfirmation() || '') +
                this.mobileDevices.renderDialog() +
                this.sessionTransfers.dialog() +
                this.sessionStorage.dialog() +
                (this.voipBackups?.dialog() || '') +
                (this.resources?.dialog() || '') +
                this.renderToastHtml();
        if (this.identity?.role === 'admin' && this.view === 'dashboard' && this.tab === 'profile')
            this.ownProfile?.mountMap();
        if (this.view === 'dashboard' && this.tab === 'messages')
            this.messages?.mount();
        if (this.modal?.type === 'voip-resource' && this.modal.resource === 'companies') {
            const form = this.root.querySelector('form[data-form="voip-resource-fields"]');
            if (form)
                for (const purpose of ['Transcription', 'Summary']) {
                    void loadAiModels(form, purpose, path => this.api.voipConsole(path));
                }
        }
    }
    canAccessScopedRecording(id) {
        return this.voip?.capabilities?.recordings === true && !!scopedRecording(this.voip, this.sessions.map(sessionPhone), id);
    }
    cleanScopedHistory() {
        if (this.identity?.role !== 'user')
            return;
        if (this.voip.history)
            this.voip.history.items = scopedHistoryItems(this.voip, this.sessions.map(sessionPhone));
        for (const [id, url] of Object.entries(this.voipRecordingUrls)) {
            if (!this.canAccessScopedRecording(id)) {
                URL.revokeObjectURL(url);
                delete this.voipRecordingUrls[id];
            }
        }
    }
    canEditScopedSipMode(extensionId) {
        return this.voip.capabilities?.extensionSipMode === true
            && this.modal?.type === 'voip-credentials'
            && this.modal.value.extensionId === extensionId
            && scopedExtensions(this.voip).some(extension => extension.id === extensionId);
    }
    renderModal() {
        if (!this.modal)
            return '';
        if (this.modal.type === 'contact-name')
            return renderContactEditor(this.modal.contact);
        if (this.modal.type === 'new-session')
            return renderNewSessionModal();
        if (this.modal.type === 'queue-purge')
            return renderQueuePurgeModal(this.modal.queue);
        if (this.modal.type === 'redis-editor')
            return renderRedisEditorModal(this.selectedRedisKey);
        if (this.modal.type === 'redis-delete')
            return renderRedisDeleteModal(this.modal.key);
        if (this.modal.type === 'redis-delete-prefix')
            return renderRedisDeleteModal(this.modal.prefix, true);
        if (this.modal.type === 'voip-webhook-diagnostics')
            return renderWebhookDiagnostics(this.modal);
        if (this.modal.type === 'voip-resource')
            return renderVoipResourceModal(this.voip, this.modal.resource, this.modal.id, this.modal.isNew === true);
        if (this.modal.type === 'voip-recording-settings')
            return renderVoipRecordingSettingsModal(this.voip);
        if (this.modal.type === 'voip-credentials')
            return renderVoipCredentialsModal(this.modal.value, this.identity?.role === 'user', this.canEditScopedSipMode(`${this.modal.value.extensionId || ''}`));
        const session = this.findSession(this.modal.phone);
        if (!session)
            return '';
        if (this.modal.type === 'connection') {
            return renderConnectionModal(session, this.connectionEvent, this.connectionLoading);
        }
        if (this.modal.type === 'message')
            return renderMessageModal(session, this.modal.recipient);
        if (this.modal.type === 'deregister')
            return renderConfirmDeregisterModal(session);
        const webhooks = session.webhooks || [];
        const webhook = this.modal.index >= 0
            ? webhooks[this.modal.index] || { id: 'default' }
            : { id: webhooks.length ? `webhook-${webhooks.length + 1}` : 'default', enabled: true };
        return renderWebhookModal(webhook, this.modal.index);
    }
    findSession(phone) {
        return this.sessions.find((session) => sessionPhone(session) === phone);
    }
    replaceSession(phone, session) {
        const index = this.sessions.findIndex((item) => sessionPhone(item) === phone);
        if (index < 0)
            this.sessions.push(session);
        else
            this.sessions[index] = session;
    }
    beginSubmitFeedback(form) {
        const button = form.querySelector('button[type="submit"]');
        if (!button)
            return () => undefined;
        const originalHtml = button.innerHTML;
        const wasDisabled = button.disabled;
        button.disabled = true;
        button.classList.add('btn--loading');
        button.setAttribute('aria-busy', 'true');
        button.innerHTML = `${icon('refresh')}${t('Salvando…')}`;
        return () => {
            if (!button.isConnected)
                return;
            button.disabled = wasDisabled;
            button.classList.remove('btn--loading');
            button.removeAttribute('aria-busy');
            button.innerHTML = originalHtml;
        };
    }
    renderToastHtml() {
        if (!this.toast)
            return '';
        const role = this.toast.tone === 'error' ? 'alert' : 'status';
        const symbol = this.toast.tone === 'success' ? icon('check') : this.toast.tone === 'error' ? icon('warning') : icon('info');
        return `<div class="toast toast--${this.toast.tone}" data-toast role="${role}" aria-live="polite">${symbol}<span>${escapeHtml(this.toast.message)}</span></div>`;
    }
    renderToast() {
        this.root.querySelector('[data-toast]')?.remove();
        const html = this.renderToastHtml();
        if (html)
            this.root.insertAdjacentHTML('beforeend', html);
    }
    showToast(message, tone = 'info') {
        const toast = { message, tone };
        this.toast = toast;
        this.renderToast();
        window.setTimeout(() => {
            if (this.toast === toast) {
                this.toast = undefined;
                this.root.querySelector('[data-toast]')?.remove();
            }
        }, 4000);
    }
    renderAndRestoreFilter(filter) {
        this.render();
        const input = this.root.querySelector(`[data-filter="${filter}"]`);
        input?.focus();
        input?.setSelectionRange(input.value.length, input.value.length);
    }
    toggleTooltip(button) {
        const wasOpen = button.classList.contains('info-tooltip--open');
        this.root.querySelectorAll('.info-tooltip--open').forEach((item) => {
            item.classList.remove('info-tooltip--open');
            item.setAttribute('aria-expanded', 'false');
        });
        if (!wasOpen) {
            button.classList.add('info-tooltip--open');
            button.setAttribute('aria-expanded', 'true');
        }
    }
    toggleSecret(button) {
        const input = button.closest('.secret-field')?.querySelector('input');
        if (!input)
            return;
        const visible = input.type === 'password';
        input.type = visible ? 'text' : 'password';
        button.setAttribute('aria-pressed', `${visible}`);
        button.setAttribute('aria-label', t(visible ? 'Ocultar {label}' : 'Exibir {label}', { label: input.name }));
    }
    async copySecret(button) {
        const input = button.closest('.secret-field')?.querySelector('input');
        if (!input)
            return;
        await this.copyText(input.value);
        this.showToast(t('Valor copiado.'));
    }
    async copyValue(button) {
        const value = button.dataset.value || '';
        if (!value)
            return;
        await this.copyText(value);
        this.showToast(t('{label} copiado.', { label: button.dataset.copyLabel || t('Valor') }));
    }
    async copyText(value) {
        try {
            if (!navigator.clipboard)
                throw new Error('clipboard_unavailable');
            await navigator.clipboard.writeText(value);
        }
        catch {
            const input = document.createElement('textarea');
            input.value = value;
            input.setAttribute('readonly', '');
            input.style.position = 'fixed';
            input.style.opacity = '0';
            document.body.append(input);
            input.select();
            document.execCommand('copy');
            input.remove();
        }
    }
    startRefreshTimer() {
        if (this.refreshTimer)
            return;
        this.refreshTimer = window.setInterval(() => this.tickRefresh(), 1000);
    }
    startVersionTimer() {
        if (this.identity?.role === 'user')
            return;
        void this.loadVersionStatus();
        if (this.versionTimer)
            return;
        this.versionTimer = window.setInterval(() => {
            void this.loadVersionStatus();
        }, VERSION_REFRESH_MS);
    }
    async loadVersionStatus() {
        if (!this.api.getToken())
            return;
        try {
            this.versionStatus = await this.api.versionStatus();
        }
        catch {
            this.versionStatus = {
                ...this.versionStatus,
                status: 'unknown',
                update_available: false,
            };
        }
        if (shouldRenderBackgroundUpdate(!!this.modal || !!this.sessionStorage?.modal || !!this.voipBackups?.open))
            this.render();
    }
    messageFor(error) {
        if (error instanceof ApiError) {
            if (error.code === 'invalid_openrouter_model' || error.message === 'invalid_openrouter_model') {
                return t('Selecione um modelo OpenRouter compatível com transcrição ou resumo. A configuração anterior foi preservada.');
            }
            if (error.code === 'ai_model_catalog_unavailable' || error.message === 'ai_model_catalog_unavailable') {
                return t('O catálogo OpenRouter está indisponível. Tente atualizar os modelos; a configuração anterior foi preservada.');
            }
            if (error.code === 'ai_configuration_changed' || error.message === 'ai_configuration_changed') {
                return t('A configuração de IA foi alterada por outra operação. Reabra a empresa antes de salvar novamente.');
            }
            if (error.code === 'contact_directory_requires_zapo_provider' || error.message === 'contact_directory_requires_zapo_provider') {
                return t('O diretório de contatos está disponível apenas para sessões Zapo.');
            }
            return error.message;
        }
        return error instanceof Error ? error.message : t('Ocorreu um erro inesperado.');
    }
    applySavedTheme() {
        const saved = localStorage.getItem(THEME_KEY);
        const theme = saved || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        document.documentElement.dataset.theme = theme;
    }
    toggleTheme() {
        const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        localStorage.setItem(THEME_KEY, next);
    }
    toggleLanguage() {
        const locale = getLocale() === 'pt-BR' ? 'en' : 'pt-BR';
        setLocale(locale);
        localStorage.setItem(LOCALE_KEY, locale);
        document.documentElement.lang = locale;
        this.render();
    }
}
import { voipWebhookPayload, syncVoipWebhookFields } from './domain/voip_webhook.js?v=4.0.52-975f2991';
import { voipGroupPermissionsPayload } from './domain/voip_group_permissions.js?v=4.0.52-975f2991';
