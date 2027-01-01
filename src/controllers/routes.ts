import { Router } from '@dcl/http-server'
import { bearerTokenMiddleware } from '@dcl/http-commons'
import {
  rejectIfSigner,
  requireSigner,
  wellKnownComponents as authVerificationMiddleware
} from '@dcl/crypto-middleware'
import { CANONICAL_METADATA_KEYS } from '../logic/utils'
import { GlobalContext } from '../types'
import { errorHandler } from './handlers/error-handler'
import { rejectExplorerHandshakeIntent } from './reject-handshake-intent'
import { pingHandler } from './handlers/ping-handler'
import { statusHandler } from './handlers/status-handler'
import { commsSceneHandler } from './handlers/comms-scene-handler'
import { muteHandler } from './handlers/mute-handler'
import { addSceneAdminHandler, removeSceneAdminHandler, listSceneAdminsHandler } from './handlers/scene-admin-handlers'
import {
  addSceneBanHandler,
  removeSceneBanHandler,
  listSceneBansHandler,
  listSceneBansAddressesHandler
} from './handlers/scene-ban-handlers'
import { addSceneStreamAccessHandler, listSceneStreamAccessHandler } from './handlers/scene-stream-access-handlers'
import { getPrivateMessagesTokenHandler } from './handlers/private-messages/get-token-handler'
import { removeSceneStreamAccessHandler } from './handlers/scene-stream-access-handlers/remove-scene-stream-access-handler'
import { resetSceneStreamAccessHandler } from './handlers/scene-stream-access-handlers/reset-scene-stream-access-handler'
import { livekitWebhookHandler } from './handlers/livekit-webhook-handler'
import { patchUserPrivateMessagesPrivacyHandler } from './handlers/private-messages/patch-user-metadata-handler'
import {
  getVoiceChatStatusHandler,
  createPrivateVoiceChatCredentialsHandler,
  checkUserCommunityStatusHandler
} from './handlers/voice-chat'
import { deletePrivateVoiceChatHandler } from './handlers/voice-chat/delete-private-voice-chat.handler'
import {
  communityVoiceChatHandler,
  getCommunityVoiceChatStatusHandler,
  getBulkCommunityVoiceChatStatusHandler,
  requestToSpeakHandler,
  rejectSpeakRequestHandler,
  promoteSpeakerHandler,
  demoteSpeakerHandler,
  kickPlayerHandler,
  muteSpeakerHandler,
  endCommunityVoiceChatHandler
} from './handlers/community-voice-chat'
import { getAllActiveCommunityVoiceChatsHandler } from './handlers/get-all-active-community-voice-chats-handler'
import { commsServerSceneHandler } from './handlers/comms-server-scene-handler'
import { worldBanCheckHandler } from './handlers/world-ban-check-handler'
import { getSceneParticipantsHandler } from './handlers/scene-participants-handler'
import {
  streamerTokenHandler,
  watcherTokenHandler,
  generateStreamLinkHandler,
  presentationBotTokenHandler,
  getPresentersHandler,
  promotePresenterHandler,
  demotePresenterHandler
} from './handlers/cast'
import { getStreamInfoHandler } from './handlers/cast/get-stream-info-handler'
import { AddSceneBanRequestSchema } from './handlers/scene-ban-handlers/schemas'
import { AddSceneAdminRequestSchema, RemoveSceneAdminRequestSchema } from './handlers/scene-admin-handlers/schemas'
import { PrivateVoiceChatRequestSchema } from './handlers/voice-chat/schemas'
import {
  CommunityVoiceChatRequestSchema,
  BulkCommunityVoiceChatStatusRequestSchema,
  MuteSpeakerRequestSchema
} from './handlers/community-voice-chat/schemas'
import {
  StreamerTokenRequestSchema,
  WatcherTokenRequestSchema,
  PresentationBotTokenRequestSchema
} from './handlers/cast/schemas'
import {
  banPlayerHandler,
  liftBanHandler,
  banStatusHandler,
  platformBanCheckHandler,
  recordConnectionHandler,
  warnPlayerHandler,
  getWarningsHandler,
  listBansHandler
} from './handlers/user-moderation'
import { BanPlayerSchema, RecordConnectionSchema, WarnPlayerSchema } from './handlers/user-moderation/schemas'

// We return the entire router because it will be easier to test than a whole server
export async function setupRouter({ components }: GlobalContext): Promise<Router<GlobalContext>> {
  const { config, schemaValidator, moderator } = components

  const socialServiceInteractionsToken = await config.requireString('COMMS_GATEKEEPER_AUTH_TOKEN')
  const tokenAuthMiddleware = bearerTokenMiddleware(socialServiceInteractionsToken)

  const router = new Router<GlobalContext>()
  router.use(errorHandler)

  const auth = authVerificationMiddleware({
    fetcher: components.fetch,
    optional: false,
    metadataValidator: requireSigner('decentraland-kernel-scene'),
    canonicalMetadataKeys: CANONICAL_METADATA_KEYS
  })

  // Auth middleware that accepts both scene requests and authoritative server requests
  const authSceneOrServer = authVerificationMiddleware({
    fetcher: components.fetch,
    optional: false,
    metadataValidator: requireSigner('decentraland-kernel-scene', 'dcl:authoritative-server'),
    canonicalMetadataKeys: CANONICAL_METADATA_KEYS
  })

  const authExplorer = authVerificationMiddleware({
    fetcher: components.fetch,
    optional: false,
    metadataValidator: requireSigner('dcl:explorer'),
    canonicalMetadataKeys: CANONICAL_METADATA_KEYS
  })

  // Deliberately strict, with no canonicalMetadataKeys: the cast web app signs these and its
  // metadata is all-lowercase, so the pre-6.0.0 and current payloads are byte-identical and it
  // needs no legacy fallback. Explorer clients do not request watcher tokens.
  //
  // Watcher (stream viewer) tokens: require a verified wallet (optional: false rejects
  // unidentified requests at the middleware) so scene bans can be enforced against the viewer.
  // Viewers are end users, not scenes, so a kernel-scene-signed request is rejected.
  const authWatcher = authVerificationMiddleware({
    fetcher: components.fetch,
    optional: false,
    metadataValidator: rejectIfSigner('decentraland-kernel-scene')
  })

  router.get('/ping', pingHandler)
  router.get('/status', statusHandler)

  router.post('/get-scene-adapter', commsSceneHandler)
  router.post('/get-server-scene-adapter', commsServerSceneHandler)

  // Scene participants endpoint (public, for places integration)
  router.get('/scene-participants', getSceneParticipantsHandler)

  router.post('/mute', muteHandler)

  // Scene admin routes
  router.get('/scene-admin', authSceneOrServer, listSceneAdminsHandler)
  router.post(
    '/scene-admin',
    auth,
    schemaValidator.withSchemaValidatorMiddleware(AddSceneAdminRequestSchema),
    addSceneAdminHandler
  )
  router.delete(
    '/scene-admin',
    auth,
    schemaValidator.withSchemaValidatorMiddleware(RemoveSceneAdminRequestSchema),
    removeSceneAdminHandler
  )

  // Scene ban routes
  router.get('/scene-bans', auth, listSceneBansHandler)
  router.get('/scene-bans/addresses', auth, listSceneBansAddressesHandler)

  // World ban check endpoint (service-to-service, used by worlds-content-server)
  router.get(
    '/worlds/:worldName/parcels/:baseParcel/users/:address/ban-status',
    tokenAuthMiddleware,
    worldBanCheckHandler
  )
  router.post(
    '/scene-bans',
    auth,
    schemaValidator.withSchemaValidatorMiddleware(AddSceneBanRequestSchema),
    addSceneBanHandler
  )
  router.delete('/scene-bans', auth, removeSceneBanHandler)

  // Scene stream access routes
  router.get('/scene-stream-access', auth, listSceneStreamAccessHandler)
  router.post('/scene-stream-access', auth, addSceneStreamAccessHandler)
  router.delete('/scene-stream-access', auth, removeSceneStreamAccessHandler)
  router.put('/scene-stream-access', auth, resetSceneStreamAccessHandler)

  // Livekit webhook routes
  router.post('/livekit-webhook', livekitWebhookHandler)

  // Private messages routes
  router.get('/private-messages/token', authExplorer, rejectExplorerHandshakeIntent(), getPrivateMessagesTokenHandler)
  router.patch('/users/:address/private-messages-privacy', tokenAuthMiddleware, patchUserPrivateMessagesPrivacyHandler)

  // Private voice chat routes
  router.get('/users/:address/voice-chat-status', tokenAuthMiddleware, getVoiceChatStatusHandler)
  router.post(
    '/private-voice-chat',
    tokenAuthMiddleware,
    schemaValidator.withSchemaValidatorMiddleware(PrivateVoiceChatRequestSchema),
    createPrivateVoiceChatCredentialsHandler
  )
  router.delete('/private-voice-chat/:id', tokenAuthMiddleware, deletePrivateVoiceChatHandler)

  // Community voice chat routes
  router.get('/users/:userAddress/community-voice-chat-status', tokenAuthMiddleware, checkUserCommunityStatusHandler)
  router.post(
    '/community-voice-chat',
    tokenAuthMiddleware,
    schemaValidator.withSchemaValidatorMiddleware(CommunityVoiceChatRequestSchema),
    communityVoiceChatHandler
  )
  router.get('/community-voice-chat/:communityId/status', tokenAuthMiddleware, getCommunityVoiceChatStatusHandler)
  router.post(
    '/community-voice-chat/status',
    tokenAuthMiddleware,
    schemaValidator.withSchemaValidatorMiddleware(BulkCommunityVoiceChatStatusRequestSchema),
    getBulkCommunityVoiceChatStatusHandler
  )
  router.get('/community-voice-chat/active', tokenAuthMiddleware, getAllActiveCommunityVoiceChatsHandler)
  router.post(
    '/community-voice-chat/:communityId/users/:userAddress/speak-request',
    tokenAuthMiddleware,
    requestToSpeakHandler
  )
  router.delete(
    '/community-voice-chat/:communityId/users/:userAddress/speak-request',
    tokenAuthMiddleware,
    rejectSpeakRequestHandler
  )
  router.post(
    '/community-voice-chat/:communityId/users/:userAddress/speaker',
    tokenAuthMiddleware,
    promoteSpeakerHandler
  )
  router.delete(
    '/community-voice-chat/:communityId/users/:userAddress/speaker',
    tokenAuthMiddleware,
    demoteSpeakerHandler
  )
  router.delete('/community-voice-chat/:communityId/users/:userAddress', tokenAuthMiddleware, kickPlayerHandler)
  router.patch(
    '/community-voice-chat/:communityId/users/:userAddress/mute',
    tokenAuthMiddleware,
    schemaValidator.withSchemaValidatorMiddleware(MuteSpeakerRequestSchema),
    muteSpeakerHandler
  )
  router.delete('/community-voice-chat/:communityId', tokenAuthMiddleware, endCommunityVoiceChatHandler)

  // Cast 2.0 endpoints
  router.post(
    '/cast/streamer-token',
    schemaValidator.withSchemaValidatorMiddleware(StreamerTokenRequestSchema),
    streamerTokenHandler
  )
  router.post(
    '/cast/watcher-token',
    authWatcher,
    rejectExplorerHandshakeIntent(),
    schemaValidator.withSchemaValidatorMiddleware(WatcherTokenRequestSchema),
    watcherTokenHandler
  )
  router.get('/cast/generate-stream-link', auth, generateStreamLinkHandler)
  router.get('/cast/stream-info/:streamingKey', getStreamInfoHandler)

  // User moderation routes. Also deliberately strict: these are called by dapps and internal
  // tooling with empty metadata, which is casing-invariant, so legacy acceptance would widen the
  // fallback for no benefit.
  const signedFetch = authVerificationMiddleware({
    fetcher: components.fetch,
    optional: true,
    metadataValidator: rejectIfSigner('decentraland-kernel-scene')
  })

  const moderatorWrite = moderator.moderatorAuthMiddleware({ moderatorRequired: true })
  const moderatorRead = moderator.moderatorAuthMiddleware({ moderatorRequired: false })

  router.post(
    '/users/:address/bans',
    signedFetch,
    rejectExplorerHandshakeIntent(),
    moderatorWrite,
    schemaValidator.withSchemaValidatorMiddleware(BanPlayerSchema),
    banPlayerHandler
  )
  router.delete('/users/:address/bans', signedFetch, rejectExplorerHandshakeIntent(), moderatorWrite, liftBanHandler)
  router.get('/users/:address/bans', banStatusHandler)
  // Platform ban check (service-to-service, used by worlds-content-server). Device-aware via the
  // X-Device-Id header, unlike the public GET /users/:address/bans which matches on address only.
  router.get('/users/:address/ban-status', tokenAuthMiddleware, platformBanCheckHandler)
  // Connection info recording (service-to-service). This service records it inline on its own
  // token paths; worlds-content-server issues world tokens without passing through them, so it
  // reports here instead — otherwise a ban would snapshot no device for a worlds-only player.
  router.post(
    '/users/:address/connection-info',
    tokenAuthMiddleware,
    schemaValidator.withSchemaValidatorMiddleware(RecordConnectionSchema),
    recordConnectionHandler
  )
  router.post(
    '/users/:address/warnings',
    signedFetch,
    rejectExplorerHandshakeIntent(),
    moderatorWrite,
    schemaValidator.withSchemaValidatorMiddleware(WarnPlayerSchema),
    warnPlayerHandler
  )
  router.get(
    '/users/:address/warnings',
    signedFetch,
    rejectExplorerHandshakeIntent(),
    moderatorRead,
    getWarningsHandler
  )
  router.get('/bans', signedFetch, rejectExplorerHandshakeIntent(), moderatorRead, listBansHandler)

  router.post(
    '/cast/presentation-bot-token',
    schemaValidator.withSchemaValidatorMiddleware(PresentationBotTokenRequestSchema),
    presentationBotTokenHandler
  )
  router.get('/cast/presenters', auth, getPresentersHandler)
  router.put('/cast/presenters/:participantIdentity', auth, promotePresenterHandler)
  router.delete('/cast/presenters/:participantIdentity', auth, demotePresenterHandler)
  return router
}
