import { DisconnectReason } from '@livekit/protocol'
import { AppComponents } from '../../types'
import { IVoiceComponent } from './types'
import { AnalyticsEvent } from '../../types/analytics'
import { VoiceChatUserStatus } from '../../adapters/db/types'
import { CommunityRole, CommunityVoiceChatUserMetadata, CommunityVoiceChatUserProfile } from '../../types/social.type'
import { CommunityVoiceChatAction } from '../../types/community-voice'
import { isErrorWithMessage } from '../errors'
import { ForbiddenError } from '../../types/errors'
import { Events, CommunityStreamingEndedEvent } from '@dcl/schemas'

// Tolerance for the stale-leave timestamp guard. LiveKit event timestamps have
// second precision (and come from a different clock), so we only treat the user's
// state as "newer than the leave" when it is newer by more than this margin. This
// biases towards processing genuine leaves (a real rejoin moves the state by much
// more than a second) instead of leaving rooms/users stuck active.
const STALE_LEAVE_SKEW_MS = 1000

export function createVoiceComponent(
  components: Pick<AppComponents, 'voiceDB' | 'logs' | 'livekit' | 'analytics' | 'publisher' | 'accessGate'>
): IVoiceComponent {
  const { voiceDB, livekit, logs, analytics, publisher, accessGate } = components
  const logger = logs.getLogger('voice')

  /**
   * Rejects the request when any of the given addresses is banned or denylisted.
   *
   * No device id is passed: these routes are bearer-authenticated and carry no signed-fetch
   * metadata, so the gate falls back to the device recorded for each address.
   *
   * @param addresses - Lowercased addresses that are about to receive credentials.
   * @throws {ForbiddenError} If any address is banned or denylisted.
   */
  async function assertVoiceAccess(addresses: string[]): Promise<void> {
    const statuses = await Promise.all(
      addresses.map(async (address) => ({
        address,
        ...(await accessGate.getAccessState({ address: address.toLowerCase() }))
      }))
    )

    if (statuses.some((status) => status.isDenylisted)) {
      throw new ForbiddenError('Access denied, denylisted user')
    }

    const banned = statuses.find((status) => status.isBanned)
    if (banned) {
      logger.warn(`Rejected voice credentials for platform-banned user: ${banned.address}`)
      throw new ForbiddenError('Access denied, platform-banned user')
    }
  }

  /**
   * Handles the event when a participant joins a PRIVATE voice chat room.
   * @param userAddress - The address of the user that joined the room.
   * @param roomName - The name of the room the user joined.
   */
  async function handlePrivateParticipantJoined(userAddress: string, roomName: string): Promise<void> {
    // Check if the room is active.
    const isRoomActive = await voiceDB.isPrivateRoomActive(roomName)
    if (!isRoomActive) {
      logger.warn(`User ${userAddress} has joined an inactive room ${roomName}, destroying it`)
      // Destroy the room to disconnect the user.
      return livekit.deleteRoom(roomName)
    }

    // Join the user to the room.
    const { oldRoom } = await voiceDB.joinUserToRoom(userAddress, roomName)

    // If the user was in another room, destroy the old room.
    if (oldRoom !== roomName) {
      logger.debug(`User ${userAddress} was in another room ${oldRoom} when trying to join ${roomName}, destroying it`)
      await livekit.deleteRoom(oldRoom)
    }
  }

  /**
   * Handles the event when a participant leaves a PRIVATE voice chat room.
   * @param userAddress - The address of the user that left the room.
   * @param roomName - The name of the room the user left.
   * @param disconnectReason - The reason the user left the room.
   */
  async function handlePrivateParticipantLeft(
    userAddress: string,
    roomName: string,
    disconnectReason: DisconnectReason
  ): Promise<void> {
    // If the user disconnected because of a duplicate identity, do nothing. They're re-joining the room.
    if (disconnectReason === DisconnectReason.DUPLICATE_IDENTITY) {
      return
    }

    // If the participant left willingly, we need to destroy the room to disconnect all users.
    if (disconnectReason === DisconnectReason.CLIENT_INITIATED) {
      // As room only has two users up to know (private voice chats), if a user leaves a room willingly,
      // we need to destroy the room to disconnect all users.
      logger.debug(`User ${userAddress} left a private room ${roomName} willingly, destroying it`)
      await livekit.deleteRoom(roomName)

      analytics.fireEvent(AnalyticsEvent.END_CALL, {
        call_id: livekit.getCallIdFromRoomName(roomName),
        user_id: userAddress
      })

      // Remove the user from the room.
      return voiceDB.updateUserStatusAsDisconnected(userAddress, roomName)
    } else if (disconnectReason === DisconnectReason.ROOM_DELETED) {
      // If the room was deleted, remove the room from the database to prevent the room from being re-created.
      analytics.fireEvent(AnalyticsEvent.END_CALL, {
        call_id: livekit.getCallIdFromRoomName(roomName),
        user_id: userAddress
      })
      logger.debug(
        `User ${userAddress} left a private room ${roomName} because the room was deleted, deleting private voice chat`
      )
      await voiceDB.deletePrivateVoiceChat(roomName)
      return
    }

    // Treat any other disconnections as abrupt disconnections.
    await voiceDB.updateUserStatusAsConnectionInterrupted(userAddress, roomName)
  }

  /**
   * Handles the event when a participant joins a COMMUNITY voice chat room.
   * @param userAddress - The address of the user that joined the room.
   * @param roomName - The name of the room the user joined.
   * @param sid - The LiveKit session id of the joining connection.
   */
  async function handleCommunityParticipantJoined(userAddress: string, roomName: string, sid?: string): Promise<void> {
    logger.debug(`Community participant joined: ${userAddress} in room ${roomName} (sid: ${sid ?? 'unknown'})`)
    if (!sid) {
      // Without a session id the stale-leave session guard cannot work for this user and
      // they fall back to the weaker timestamp guard. LiveKit normally always sends it.
      logger.warn(`Community participant ${userAddress} joined room ${roomName} without a session id`)
    }
    // Update the user status to connected and record the session id so that a later
    // "left" event coming from a previous session can be recognized as stale.
    await voiceDB.updateCommunityUserStatus(userAddress, roomName, VoiceChatUserStatus.Connected, sid)
  }

  /**
   * Publishes CommunityStreamingEnded event for a community voice chat room.
   *
   * This is the only signal consumers get that a community voice chat is over, so every teardown
   * path must call it. A zero participant count means nothing was actually deleted (another path
   * already tore the room down), which is the one case where staying quiet is correct.
   *
   * @param roomName - The name of the room.
   * @param participantCount - The number of participants the room had when it was deleted.
   * @param endedAt - When the teardown began, taken before the rows were deleted. A room the same
   * community starts during the teardown is created after this instant, which is what lets the
   * consumer tell the two apart.
   */
  async function publishCommunityStreamingEndedEvent(
    roomName: string,
    participantCount: number,
    endedAt: number
  ): Promise<void> {
    if (participantCount === 0) {
      logger.debug(`Skipping event publication since voice chat was already deleted`)
      return
    }

    try {
      const communityId = livekit.getCommunityIdFromRoomName(roomName)

      const event: CommunityStreamingEndedEvent = {
        type: Events.Type.STREAMING,
        subType: Events.SubType.Streaming.COMMUNITY_STREAMING_ENDED,
        key: `community-streaming-ended-${communityId}-${endedAt}`,
        timestamp: endedAt,
        metadata: {
          communityId,
          totalParticipants: participantCount
        }
      }

      await publisher.publishMessage(event)
      logger.info(
        `Published CommunityStreamingEnded event for community ${communityId} with ${participantCount} participants`
      )
    } catch (error: any) {
      logger.error(`Failed to publish CommunityStreamingEnded event for ${roomName}: ${error.message}`, {
        error,
        room: roomName
      })
    }
  }

  /**
   * Handles the event when a participant leaves a COMMUNITY voice chat room.
   * @param userAddress - The address of the user that left the room.
   * @param roomName - The name of the room the user left.
   * @param disconnectReason - The reason the user left the room.
   * @param sid - The LiveKit session id of the connection that left.
   * @param leaveEventTimeMs - When the leave actually happened (LiveKit event time), in ms.
   */
  async function handleCommunityParticipantLeft(
    userAddress: string,
    roomName: string,
    disconnectReason: DisconnectReason,
    sid?: string,
    leaveEventTimeMs?: number
  ): Promise<void> {
    logger.debug(`Community participant left: ${userAddress} in room ${roomName}, reason: ${disconnectReason}`)

    if (disconnectReason === DisconnectReason.DUPLICATE_IDENTITY) {
      logger.debug('Ignoring disconnect due to duplicate identity')
      return
    }

    if (disconnectReason === DisconnectReason.ROOM_DELETED) {
      // LiveKit already closed the room. A zero count means another path deleted the rows first.
      const endedAt = Date.now()
      const participantCount = await voiceDB.deleteCommunityVoiceChat(roomName)
      await publishCommunityStreamingEndedEvent(roomName, participantCount, endedAt)
      return
    }

    // Update user status based on disconnect reason
    if (disconnectReason === DisconnectReason.CLIENT_INITIATED) {
      // Read the current room state before mutating it so we can detect stale events.
      const usersInRoom = await voiceDB.getCommunityUsersInRoom(roomName)
      const leavingUser = usersInRoom.find((user) => user.address === userAddress)

      // Stale-event guards: a "left" webhook can arrive AFTER the user already left and
      // rejoined with a brand new LiveKit session (e.g. leaving a stream and immediately
      // rejoining). Acting on it would disconnect the user (or tear down the room they
      // just reconnected to), leaving the client stuck on "Connecting".
      if (leavingUser) {
        // 1) Session guard: the room already tracks a different (newer) session for this user.
        const isFromPreviousSession = !!sid && !!leavingUser.sid && leavingUser.sid !== sid
        // 2) Timestamp guard (fallback while the new session has not registered its sid yet):
        //    the user's state changed (well) after this leave actually happened => they rejoined.
        const userStateIsNewerThanLeave =
          !leavingUser.sid &&
          leaveEventTimeMs !== undefined &&
          leavingUser.statusUpdatedAt > leaveEventTimeMs + STALE_LEAVE_SKEW_MS

        if (isFromPreviousSession || userStateIsNewerThanLeave) {
          logger.info(
            `Ignoring stale participant_left for ${userAddress} in room ${roomName}: a newer session is active ` +
              `(leaving sid: ${sid ?? 'unknown'}, current sid: ${leavingUser.sid ?? 'none'})`
          )
          return
        }
      }

      await voiceDB.updateCommunityUserStatus(userAddress, roomName, VoiceChatUserStatus.Disconnected)

      // Only check for room destruction when a moderator leaves voluntarily.
      if (leavingUser?.isModerator) {
        logger.debug(`Moderator ${userAddress} left voluntarily, checking if room should be destroyed`)

        // Check immediately if there are any other active moderators remaining
        const now = Date.now()
        const remainingActiveModerators = usersInRoom.filter(
          (user) =>
            user.isModerator &&
            user.address !== userAddress && // Exclude the leaving user
            voiceDB.isActiveCommunityUser(user, now)
        )

        if (remainingActiveModerators.length === 0) {
          logger.debug(`No active moderators left in community room ${roomName}, destroying room`)
          // LiveKit room first, then rows: a call the community starts meanwhile gets a fresh room
          // instead of being kicked out of this one. The row delete decides who publishes: the
          // ROOM_DELETED webhooks race it and only a delete that removed rows gets a non-zero count.
          const endedAt = Date.now()
          await livekit.deleteRoom(roomName)
          const participantCount = await voiceDB.deleteCommunityVoiceChat(roomName)

          const communityId = livekit.getCommunityIdFromRoomName(roomName)
          analytics.fireEvent(AnalyticsEvent.END_CALL, {
            call_id: communityId
          })

          await publishCommunityStreamingEndedEvent(roomName, participantCount, endedAt)
        }
      }
    } else {
      await voiceDB.updateCommunityUserStatus(userAddress, roomName, VoiceChatUserStatus.ConnectionInterrupted)
    }
  }

  /**
   * Main handler that routes to private or community handlers based on room name.
   * @param userAddress - The address of the user that joined the room.
   * @param roomName - The name of the room the user joined.
   * @param sid - The LiveKit session id of the joining connection.
   */
  async function handleParticipantJoined(userAddress: string, roomName: string, sid?: string): Promise<void> {
    if (roomName.startsWith('voice-chat-private-')) {
      await handlePrivateParticipantJoined(userAddress, roomName)
    } else if (roomName.startsWith('voice-chat-community-')) {
      await handleCommunityParticipantJoined(userAddress, roomName, sid)
    } else {
      logger.warn(`Unknown room type for participant joined: ${roomName}`)
    }
  }

  /**
   * Main handler that routes to private or community handlers based on room name.
   * @param userAddress - The address of the user that left the room.
   * @param roomName - The name of the room the user left.
   * @param disconnectReason - The reason the user left the room.
   * @param sid - The LiveKit session id of the connection that left.
   * @param leaveEventTimeMs - When the leave actually happened (LiveKit event time), in ms.
   */
  async function handleParticipantLeft(
    userAddress: string,
    roomName: string,
    disconnectReason: DisconnectReason,
    sid?: string,
    leaveEventTimeMs?: number
  ): Promise<void> {
    if (roomName.startsWith('voice-chat-private-')) {
      await handlePrivateParticipantLeft(userAddress, roomName, disconnectReason)
    } else if (roomName.startsWith('voice-chat-community-')) {
      await handleCommunityParticipantLeft(userAddress, roomName, disconnectReason, sid, leaveEventTimeMs)
    } else {
      logger.warn(`Unknown room type for participant left: ${roomName}`)
    }
  }

  /**
   * Checks if a user is in a voice chat.
   * @param userAddress - The address of the user to check.
   * @returns True if the user is in a voice chat, false otherwise.
   */
  async function isUserInVoiceChat(userAddress: string): Promise<boolean> {
    // Private-voice rows are always stored lowercased, and the lookup is case-sensitive, so
    // normalize here to avoid false negatives when a checksummed address is passed in.
    const roomUserIsIn = await voiceDB.getRoomUserIsIn(userAddress.toLowerCase())
    return roomUserIsIn !== null
  }

  /**
   * Generates credentials for a private voice chat room.
   * @param roomId - The ID suffix of the room to generate credentials for.
   * @param userAddresses - The addresses of the users to generate credentials for.
   * @returns A record of user addresses and their credentials.
   * @throws {ForbiddenError} If any participant is banned or denylisted.
   */
  async function getPrivateVoiceChatRoomCredentials(
    roomId: string,
    userAddresses: string[]
  ): Promise<Record<string, { connectionUrl: string }>> {
    // Either side banned refuses the call: the other would be left alone in a dead room.
    await assertVoiceAccess(userAddresses)

    const roomName = livekit.getPrivateVoiceChatRoomName(roomId)
    // Generate credentials for each user.
    const roomKeys = await Promise.all(
      userAddresses.map(async (userAddress) => {
        const roomKey = await livekit.generateCredentials(
          userAddress,
          roomName,
          {
            cast: [],
            canPublish: true,
            canSubscribe: true,
            canUpdateOwnMetadata: false
          },
          false
        )
        return roomKey
      })
    )
    // Create the room in the database.
    await voiceDB.createVoiceChatRoom(roomName, userAddresses)
    return userAddresses.reduce(
      (acc, userAddress, index) => {
        acc[userAddress] = { connectionUrl: livekit.buildConnectionUrl(roomKeys[index].url, roomKeys[index].token) }
        return acc
      },
      {} as Record<string, { connectionUrl: string }>
    )
  }

  /**
   * Ends a private voice chat room.
   * @param roomId - The ID suffix of the room to end.
   * @param address - The address of the user to end the private voice chat for.
   * @returns The addresses of the users that were in the deleted room.
   */
  async function endPrivateVoiceChat(roomId: string, address: string): Promise<string[]> {
    const roomName = livekit.getPrivateVoiceChatRoomName(roomId)
    const usersInRoom = await voiceDB.deletePrivateVoiceChatUserIsOrWasIn(roomName, address)
    await livekit.deleteRoom(roomName)
    logger.debug(`Deleted private voice chat room ${roomName} for user ${address}`)
    return usersInRoom
  }

  /**
   * Deletes expired private voice chats.
   * Cleans up rooms that have become inactive due to connection timeouts or voluntary disconnections.
   */
  async function expirePrivateVoiceChats(): Promise<void> {
    const expiredRoomNames = await voiceDB.deleteExpiredPrivateVoiceChats()
    // Delete the expired rooms from LiveKit.
    for (const roomName of expiredRoomNames) {
      analytics.fireEvent(AnalyticsEvent.EXPIRE_CALL, {
        call_id: livekit.getCallIdFromRoomName(roomName)
      })
      await livekit.deleteRoom(roomName)
    }

    if (expiredRoomNames.length > 0) {
      logger.info(`Deleted ${expiredRoomNames.length} expired private voice chats`)
    }
  }

  /**
   * Generates credentials for a community voice chat room with a specific role.
   * @param communityId - The ID of the community to generate credentials for.
   * @param userAddress - The address of the user.
   * @param userRole - The role of the user in the community.
   * @param profileData - Optional profile data for the user.
   * @param isCreating - Whether the user is creating the room (affects speaker status).
   * @returns The connection URL for the user.
   * @throws {ForbiddenError} If the user is banned or denylisted.
   */
  async function getCommunityVoiceChatCredentialsWithRole(
    communityId: string,
    userAddress: string,
    userRole: CommunityRole,
    profileData?: CommunityVoiceChatUserProfile,
    action: CommunityVoiceChatAction = CommunityVoiceChatAction.JOIN
  ): Promise<{ connectionUrl: string }> {
    // Covers joining and creating alike: a community role never overrides a platform ban.
    await assertVoiceAccess([userAddress])

    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    // Determine if user is a speaker:
    // - Creator of the room is the only speaker by default
    const isSpeaker =
      action === CommunityVoiceChatAction.CREATE &&
      (userRole === CommunityRole.Moderator || userRole === CommunityRole.Owner)

    const metadata: CommunityVoiceChatUserMetadata = {
      role: userRole,
      isSpeaker,
      muted: false
    }

    // Add profile data if provided
    if (profileData) {
      metadata.name = profileData.name
      metadata.hasClaimedName = profileData.has_claimed_name
      metadata.profilePictureUrl = profileData.profile_picture_url
    }

    const roomKey = await livekit.generateCredentials(
      userAddress,
      roomName,
      {
        cast: [],
        canPublish: isSpeaker, // Speakers can publish, listeners need to be promoted
        canSubscribe: true,
        canUpdateOwnMetadata: false
      },
      false,
      metadata
    )

    // Join user to the community room
    await voiceDB.joinUserToCommunityRoom(
      userAddress,
      roomName,
      userRole === CommunityRole.Owner || userRole === CommunityRole.Moderator
    )

    return {
      connectionUrl: `livekit:${roomKey.url}?access_token=${roomKey.token}`
    }
  }

  /**
   * Deletes expired community voice chats.
   * This is the key function - runs every minute to check for rooms with no moderators for 5+ minutes.
   * Cleans up community rooms that have become inactive due to lack of moderation.
   */
  async function expireCommunityVoiceChats(): Promise<void> {
    logger.debug('Running community voice chat expiration job')

    // The delete reports the participant count of each room it removed. Deriving it from a prior
    // read is not an option: a room is only expired once it has no active moderator, and every
    // "active rooms" query filters exactly those rooms out, leaving each expiry with a count of 0
    // and its ended event unpublished.
    const endedAt = Date.now()
    const expiredRooms = await voiceDB.deleteExpiredCommunityVoiceChats()

    logger.debug(`Found ${expiredRooms.length} expired community voice chat rooms`)

    // Delete the expired rooms from LiveKit and publish events.
    for (const { roomName, participantCount } of expiredRooms) {
      const communityId = livekit.getCommunityIdFromRoomName(roomName)
      logger.info(`Expiring community voice chat room: ${roomName} (community: ${communityId})`)

      analytics.fireEvent(AnalyticsEvent.EXPIRE_CALL, {
        call_id: communityId
      })

      // The rows had to go first here (the delete is what selects the expired rooms), so a new call
      // may have claimed this room name meanwhile. Leave its LiveKit room alone if so; the ended
      // event still goes out and the consumer tells the two rooms apart by time.
      const reclaimed = (await voiceDB.getCommunityUsersInRoom(roomName)).length > 0
      if (reclaimed) {
        logger.info(`Community voice chat room ${roomName} was started again while expiring, keeping its LiveKit room`)
      } else {
        await livekit.deleteRoom(roomName)
      }

      await publishCommunityStreamingEndedEvent(roomName, participantCount, endedAt)
    }
  }

  /**
   * Gets the status of a community voice chat.
   * Uses stored database information about users joining/leaving to determine if the room is active.
   * Includes grace period for moderators who suffered connection interruptions.
   * @param communityId - The ID of the community to get the status for.
   * @returns The status information including active state, participant count, and moderator count.
   */
  async function getCommunityVoiceChatStatus(communityId: string): Promise<{
    active: boolean
    participantCount: number
    moderatorCount: number
  }> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    logger.debug(`Getting status for community voice chat: ${roomName}`)

    try {
      const isRoomActive = await voiceDB.isCommunityRoomActive(roomName)

      if (!isRoomActive) {
        logger.debug(`Community voice chat room ${roomName} is not active`)
        return {
          active: false,
          participantCount: 0,
          moderatorCount: 0
        }
      }

      // Count active participants using helper function
      const usersInRoom = await voiceDB.getCommunityUsersInRoom(roomName)
      const now = Date.now()

      const activeParticipants = usersInRoom.filter((user) => voiceDB.isActiveCommunityUser(user, now))

      // Count active moderators using helper function
      const activeModerators = usersInRoom.filter(
        (user) => user.isModerator && voiceDB.isActiveCommunityUser(user, now)
      )

      // Room is active if there are active moderators
      const active = activeModerators.length > 0

      logger.debug(
        `Community voice chat ${roomName} status: active=${active}, participants=${activeParticipants.length}, moderators=${activeModerators.length}`
      )

      return {
        active,
        participantCount: activeParticipants.length,
        moderatorCount: activeModerators.length
      }
    } catch (error) {
      logger.warn(
        `Error getting community voice chat status for ${roomName}: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`
      )
      return {
        active: false,
        participantCount: 0,
        moderatorCount: 0
      }
    }
  }

  /**
   * Handles request to speak action for a community voice chat.
   * @param communityId - The ID of the community.
   * @param userAddress - The address of the user requesting to speak.
   */
  async function requestToSpeakInCommunity(communityId: string, userAddress: string): Promise<void> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    await livekit.updateParticipantMetadata(roomName, userAddress, {
      isRequestingToSpeak: true
    })

    logger.info(`Successfully updated metadata for user ${userAddress} in community ${communityId}`)
  }

  /**
   * Rejects a speak request for a community voice chat.
   * @param communityId - The ID of the community.
   * @param userAddress - The address of the user whose speak request is being rejected.
   */
  async function rejectSpeakRequestInCommunity(communityId: string, userAddress: string): Promise<void> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    await livekit.updateParticipantMetadata(roomName, userAddress, {
      isRequestingToSpeak: false
    })

    logger.info(`Successfully rejected speak request for user ${userAddress} in community ${communityId}`)
  }

  /**
   * Promotes a user to speaker in a community voice chat.
   * @param communityId - The ID of the community.
   * @param userAddress - The address of the user to promote.
   */
  async function promoteSpeakerInCommunity(communityId: string, userAddress: string): Promise<void> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    await livekit.updateParticipantPermissions(roomName, userAddress, {
      canPublish: true,
      canSubscribe: true,
      canPublishData: true
    })

    await livekit.updateParticipantMetadata(roomName, userAddress, {
      isRequestingToSpeak: false,
      isSpeaker: true
    })

    logger.info(`Successfully promoted user ${userAddress} to speaker in community ${communityId}`)
  }

  /**
   * Demotes a speaker to listener in a community voice chat.
   * @param communityId - The ID of the community.
   * @param userAddress - The address of the user to demote.
   */
  async function demoteSpeakerInCommunity(communityId: string, userAddress: string): Promise<void> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    await livekit.updateParticipantPermissions(roomName, userAddress, {
      canPublish: false,
      canSubscribe: true,
      canPublishData: true
    })

    await livekit.updateParticipantMetadata(roomName, userAddress, {
      isRequestingToSpeak: false,
      isSpeaker: false
    })

    logger.info(`Successfully demoted user ${userAddress} to listener in community ${communityId}`)
  }

  /**
   * Kicks a player from a community voice chat.
   * @param communityId - The ID of the community.
   * @param userAddress - The address of the user to kick.
   */
  async function kickPlayerFromCommunity(communityId: string, userAddress: string): Promise<void> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    await livekit.removeParticipant(roomName, userAddress)

    logger.info(`Successfully kicked user ${userAddress} from community ${communityId}`)
  }

  /**
   * Mutes or unmutes a speaker in a community voice chat.
   * @param communityId - The ID of the community.
   * @param userAddress - The address of the user to mute/unmute.
   * @param muted - True to mute, false to unmute.
   */
  async function muteSpeakerInCommunityVoiceChat(
    communityId: string,
    userAddress: string,
    muted: boolean
  ): Promise<void> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    await livekit.updateParticipantMetadata(roomName, userAddress, {
      muted
    })

    const action = muted ? 'muted' : 'unmuted'
    logger.info(`Successfully ${action} user ${userAddress} in community ${communityId}`)
  }

  /**
   * Ends a community voice chat (force end regardless of participants).
   * @param communityId - The ID of the community.
   * @param userAddress - The address of the user ending the chat.
   */
  async function endCommunityVoiceChat(communityId: string, userAddress: string): Promise<void> {
    const roomName = livekit.getCommunityVoiceChatRoomName(communityId)

    logger.info(`Ending community voice chat for community ${communityId} by user ${userAddress}`)

    try {
      // LiveKit room first, then rows: a call the community starts meanwhile gets a fresh room instead
      // of being kicked out of this one, and while the rows exist it cannot start one anyway. The row
      // delete decides who publishes: the ROOM_DELETED webhooks race it and only a delete that removed
      // rows gets a non-zero count.
      const endedAt = Date.now()
      await livekit.deleteRoom(roomName)
      const participantCount = await voiceDB.deleteCommunityVoiceChat(roomName)

      logger.info(`Successfully ended community voice chat for community ${communityId}`)

      await publishCommunityStreamingEndedEvent(roomName, participantCount, endedAt)
    } catch (error) {
      logger.error(
        `Error ending community voice chat for community ${communityId}: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`
      )
      throw error
    }
  }

  /**
   * Gets all active community voice chats.
   * @returns Array of active community voice chats with status information.
   */
  async function getAllActiveCommunityVoiceChats(): Promise<
    Array<{
      communityId: string
      participantCount: number
      moderatorCount: number
    }>
  > {
    logger.debug('Getting all active community voice chats')

    try {
      const activeChats = await voiceDB.getAllActiveCommunityVoiceChats()

      logger.debug(`Found ${activeChats.length} active community voice chats`)

      return activeChats
    } catch (error) {
      logger.warn(
        `Error getting all active community voice chats: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`
      )
      return []
    }
  }

  /**
   * Checks if a user is currently in any community voice chat.
   * @param userAddress - The address of the user to check
   * @returns Promise<boolean> - True if user is in a community voice chat, false otherwise
   */
  async function isUserInCommunityVoiceChat(userAddress: string): Promise<boolean> {
    try {
      return await voiceDB.isUserInAnyCommunityVoiceChat(userAddress)
    } catch (error) {
      logger.warn(
        `Error checking if user ${userAddress} is in community voice chat: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`
      )
      return false
    }
  }

  /**
   * Gets the status of multiple community voice chats in a single efficient query.
   * @param communityIds - Array of community IDs to get status for.
   * @returns Array of status objects for each community, including inactive ones.
   */
  async function getBulkCommunityVoiceChatStatus(communityIds: string[]): Promise<
    Array<{
      communityId: string
      active: boolean
      participantCount: number
      moderatorCount: number
    }>
  > {
    if (communityIds.length === 0) {
      logger.debug('No community IDs provided for bulk status check')
      return []
    }

    logger.debug(`Getting bulk status for ${communityIds.length} communities: ${communityIds.join(', ')}`)

    try {
      const results = await voiceDB.getBulkCommunityVoiceChatStatus(communityIds)

      logger.debug(
        `Bulk status ${results.length} results: ${results.map((r) => `${r.communityId}:${r.active}`).join(', ')}`
      )

      return results
    } catch (error) {
      logger.warn(
        `Error getting bulk community voice chat status: ${isErrorWithMessage(error) ? error.message : 'Unknown error'}`
      )

      return communityIds.map((communityId) => ({
        communityId,
        active: false,
        participantCount: 0,
        moderatorCount: 0
      }))
    }
  }

  return {
    isUserInVoiceChat,
    handleParticipantJoined,
    handleParticipantLeft,
    getPrivateVoiceChatRoomCredentials,
    endPrivateVoiceChat,
    expirePrivateVoiceChats,
    getCommunityVoiceChatCredentialsWithRole,
    expireCommunityVoiceChats,
    getCommunityVoiceChatStatus,
    getBulkCommunityVoiceChatStatus,
    requestToSpeakInCommunity,
    rejectSpeakRequestInCommunity,
    promoteSpeakerInCommunity,
    demoteSpeakerInCommunity,
    kickPlayerFromCommunity,
    muteSpeakerInCommunityVoiceChat,
    endCommunityVoiceChat,
    getAllActiveCommunityVoiceChats,
    isUserInCommunityVoiceChat
  }
}
