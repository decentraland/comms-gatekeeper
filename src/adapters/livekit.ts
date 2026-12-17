import { IngressState_Status } from '@livekit/protocol'
import {
  AccessToken,
  CreateIngressOptions,
  IngressClient,
  IngressInfo,
  IngressInput,
  ParticipantInfo,
  Room,
  RoomServiceClient,
  TrackSource,
  WebhookReceiver
} from 'livekit-server-sdk'
import { createHmac } from 'crypto'
import { RoomType } from '@dcl/schemas'
import { isSceneRoomPart, validateSceneRoomPart } from '../logic/scene-room'
import { AppComponents, Permissions } from '../types'
import {
  GetRoomNameParams,
  ILivekitComponent,
  LivekitCredentials,
  LivekitSettings,
  ParticipantPermissions,
  RoomMetadata,
  CredentialOptions
} from '../types/livekit.type'
import { getErrorMessage, isErrorWithMessage } from '../logic/errors'

export const COMMUNITY_VOICE_CHAT_ROOM_PREFIX = 'voice-chat-community'
export const PRIVATE_VOICE_CHAT_ROOM_PREFIX = 'voice-chat-private-'
export const ISLAND_ROOM_PREFIX = 'island-'

const DEFAULT_TOKEN_TTL_SECONDS = 5 * 60

/**
 * Re-signs a token the SDK built with a revocation-safe `nbf` and the same token lifetime.
 *
 * The SDK stamps `nbf` with the mint instant and offers no way to set it, so the payload is kept
 * exactly as built (issuer, subject, grants) and signed the way the SDK signs: HS256 over
 * the same header and payload with the API secret.
 *
 * @param jwt - The token as the SDK minted it.
 * @param secret - The LiveKit API secret it was signed with.
 * @param notBefore - The instant to stamp as `nbf`, floored to seconds like the SDK does.
 * @returns The re-signed token.
 */
function withNotBefore(jwt: string, secret: string, notBefore: Date): string {
  const [header, payload] = jwt.split('.')
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>
  const previousNbf = Number(claims.nbf)
  const previousExp = Number(claims.exp)
  const nbf = Math.floor(notBefore.getTime() / 1000)
  if (!Number.isSafeInteger(nbf) || nbf <= 0 || !Number.isFinite(previousExp - previousNbf)) {
    throw new Error('Invalid credential not-before boundary')
  }
  claims.nbf = nbf
  claims.exp = Math.max(previousExp, nbf + (previousExp - previousNbf))
  const body = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
  const signature = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${signature}`
}

export async function createLivekitComponent(
  components: Pick<AppComponents, 'config' | 'logs' | 'roomMetadataQueue'>
): Promise<ILivekitComponent> {
  const { config, logs, roomMetadataQueue } = components

  const logger = logs.getLogger('livekit-adapter')

  const [
    commsRoomPrefix,
    worldRoomPrefix,
    sceneRoomPrefix,
    prodHost,
    privateMessagesRoomId,
    prodApiKey,
    prodSecret,
    previewHost,
    previewApiKey,
    previewSecret,
    allowLocalPreview,
    prodApiHost,
    previewApiHost
  ] = await Promise.all([
    config.requireString('COMMS_ROOM_PREFIX'),
    config.requireString('WORLD_ROOM_PREFIX'),
    config.requireString('SCENE_ROOM_PREFIX'),
    config.requireString('PROD_LIVEKIT_HOST'),
    config.requireString('PRIVATE_MESSAGES_ROOM_ID'),
    config.requireString('PROD_LIVEKIT_API_KEY'),
    config.requireString('PROD_LIVEKIT_API_SECRET'),
    config.requireString('PREVIEW_LIVEKIT_HOST'),
    config.requireString('PREVIEW_LIVEKIT_API_KEY'),
    config.requireString('PREVIEW_LIVEKIT_API_SECRET'),
    config.getString('ALLOW_LOCAL_PREVIEW'),
    config.getString('PROD_LIVEKIT_API_HOST'),
    config.getString('PREVIEW_LIVEKIT_API_HOST')
  ])

  const prodEndpoints = normalizeLivekitEndpoints(prodHost, prodApiHost)
  const previewEndpoints = normalizeLivekitEndpoints(previewHost, previewApiHost)

  const prodSettings: LivekitSettings = { host: prodEndpoints.clientHost, apiKey: prodApiKey, secret: prodSecret }
  const previewSettings: LivekitSettings = {
    host: previewEndpoints.clientHost,
    apiKey: previewApiKey,
    secret: previewSecret
  }

  const roomClient = new RoomServiceClient(prodEndpoints.apiHost, prodApiKey, prodSecret)
  const moderationRoomClient = new RoomServiceClient(prodEndpoints.apiHost, prodApiKey, prodSecret, {
    requestTimeout: 5
  })
  const ingressClient = new IngressClient(prodEndpoints.apiHost, prodApiKey, prodSecret)
  const ingressStateClient = new IngressClient(prodEndpoints.apiHost, prodApiKey, prodSecret, { requestTimeout: 5 })
  const receiver = new WebhookReceiver(prodApiKey, prodSecret)

  async function generateCredentials(
    identity: string,
    roomId: string,
    permissions: Omit<Permissions, 'mute'>,
    forPreview: boolean,
    metadata?: Record<string, unknown>,
    options?: CredentialOptions
  ): Promise<LivekitCredentials> {
    const settings = forPreview ? previewSettings : prodSettings
    const allSources = permissions.cast.includes(identity)
    const name = metadata?.displayName as string | undefined
    const token = new AccessToken(settings.apiKey, settings.secret, {
      identity,
      name,
      metadata: metadata ? JSON.stringify(metadata) : undefined,
      ttl: options?.ttlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS
    })

    const canPublishSources = allSources || permissions.canPublish === false ? undefined : [TrackSource.MICROPHONE]
    token.addGrant({
      roomJoin: true,
      room: roomId,
      roomList: false,
      canPublish: permissions.canPublish ?? true,
      canSubscribe: permissions.canSubscribe ?? true,
      canPublishData: permissions.canPublishData ?? true,
      hidden: permissions.hidden,
      canUpdateOwnMetadata: permissions.canUpdateOwnMetadata ?? true,
      canPublishSources
    })

    const minted = await token.toJwt()
    const jwt = options?.notBefore ? withNotBefore(minted, settings.secret, options.notBefore) : minted

    if (roomId.startsWith(COMMUNITY_VOICE_CHAT_ROOM_PREFIX)) {
      try {
        const encodedPayload = jwt.split('.')[1]
        const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
          nbf?: number
          exp?: number
        }

        logger.info('Generated community voice chat token', {
          identity,
          roomId,
          nbf: payload.nbf,
          exp: payload.exp,
          canPublish: String(permissions.canPublish ?? true),
          forPreview: String(forPreview)
        })
      } catch (error) {
        logger.warn('Failed to inspect generated community voice chat token timestamps', {
          identity,
          roomId,
          error: isErrorWithMessage(error) ? error.message : 'Unknown error'
        })
      }
    }

    return {
      url: settings.host,
      token: jwt
    }
  }

  const LOCAL_PREVIEW_REALM_NAMES = ['localpreview', 'preview']

  /**
   * Checks if the given realm name is a local preview realm, based on its name alone.
   *
   * Unlike {@link isLocalPreview}, this does NOT consult the ALLOW_LOCAL_PREVIEW
   * config flag, so it returns the same answer in every environment. Use it where
   * a preview realm must be recognized regardless of configuration — e.g. to skip
   * publishing analytics events for Creator Hub / local development sessions, which
   * connect to the production comms infrastructure and therefore reach this service
   * with ALLOW_LOCAL_PREVIEW disabled. It grants no access or privileges, so it is
   * safe to evaluate even when local preview support is turned off.
   */
  function isPreviewRealmName(realmName: string | undefined): boolean {
    if (!realmName) return false
    return LOCAL_PREVIEW_REALM_NAMES.includes(realmName.toLowerCase())
  }

  /**
   * Checks if the given realm name indicates a local preview environment AND local
   * preview support is enabled for this service.
   *
   * Returns false when the ALLOW_LOCAL_PREVIEW config flag is not set to 'true'. This
   * gate is a security control: callers use it to bypass authentication, scene-ban
   * enforcement and authorization checks for preview realms, so it MUST stay disabled
   * in production. For preview detection that must work in production (e.g. suppressing
   * events), use {@link isPreviewRealmName} instead.
   */
  function isLocalPreview(realmName: string | undefined): boolean {
    if (allowLocalPreview !== 'true') return false
    return isPreviewRealmName(realmName)
  }

  /**
   * Gets the world room name without sceneId.
   * Used for world-wide operations like getting all participants in a world.
   * Uses the COMMS_ROOM_PREFIX which matches the world content server prefix.
   *
   * The world name is lower-cased to match the room the worlds-content-server mints for clients
   * (`${prefix}${worldName.toLowerCase()}`). LiveKit room names are case-sensitive, so a world
   * configured as `MyWorld.dcl.eth` would otherwise get two rooms differing only by case.
   */
  function getWorldRoomName(worldName: string): string {
    return `${commsRoomPrefix}${worldName.toLowerCase()}`
  }

  /**
   * Gets the world scene room name with sceneId.
   * Used for scene-specific operations within a world.
   *
   * Both parts are lower-cased to match the worlds-content-server, which mints the client's room as
   * `${prefix}${worldName.toLowerCase()}-${sceneId.toLowerCase()}`. This is the room the
   * authoritative server joins via /get-server-scene-adapter: with a mixed-case world name it landed
   * in a room its own clients were not in and the two never exchanged a message.
   *
   * Folding the scene id is safe only because worlds accept CIDv1 (lowercase) entity ids alone;
   * Genesis City ids can be mixed-case CIDv0, so getSceneRoomName must keep them verbatim.
   */
  function getWorldSceneRoomName(worldName: string, sceneId: string): string {
    return `${worldRoomPrefix}${worldName.toLowerCase()}-${sceneId.toLowerCase()}`
  }

  function getSceneRoomName(realmName: string, sceneId: string): string {
    validateSceneRoomPart(realmName, 'realm name')
    validateSceneRoomPart(sceneId, 'scene ID')
    return `${sceneRoomPrefix}${realmName}:${sceneId}`
  }

  function getPrivateVoiceChatRoomName(roomId: string): string {
    return `${PRIVATE_VOICE_CHAT_ROOM_PREFIX}${roomId}`
  }

  function getCallIdFromRoomName(roomName: string): string {
    return roomName.replace(PRIVATE_VOICE_CHAT_ROOM_PREFIX, '')
  }

  function getCommunityVoiceChatRoomName(communityId: string): string {
    return `${COMMUNITY_VOICE_CHAT_ROOM_PREFIX}-${communityId}`
  }

  function getCommunityIdFromRoomName(roomName: string): string {
    return roomName.replace(`${COMMUNITY_VOICE_CHAT_ROOM_PREFIX}-`, '')
  }

  function getIslandRoomName(islandName: string): string {
    return `${ISLAND_ROOM_PREFIX}${islandName}`
  }

  function getIslandNameFromRoomName(roomName: string): string {
    return roomName.replace(ISLAND_ROOM_PREFIX, '')
  }

  function getRoomMetadataFromRoomName(roomName: string): RoomMetadata {
    if (roomName.startsWith('cast-view:')) return { roomType: RoomType.UNKNOWN }
    // Island room: island-{islandName}. Checked first, ahead of the scene and world
    // branches, because legacy or custom configurations may still set empty prefixes —
    // `roomName.startsWith('')` is always true, so an empty SCENE_ROOM_PREFIX would
    // swallow every island room and report it to SNS as a scene with a bogus realm.
    // `island-` is a literal prefix no other room shape in this service produces, so
    // matching it first cannot reclassify anything else.
    if (roomName.startsWith(ISLAND_ROOM_PREFIX)) {
      const islandName = getIslandNameFromRoomName(roomName)
      return { islandName, roomType: RoomType.ISLAND }
    }

    // Scene room: {sceneRoomPrefix}{realmName}:{sceneId}
    if (sceneRoomPrefix ? roomName.startsWith(sceneRoomPrefix) : roomName.includes(':')) {
      const parts = roomName.slice(sceneRoomPrefix.length).split(':')
      const [realmName, sceneId] = parts
      if (parts.length !== 2 || !isSceneRoomPart(realmName) || !isSceneRoomPart(sceneId)) {
        return { roomType: RoomType.UNKNOWN }
      }
      return { realmName, sceneId, roomType: RoomType.SCENE }
    }

    // A bare ENS name may itself start with the suffix of the longer world-scene prefix.
    // Current world scene rooms end in an entity ID, never in .eth.
    if (commsRoomPrefix && roomName.startsWith(commsRoomPrefix) && roomName.endsWith('.eth')) {
      return { worldName: roomName.slice(commsRoomPrefix.length), roomType: RoomType.WORLD }
    }

    // With no world prefix, recognize only the explicit ENS shapes, not arbitrary voice rooms.
    if (worldRoomPrefix ? roomName.startsWith(worldRoomPrefix) : /\.eth(?:-[a-zA-Z0-9]+)?$/.test(roomName)) {
      const parts = roomName.slice(worldRoomPrefix.length)
      if (parts.endsWith('.eth')) {
        return { worldName: parts, roomType: RoomType.WORLD }
      }
      const lastDashIndex = parts.lastIndexOf('-')
      if (lastDashIndex !== -1) {
        const worldName = parts.substring(0, lastDashIndex)
        const sceneId = parts.substring(lastDashIndex + 1)
        return { worldName, sceneId, roomType: RoomType.WORLD }
      }
      // Fallback for legacy format without sceneId
      return { worldName: parts, roomType: RoomType.WORLD }
    }

    // World room (comms prefix): {commsRoomPrefix}{worldName}
    if (commsRoomPrefix && roomName.startsWith(commsRoomPrefix)) {
      const worldName = roomName.slice(commsRoomPrefix.length)
      return { worldName, roomType: RoomType.WORLD }
    }

    // Community voice chat: {COMMUNITY_VOICE_CHAT_ROOM_PREFIX}-{communityId}
    if (roomName.startsWith(COMMUNITY_VOICE_CHAT_ROOM_PREFIX)) {
      const communityId = getCommunityIdFromRoomName(roomName)
      return { communityId, roomType: RoomType.COMMUNITY_VOICE_CHAT }
    }

    // Private voice chat: voice-chat-private-{callId}
    if (roomName.startsWith(PRIVATE_VOICE_CHAT_ROOM_PREFIX)) {
      const voiceChatId = getCallIdFromRoomName(roomName)
      return { voiceChatId, roomType: RoomType.VOICE_CHAT }
    }

    // Private messages: private-messages
    if (roomName.startsWith(privateMessagesRoomId)) {
      return { roomType: RoomType.PRIVATE_MESSAGE }
    }

    // Unknown room type
    return { roomType: RoomType.UNKNOWN }
  }

  function getRoomName(realmName: string, params: GetRoomNameParams): string {
    const { isWorld, sceneId } = params

    if (isWorld) {
      // Legacy world rooms (deployed before per-scene rooms) use the world-level
      // name; modern rooms include the sceneId. Falling back to the legacy name
      // when sceneId is absent keeps callers from producing `world-name-undefined`.
      return sceneId ? getWorldSceneRoomName(realmName, sceneId) : getWorldRoomName(realmName)
    }

    if (!sceneId) {
      throw new Error(`Cannot compute scene room name for realm ${realmName}: missing sceneId`)
    }
    return getSceneRoomName(realmName, sceneId)
  }

  async function muteParticipant(roomId: string, participantId: string): Promise<void> {
    await roomClient.updateParticipant(roomId, participantId, undefined, {
      canPublishSources: []
    })
  }

  async function removeParticipant(
    roomId: string,
    participantId: string,
    revokeTokensMintedBefore?: Date
  ): Promise<void> {
    // Seconds, matching the `nbf` unit LiveKit compares it against.
    const options = revokeTokensMintedBefore
      ? { revokeTokenTs: BigInt(Math.floor(revokeTokensMintedBefore.getTime() / 1000)) }
      : undefined

    await roomClient.removeParticipant(roomId, participantId, options)
  }

  async function removeParticipantFromAllRooms(participantIdentity: string): Promise<void> {
    const rooms = await roomClient.listRooms()
    logger.info(`Kicking ${participantIdentity} — scanning ${rooms.length} active rooms`)
    // LiveKit identity matching is case-sensitive. Some legacy tokens were minted
    // with checksummed addresses; do a case-insensitive lookup and remove using
    // the actual identity present in the room. Costs an extra listParticipants
    // RPC per room — fine at current scale; revisit with a concurrency limit if
    // listRooms ever returns thousands.
    const lowerIdentity = participantIdentity.toLowerCase()
    await Promise.all(
      rooms.map(async (room) => {
        try {
          const participants = await roomClient.listParticipants(room.name)
          const match = participants.find((p) => p.identity?.toLowerCase() === lowerIdentity)
          if (!match) {
            logger.info(
              `No match for ${lowerIdentity} in ${room.name} — participants: [${participants
                .map((p) => p.identity ?? '<no-identity>')
                .join(', ')}]`
            )
            return
          }
          await roomClient.removeParticipant(room.name, match.identity)
          logger.info(`Removed ${match.identity} from room ${room.name}`)
        } catch (error: any) {
          // Suppress not_found — the room may have been deleted between listRooms
          // and listParticipants, or the participant may have left between list
          // and remove. Both are benign races; anything else is a real failure.
          if (error?.code !== 'not_found') {
            logger.warn(`Failed to remove ${participantIdentity} from room ${room.name}`, {
              error: isErrorWithMessage(error) ? error.message : 'Unknown error'
            })
          }
        }
      })
    )
  }

  async function deleteRoom(roomName: string): Promise<void> {
    logger.info(`Deleting room ${roomName}`)
    try {
      await roomClient.deleteRoom(roomName)
    } catch (error) {
      logger.warn(`Error destroying room ${roomName}: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`)
    }
  }

  /** Lists existing scene rooms in one world, excluding other worlds and voice rooms. */
  async function listWorldSceneRooms(worldName: string): Promise<string[]> {
    const rooms = await moderationRoomClient.listRooms()
    return rooms
      .filter((room) => {
        const metadata = getRoomMetadataFromRoomName(room.name)
        return metadata.worldName?.toLowerCase() === worldName.toLowerCase() && !!metadata.sceneId
      })
      .map((room) => room.name)
  }

  async function getRoom(roomName: string, creationOptions?: { emptyTimeout?: number }): Promise<Room> {
    const existingRoom = await roomClient.listRooms([roomName])

    let room
    if (existingRoom.length > 0) {
      room = existingRoom[0]
    } else {
      room = await roomClient.createRoom({
        name: roomName,
        ...creationOptions
      })
    }

    return room
  }

  async function getRoomInfo(roomName: string): Promise<Room | null> {
    try {
      const existingRooms = await roomClient.listRooms([roomName])
      return existingRooms.length > 0 ? existingRooms[0] : null
    } catch (error) {
      logger.warn(
        `Error getting room info for ${roomName}: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`
      )
      return null
    }
  }

  /**
   * Creates a fresh RTMP credential, including when the room already has an ingress.
   * @param roomName - Destination room.
   * @param participantIdentity - Identity for this ingress.
   * @returns The newly created ingress and its credentials.
   */
  async function createIngress(roomName: string, participantIdentity: string): Promise<IngressInfo> {
    const ingressOptions: CreateIngressOptions = { name: `${roomName}-ingress`, roomName, participantIdentity }
    const ingress = await ingressClient.createIngress(IngressInput.RTMP_INPUT, ingressOptions)
    logger.info('Ingress created', { roomName, ingressId: ingress.ingressId, participantIdentity })
    return ingress
  }

  /**
   * Reads the authoritative status for one ingress. Missing ingress is stopped; missing or
   * unrecognized state is unknown. Errors propagate so callers preserve the database flag.
   * @param ingressId - Exact ingress ID to inspect.
   * @returns True for buffering/publishing, false for stopped/missing, undefined for unknown.
   */
  async function isIngressStreaming(ingressId: string): Promise<boolean | undefined> {
    if (!ingressId) return undefined
    let ingresses: IngressInfo[]
    try {
      ingresses = await ingressStateClient.listIngress({ ingressId })
    } catch (error: unknown) {
      if (
        error &&
        typeof error === 'object' &&
        (('code' in error && error.code === 'not_found') || ('status' in error && error.status === 404))
      )
        return false
      throw error
    }
    if (ingresses.length === 0) return false
    const state = ingresses.find((ingress) => ingress.ingressId === ingressId)?.state
    switch (state?.status) {
      case IngressState_Status.ENDPOINT_BUFFERING:
      case IngressState_Status.ENDPOINT_PUBLISHING:
        return true
      case IngressState_Status.ENDPOINT_INACTIVE:
      case IngressState_Status.ENDPOINT_ERROR:
      case IngressState_Status.ENDPOINT_COMPLETE:
        return false
      default:
        return undefined
    }
  }

  async function removeIngress(ingressId: string): Promise<IngressInfo | undefined> {
    try {
      return await ingressClient.deleteIngress(ingressId)
    } catch (error: any) {
      if (error?.code === 'not_found' || error?.status === 404) {
        logger.warn(`Ingress ${ingressId} not found in LiveKit, it may have already been deleted`)
        return undefined
      }
      logger.error(`Error removing ingress ${ingressId}:`, { error: JSON.stringify(error) })
      throw error
    }
  }

  /**
   * Removes an obsolete ingress after its replacement is persisted, unless it is still reused.
   * Cleanup is best-effort: a LiveKit failure must not reject the persisted replacement.
   * @param previousIngressId - Previous ingress, or an empty string for an access without one.
   * @param newIngressId - Ingress serving the replacement, if any.
   * @returns Resolves after cleanup or after logging its failure.
   */
  async function removeReplacedIngress(previousIngressId: string, newIngressId: string | undefined): Promise<void> {
    if (!previousIngressId || previousIngressId === newIngressId) return
    try {
      await removeIngress(previousIngressId)
    } catch (error) {
      logger.warn('Failed to remove a replaced ingress', {
        ingressId: previousIngressId,
        error: getErrorMessage(error)
      })
    }
  }

  async function getParticipantInfo(roomId: string, participantId: string): Promise<ParticipantInfo | null> {
    try {
      const participants = await roomClient.listParticipants(roomId)
      const target = participantId.toLowerCase()
      return participants.find((p) => p.identity?.toLowerCase() === target) || null
    } catch (error) {
      logger.warn(
        `Error getting participant info for ${participantId} in room ${roomId}: ${
          isErrorWithMessage(error) ? error.message : 'Unknown error'
        }`
      )
      return null
    }
  }

  /**
   * Whether the room holds the requested island participant. Island identities are lowercased
   * wallets; query that exact identity instead of listing/deserializing the entire room for
   * every peer in a periodic recovery batch. Missing participants/rooms are absent, while
   * transport and authorization errors propagate so recovery fails closed.
   *
   * @param roomId - The island room to inspect.
   * @param participantId - The wallet identity, normalized to lowercase for the lookup.
   * @returns Whether the participant is present.
   */
  async function holdsParticipant(roomId: string, participantId: string): Promise<boolean> {
    const target = participantId.toLowerCase()
    try {
      const participant = await roomClient.getParticipant(roomId, target)
      return participant.identity.toLowerCase() === target
    } catch (error: unknown) {
      // Same not-found shape removeIngress accepts: the Twirp code, or a bare HTTP 404 without one.
      const failure = error as { code?: unknown; status?: unknown } | undefined
      if (failure?.code === 'not_found' || failure?.status === 404) return false
      throw error
    }
  }

  async function listRoomParticipants(roomName: string, strict = false): Promise<ParticipantInfo[]> {
    try {
      return await (strict ? moderationRoomClient : roomClient).listParticipants(roomName)
    } catch (error) {
      if (strict) throw error
      logger.warn(
        `Error listing participants for room ${roomName}: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`
      )
      return []
    }
  }

  async function updateParticipantMetadata(
    roomId: string,
    participantId: string,
    newMetadata: Record<string, unknown>
  ): Promise<void> {
    try {
      // Get existing participant metadata
      const participant = await getParticipantInfo(roomId, participantId)
      let existingMetadata: Record<string, unknown> = {}

      if (participant?.metadata) {
        try {
          existingMetadata = JSON.parse(participant.metadata)
        } catch (error) {
          logger.warn(
            `Error parsing existing metadata for participant ${participantId}: ${
              isErrorWithMessage(error) ? error.message : 'Unknown error'
            }`
          )
          existingMetadata = {}
        }
      }

      // Merge existing metadata with new metadata
      const mergedMetadata = { ...existingMetadata, ...newMetadata }

      await roomClient.updateParticipant(roomId, participantId, JSON.stringify(mergedMetadata))
    } catch (error) {
      logger.error(
        `Error updating participant metadata for ${participantId} in room ${roomId}: ${
          isErrorWithMessage(error) ? error.message : 'Unknown error'
        }`
      )
      throw error
    }
  }

  async function updateParticipantPermissions(
    roomId: string,
    participantId: string,
    permissions: ParticipantPermissions
  ): Promise<void> {
    await roomClient.updateParticipant(roomId, participantId, undefined, permissions)
  }

  // Every metadata write below is serialized per room through roomMetadataQueue. LiveKit's
  // updateRoomMetadata does a full replace, so updateRoomMetadata, appendToRoomMetadataArray
  // and removeFromRoomMetadataArray all read-modify-write; unserialized, a participant-joined
  // webhook refreshing bannedAddresses would race addPresenter writing presenters, and the
  // last write would silently erase the other.

  function parseRoomMetadata(metadataStr: string | undefined): Record<string, unknown> {
    if (!metadataStr) return {}
    try {
      return JSON.parse(metadataStr)
    } catch {
      return {}
    }
  }

  /**
   * Merges the provided metadata keys into the room's existing metadata and writes back.
   * Serialized per-room via roomMetadataQueue to prevent concurrent overwrites.
   *
   * @param roomId - LiveKit room identifier
   * @param metadata - Key-value pairs to merge into existing room metadata
   */
  async function updateRoomMetadata(roomId: string, metadata: Record<string, unknown>): Promise<void> {
    await roomMetadataQueue.enqueue(roomId, async () => {
      try {
        const roomInfo = await getRoomInfo(roomId)
        const existingMetadata = parseRoomMetadata(roomInfo?.metadata)
        const mergedMetadata = { ...existingMetadata, ...metadata }
        await roomClient.updateRoomMetadata(roomId, JSON.stringify(mergedMetadata))
      } catch (error) {
        logger.error(
          `Error updating room metadata for room ${roomId}: ${
            isErrorWithMessage(error) ? error.message : 'Unknown error'
          }`
        )
        throw error
      }
    })
  }

  /**
   * Adds a value to an array field in room metadata.
   * Serialized per-room to prevent concurrent writes from overwriting each other.
   *
   * @param roomId - LiveKit room identifier
   * @param field - The metadata field name (e.g., 'presenters')
   * @param value - The value to append to the array
   */
  async function appendToRoomMetadataArray(roomId: string, field: string, value: string): Promise<void> {
    await roomMetadataQueue.enqueue(roomId, async () => {
      const roomInfo = await getRoomInfo(roomId)
      if (!roomInfo) return
      const existingMetadata = parseRoomMetadata(roomInfo.metadata)
      const arr: string[] = Array.isArray(existingMetadata[field]) ? (existingMetadata[field] as string[]) : []
      if (!arr.includes(value)) {
        arr.push(value)
        existingMetadata[field] = arr
        await roomClient.updateRoomMetadata(roomId, JSON.stringify(existingMetadata))
      }
    })
  }

  /**
   * Removes a value from an array field in room metadata.
   * Serialized per-room to prevent concurrent writes from overwriting each other.
   *
   * @param roomId - LiveKit room identifier
   * @param field - The metadata field name (e.g., 'presenters')
   * @param value - The value to remove from the array
   */
  async function removeFromRoomMetadataArray(roomId: string, field: string, value: string): Promise<void> {
    await roomMetadataQueue.enqueue(roomId, async () => {
      const roomInfo = await getRoomInfo(roomId)
      if (!roomInfo) return
      const existingMetadata = parseRoomMetadata(roomInfo.metadata)
      const arr: string[] = Array.isArray(existingMetadata[field]) ? (existingMetadata[field] as string[]) : []
      const filtered = arr.filter((item) => item !== value)
      if (filtered.length === arr.length) return
      existingMetadata[field] = filtered
      await roomClient.updateRoomMetadata(roomId, JSON.stringify(existingMetadata))
    })
  }

  async function getWebhookEvent(body: string, authorization: string) {
    return receiver.receive(body, authorization)
  }

  function buildConnectionUrl(url: string, token: string): string {
    return `livekit:${url}?access_token=${token}`
  }

  return {
    buildConnectionUrl,
    async getBroadcastIngress(id, room) {
      if (!id) return undefined
      const records = await ingressStateClient.listIngress({ ingressId: id })
      return records.find((record) => record.ingressId === id && record.roomName === room)?.participantIdentity
    },
    async listBroadcastRooms() {
      return (await moderationRoomClient.listRooms())
        .filter((room) => room.name.startsWith('cast-view:'))
        .map((room) => room.name)
    },
    deleteRoom,
    isLocalPreview,
    isPreviewRealmName,
    updateParticipantMetadata,
    updateParticipantPermissions,
    updateRoomMetadata,
    appendToRoomMetadataArray,
    removeFromRoomMetadataArray,
    getParticipantInfo,
    holdsParticipant,
    listRoomParticipants,
    generateCredentials,
    getWorldRoomName,
    getWorldSceneRoomName,
    getSceneRoomName,
    getPrivateVoiceChatRoomName,
    getCallIdFromRoomName,
    getCommunityVoiceChatRoomName,
    getCommunityIdFromRoomName,
    getIslandRoomName,
    getIslandNameFromRoomName,
    getRoomMetadataFromRoomName,
    getRoomName,
    muteParticipant,
    removeParticipant,
    removeParticipantFromAllRooms,
    getRoom,
    getRoomInfo,
    listWorldSceneRooms,
    createIngress,
    isIngressStreaming,
    removeIngress,
    removeReplacedIngress,
    getWebhookEvent
  }
}

function normalizeLivekitEndpoints(
  clientHost: string,
  configuredApiHost?: string
): {
  clientHost: string
  apiHost: string
} {
  // Keep component initialization compatible with tests and deployments that
  // intentionally leave LiveKit disabled. The required configuration is
  // still validated when a real room operation is attempted.
  if (!clientHost) {
    return { clientHost, apiHost: configuredApiHost || clientHost }
  }

  const clientUrl = clientHost.includes('://') ? clientHost : `wss://${clientHost}`
  const parsed = new URL(clientUrl)
  const apiHost = configuredApiHost || `${parsed.protocol === 'ws:' ? 'http:' : 'https:'}//${parsed.host}`

  return { clientHost: clientUrl, apiHost }
}
