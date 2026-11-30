import { Events, RoomType, UserLeftRoomEvent } from '@dcl/schemas'
import { WebhookEvent } from 'livekit-server-sdk'
import { ILivekitWebhookEventHandler, WebhookEventName } from './types'
import { AppComponents } from '../../../types'
import { AnalyticsEvent } from '../../../types/analytics'
import { getWebhookTimestamp, isRoomEventValid, isVoiceChatRoom } from './utils'

export function createParticipantLeftHandler(
  components: Pick<AppComponents, 'voice' | 'analytics' | 'logs' | 'livekit' | 'publisher' | 'sceneRoomEvents'>
): ILivekitWebhookEventHandler {
  const logger = components.logs.getLogger('participant-left-handler')

  return {
    eventName: WebhookEventName.PARTICIPANT_LEFT,
    handle: async (webhookEvent: WebhookEvent) => {
      // Check if the room and participant data are valid
      if (!isRoomEventValid(webhookEvent)) {
        return
      }

      const { room, participant } = webhookEvent
      const timestamp = getWebhookTimestamp(webhookEvent)

      components.sceneRoomEvents.handleParticipantChange({
        kind: 'left',
        room: room.name,
        identity: participant.identity,
        at: timestamp
      })

      const { sceneId, worldName, realmName, communityId, voiceChatId, islandName, roomType } =
        components.livekit.getRoomMetadataFromRoomName(room.name)

      if (roomType === RoomType.UNKNOWN) {
        logger.warn(`Unknown room type for participant left: ${room.name}`)
        return
      }

      // Do not publish events for preview realms (Creator Hub, local development).
      // Detection is by realm name only and intentionally independent of the
      // ALLOW_LOCAL_PREVIEW flag: preview sessions connect to production comms, so this
      // must suppress events even though that flag is disabled in production.
      if (components.livekit.isPreviewRealmName(realmName) || components.livekit.isPreviewRealmName(worldName)) {
        logger.debug(`Skipping UserLeftRoomEvent for preview realm: ${realmName ?? worldName}`)
        return
      }

      const userAddress = participant.identity.toLowerCase().slice(0, 42)

      const sessionId = participant.sid
      const event: UserLeftRoomEvent = {
        type: Events.Type.COMMS,
        subType: Events.SubType.Comms.USER_LEFT_ROOM,
        key: `user-left-room-${room.name}-${userAddress}`,
        timestamp,
        metadata: {
          sceneId: sceneId,
          userAddress,
          isWorld: !!worldName,
          realmName: worldName || realmName || '',
          roomType,
          islandName,
          communityId,
          voiceChatId,
          ...(sessionId ? { sessionId } : {})
        }
      }

      try {
        await components.publisher.publishMessages([event])
        logger.debug(`Published UserLeftRoomEvent for ${userAddress} in room ${room.name}`)
      } catch (error: any) {
        logger.error(`Failed to publish UserLeftRoomEvent: ${error}`, {
          error,
          event: JSON.stringify(event),
          room: room.name
        })
      }

      components.analytics.fireEvent(AnalyticsEvent.PARTICIPANT_LEFT_ROOM, {
        room: room.name,
        address: userAddress,
        reason: participant.disconnectReason.toString()
      })

      if (isVoiceChatRoom(webhookEvent)) {
        const disconnectReason = webhookEvent.participant.disconnectReason
        logger.debug(
          `Participant ${userAddress} left voice chat room ${webhookEvent.room.name} with reason ${disconnectReason}`
        )
        await components.voice.handleParticipantLeft(
          userAddress,
          webhookEvent.room.name,
          disconnectReason,
          sessionId,
          timestamp
        )
      }
    }
  }
}
