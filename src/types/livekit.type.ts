import { IBaseComponent } from '@well-known-components/interfaces'
import { IngressInfo, Room, WebhookEvent, ParticipantInfo } from 'livekit-server-sdk'
import { Permissions } from '../types'
import { RoomType } from '@dcl/schemas'

export type LivekitCredentials = {
  token: string
  url: string
}

export type LivekitSettings = {
  host: string
  apiKey: string
  secret: string
}

export type ParticipantPermissions = {
  canPublish?: boolean
  canSubscribe?: boolean
  canPublishData?: boolean
}

export type RoomMetadata = {
  communityId?: string
  voiceChatId?: string
  islandName?: string
  realmName?: string
  sceneId?: string
  worldName?: string
  roomType: RoomType
  bannedAddresses?: string[]
  sceneAdmins?: string[]
}

export type GetRoomNameParams = { isWorld: boolean; sceneId?: string }

export type CredentialOptions = {
  /** The token's `nbf`, instead of the mint instant. */
  notBefore?: Date
  /** Token lifetime in seconds; five minutes when omitted. */
  ttlSeconds?: number
}

export type ILivekitComponent = IBaseComponent & {
  isLocalPreview: (realmName: string | undefined) => boolean
  isPreviewRealmName: (realmName: string | undefined) => boolean
  getBroadcastIngress: (id: string, room: string) => Promise<string | undefined>
  listBroadcastRooms: () => Promise<string[]>
  deleteRoom: (roomName: string) => Promise<void>
  buildConnectionUrl: (url: string, token: string) => string
  /**
   * Mints a room token and the URL to use it against.
   *
   * @param options - `notBefore` sets the token's `nbf` instead of the mint instant, for a
   * takeover's replacement token minted at the boundary that revokes the displaced one; LiveKit
   * validates `nbf` with a minute of leeway, so a boundary up to a second ahead is usable at once.
   * `ttlSeconds` overrides the five-minute default lifetime.
   */
  generateCredentials: (
    identity: string,
    roomId: string,
    permissions: Omit<Permissions, 'mute'>,
    forPreview: boolean,
    metadata?: Record<string, unknown>,
    options?: CredentialOptions
  ) => Promise<LivekitCredentials>
  muteParticipant: (roomId: string, participantId: string) => Promise<void>
  /**
   * Disconnects a participant from a room.
   *
   * @param roomId - The room to remove them from.
   * @param participantId - The participant's identity.
   * @param revokeTokensMintedBefore - When given, every token for this identity minted before
   * this instant stops working, so the client cannot simply reconnect with the one it holds.
   * Tokens carry an `nbf` of their mint time, so a token minted after this instant survives.
   */
  removeParticipant: (roomId: string, participantId: string, revokeTokensMintedBefore?: Date) => Promise<void>
  getWorldRoomName: (worldName: string) => string
  getWorldSceneRoomName: (worldName: string, sceneId: string) => string
  getSceneRoomName: (realmName: string, sceneId: string) => string
  getPrivateVoiceChatRoomName: (roomId: string) => string
  getCallIdFromRoomName: (roomName: string) => string
  getCommunityVoiceChatRoomName: (communityId: string) => string
  getCommunityIdFromRoomName: (roomName: string) => string
  /** Builds the LiveKit room name for an island. The `island-` prefix is required, not cosmetic. */
  getIslandRoomName: (islandName: string) => string
  getIslandNameFromRoomName: (roomName: string) => string
  getRoomMetadataFromRoomName: (roomName: string) => RoomMetadata
  getRoomName: (realmName: string, params: GetRoomNameParams) => string
  /** Returns an existing room unchanged, or creates it using the optional creation-only timeout. */
  getRoom: (roomName: string, creationOptions?: { emptyTimeout?: number }) => Promise<Room>
  /** Lists only existing deployment rooms belonging to the specified world. */
  listWorldSceneRooms: (worldName: string) => Promise<string[]>
  getRoomInfo: (roomName: string) => Promise<Room | null>
  /** Creates a new ingress instead of reusing an existing RTMP credential. */
  createIngress: (roomName: string, participantIdentity: string) => Promise<IngressInfo>
  /** Reads one ingress: buffering/publishing=true, stopped/missing=false, unknown=undefined. Throws on API failure. */
  isIngressStreaming: (ingressId: string) => Promise<boolean | undefined>
  removeIngress: (ingressId: string) => Promise<IngressInfo | undefined>
  /** Best-effort cleanup of a previous ingress, preserving an ingress reused by its replacement. */
  removeReplacedIngress: (previousIngressId: string, newIngressId: string | undefined) => Promise<void>
  getWebhookEvent: (body: string, authorization: string) => Promise<WebhookEvent>
  getParticipantInfo: (roomId: string, participantId: string) => Promise<ParticipantInfo | null>
  /**
   * Whether the room holds the participant, looked up by its exact lower-cased identity: island
   * tokens mint the lower-cased wallet, so no other casing is matched. A missing room or
   * participant is absent; a failed lookup rejects instead of reporting absence.
   */
  holdsParticipant: (roomId: string, participantId: string) => Promise<boolean>
  listRoomParticipants: (roomName: string, strict?: boolean) => Promise<ParticipantInfo[]>
  updateParticipantMetadata: (roomId: string, participantId: string, metadata: Record<string, unknown>) => Promise<void>
  updateParticipantPermissions: (
    roomId: string,
    participantId: string,
    permissions: ParticipantPermissions
  ) => Promise<void>
  updateRoomMetadata: (roomId: string, metadata: Record<string, unknown>) => Promise<void>
  appendToRoomMetadataArray: (roomId: string, field: string, value: string) => Promise<void>
  removeFromRoomMetadataArray: (roomId: string, field: string, value: string) => Promise<void>
  removeParticipantFromAllRooms: (participantIdentity: string) => Promise<void>
}
