import { ILivekitComponent } from '../../src/types/livekit.type'
import {
  COMMUNITY_VOICE_CHAT_ROOM_PREFIX,
  ISLAND_ROOM_PREFIX,
  PRIVATE_VOICE_CHAT_ROOM_PREFIX
} from '../../src/adapters/livekit'

export const createLivekitMockedComponent = (
  overrides?: Partial<jest.Mocked<ILivekitComponent>>
): jest.Mocked<ILivekitComponent> => {
  return {
    isLocalPreview: jest.fn().mockImplementation((realmName: string | undefined) => {
      if (!realmName) return false
      return ['localpreview', 'preview'].includes(realmName.toLowerCase())
    }),
    isPreviewRealmName: jest.fn().mockImplementation((realmName: string | undefined) => {
      if (!realmName) return false
      return ['localpreview', 'preview'].includes(realmName.toLowerCase())
    }),
    getBroadcastIngress: jest.fn(),
    listBroadcastRooms: jest.fn().mockResolvedValue([]),
    deleteRoom: jest.fn(),
    buildConnectionUrl: jest.fn(),
    generateCredentials: jest.fn(),
    muteParticipant: jest.fn(),
    removeParticipant: jest.fn(),
    getWorldRoomName: jest.fn(),
    getWorldSceneRoomName: jest.fn(),
    getSceneRoomName: jest.fn(),
    getPrivateVoiceChatRoomName: jest
      .fn()
      .mockImplementation((roomId: string) => `${PRIVATE_VOICE_CHAT_ROOM_PREFIX}${roomId}`),
    getCallIdFromRoomName: jest
      .fn()
      .mockImplementation((roomName: string) => roomName.replace(PRIVATE_VOICE_CHAT_ROOM_PREFIX, '')),
    getCommunityVoiceChatRoomName: jest
      .fn()
      .mockImplementation((communityId: string) => `${COMMUNITY_VOICE_CHAT_ROOM_PREFIX}-${communityId}`),
    getCommunityIdFromRoomName: jest
      .fn()
      .mockImplementation((roomName: string) => roomName.replace(`${COMMUNITY_VOICE_CHAT_ROOM_PREFIX}-`, '')),
    getIslandRoomName: jest.fn().mockImplementation((islandName: string) => `${ISLAND_ROOM_PREFIX}${islandName}`),
    getIslandNameFromRoomName: jest
      .fn()
      .mockImplementation((roomName: string) => roomName.replace(ISLAND_ROOM_PREFIX, '')),
    getRoomName: jest.fn(),
    getRoomMetadataFromRoomName: jest.fn().mockReturnValue({ realmName: undefined }),
    getRoom: jest.fn(),
    listWorldSceneRooms: jest.fn().mockResolvedValue([]),
    getRoomInfo: jest.fn(),
    createIngress: jest.fn(),
    isIngressStreaming: jest.fn(),
    removeIngress: jest.fn(),
    removeReplacedIngress: jest.fn().mockResolvedValue(undefined),
    getWebhookEvent: jest.fn(),
    getParticipantInfo: jest.fn(),
    holdsParticipant: jest.fn().mockResolvedValue(false),
    listRoomParticipants: jest.fn(),
    updateParticipantMetadata: jest.fn(),
    updateParticipantPermissions: jest.fn(),
    updateRoomMetadata: jest.fn(),
    appendToRoomMetadataArray: jest.fn().mockResolvedValue(undefined),
    removeFromRoomMetadataArray: jest.fn().mockResolvedValue(undefined),
    removeParticipantFromAllRooms: jest.fn(),
    start: jest.fn(),
    stop: jest.fn(),
    ...overrides
  }
}
