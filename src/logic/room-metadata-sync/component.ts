import { Room } from 'livekit-server-sdk'
import { RoomType } from '@dcl/schemas'
import { AppComponents } from '../../types'
import { PlaceAttributes } from '../../types/places.type'
import { InvalidRequestError, PlaceNotFoundError, ServiceUnavailableError } from '../../types/errors'
import { isErrorWithMessage } from '../errors'
import { IRoomMetadataSyncComponent } from './types'

/**
 * Cooldown (in seconds) applied to webhook-driven full refreshes. A busy scene
 * can trigger `participant_joined` hundreds of times per minute; the underlying
 * ban/admin state rarely changes that often, and mutations already update
 * metadata incrementally, so we throttle the redundant fetches here. Off-band
 * changes (e.g., a world owner editing their allow-list) are still picked up
 * on the next webhook after the cooldown elapses.
 */
const WEBHOOK_REFRESH_COOLDOWN_SECONDS = 60

const WEBHOOK_REFRESH_CACHE_KEY_PREFIX = 'room-metadata-sync:webhook-refresh:'

export function createRoomMetadataSyncComponent(
  components: Pick<AppComponents, 'sceneBanManager' | 'sceneAdmins' | 'livekit' | 'places' | 'lands' | 'cache' | 'logs'>
): IRoomMetadataSyncComponent {
  const { sceneBanManager, sceneAdmins, livekit, places, lands, cache, logs } = components
  const logger = logs.getLogger('room-metadata-sync')

  // Cache key namespace prevents collisions if `cache` is later shared with
  // other consumers.
  function refreshCacheKey(roomName: string): string {
    return `${WEBHOOK_REFRESH_CACHE_KEY_PREFIX}${roomName}`
  }

  async function writeRoomMetadata(place: PlaceAttributes, roomName: string): Promise<void> {
    // Land-lease only applies to Genesis City scenes; skip the lookup for worlds.
    // `lands.getLeaseHoldersForParcels` handles its own errors and returns [] on
    // failure, so a flaky lease service won't poison this Promise.all and drop
    // bans/admins from the metadata write.
    const leaseLookup = place.world ? Promise.resolve<string[]>([]) : lands.getLeaseHoldersForParcels(place.positions)
    const [bannedAddresses, { addresses, partial }, leaseAddresses] = await Promise.all([
      sceneBanManager.listBannedAddresses(place.id),
      sceneAdmins.getAdminsAndExtraAddresses(place),
      leaseLookup
    ])

    if (partial) throw new ServiceUnavailableError('Incomplete scene admin list')

    const sceneAdminsArray = Array.from(new Set([...addresses, ...leaseAddresses]))

    await livekit.updateRoomMetadata(roomName, {
      bannedAddresses,
      sceneAdmins: sceneAdminsArray
    })

    logger.debug(
      `Updated room metadata for ${roomName}: ${bannedAddresses.length} bans, ${sceneAdminsArray.length} admins`
    )
  }

  async function refreshRoomMetadata(place: PlaceAttributes, roomName: string): Promise<void> {
    try {
      await writeRoomMetadata(place, roomName)
    } catch (error) {
      logger.warn(
        `Failed to update room metadata for place ${place.id}: ${
          isErrorWithMessage(error) ? error.message : 'Unknown error'
        }`
      )
    }
  }

  async function updateRoomMetadataForRoom(room: Room): Promise<void> {
    // Throttle: with hundreds of joins per minute on a busy scene, refreshing on
    // every webhook is wasteful. The cache entry's existence IS the cooldown
    // signal — the TTL handles eviction; the LRU cap handles bounded memory.
    // Mark upfront so concurrent webhooks within the same JS tick can't both
    // pass the gate; on a thrown failure below we release the slot so a single
    // transient blip doesn't block reconciliation for the full TTL.
    const cooldownKey = refreshCacheKey(room.name)
    const isCoolingDown = await cache.get(cooldownKey)
    if (isCoolingDown) {
      logger.debug(`Skipping refresh for ${room.name}: within cooldown window`)
      return
    }
    await cache.set(cooldownKey, true, WEBHOOK_REFRESH_COOLDOWN_SECONDS)

    try {
      const { sceneId, worldName, realmName, roomType } = livekit.getRoomMetadataFromRoomName(room.name)

      if (roomType !== RoomType.SCENE && roomType !== RoomType.WORLD) {
        logger.warn(`Room ${room.name} is not a scene or world room, skipping metadata refresh`)
        return
      }

      // Preview rooms have no place behind them — their sceneId is a local `b64-` preview id,
      // so the entity lookup below can only fail, and the catch releases the cooldown, leaving
      // every join and leave to retry it. Checked by realm name only, like the webhook event
      // handlers, so it holds regardless of ALLOW_LOCAL_PREVIEW.
      if (livekit.isPreviewRealmName(realmName) || livekit.isPreviewRealmName(worldName)) {
        logger.debug(`Skipping metadata refresh for preview realm: ${realmName ?? worldName}`)
        return
      }

      let place: PlaceAttributes

      if (worldName && sceneId) {
        place = await places.getWorldScenePlaceByEntityId(worldName, sceneId, { allowPreviousDeployment: true })
      } else if (worldName) {
        // Legacy rooms without a scene ID can only be resolved in single-scene worlds.
        place = await places.getWorldScenePlace(worldName)
      } else {
        // Non-world room reaching this branch must be `RoomType.SCENE`, which
        // `getRoomMetadataFromRoomName` only returns when it parsed a sceneId
        // from the room name. Guard explicitly so a malformed scene room name
        // surfaces as a logged warning instead of an unhandled exception.
        if (!sceneId) {
          logger.warn(`Room ${room.name} parsed as a scene but has no sceneId; skipping metadata refresh`)
          return
        }
        place = await places.getPlaceBySceneId(sceneId, undefined, undefined, { allowPreviousDeployment: true })
      }

      await writeRoomMetadata(place, room.name)
    } catch (error) {
      if (error instanceof InvalidRequestError || error instanceof PlaceNotFoundError) {
        // A legacy or retired room cannot be mapped safely. Keep the cooldown and
        // existing metadata rather than retrying an identical permanent miss on every event.
        logger.debug('Skipping metadata refresh for an unresolved scene room', { roomName: room.name })
        return
      }
      // Release the cooldown slot so the next webhook can retry promptly. A
      // genuine outage will keep failing here, but that's the right signal —
      // the upstream service is down regardless of how often we retry.
      await cache.remove(cooldownKey)
      logger.error(`Error updating room metadata for room ${room.name}`, {
        error: isErrorWithMessage(error) ? error.message : 'Unknown error'
      })
    }
  }

  async function mutateRoomMetadataArray(
    roomName: string,
    field: 'bannedAddresses' | 'sceneAdmins',
    address: string,
    op: 'append' | 'remove'
  ): Promise<void> {
    try {
      if (op === 'append') {
        await livekit.appendToRoomMetadataArray(roomName, field, address)
      } else {
        await livekit.removeFromRoomMetadataArray(roomName, field, address)
      }
    } catch (error) {
      logger.warn(
        `Failed to ${op} ${address} in ${field} for room ${roomName}: ${
          isErrorWithMessage(error) ? error.message : 'Unknown error'
        }`
      )
    }
  }

  return {
    refreshRoomMetadata,
    updateRoomMetadataForRoom,
    addBan: (roomName, address) => mutateRoomMetadataArray(roomName, 'bannedAddresses', address, 'append'),
    removeBan: (roomName, address) => mutateRoomMetadataArray(roomName, 'bannedAddresses', address, 'remove'),
    addAdmin: (roomName, address) => mutateRoomMetadataArray(roomName, 'sceneAdmins', address, 'append'),
    removeAdmin: (roomName, address) => mutateRoomMetadataArray(roomName, 'sceneAdmins', address, 'remove')
  }
}
