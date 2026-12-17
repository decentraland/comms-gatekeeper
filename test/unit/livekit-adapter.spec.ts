import { worldRooms } from '../fixtures/world-rooms'
import { IngressState_Status } from '@livekit/protocol'
import {
  RoomServiceClient,
  Room,
  AccessToken,
  IngressClient,
  WebhookReceiver,
  ParticipantInfo
} from 'livekit-server-sdk'
import { RoomType } from '@dcl/schemas'
import { createHmac } from 'crypto'
import { COMMUNITY_VOICE_CHAT_ROOM_PREFIX, createLivekitComponent } from '../../src/adapters/livekit'
import { createKeyedQueueTestComponent } from '../utils'
import { ILivekitComponent } from '../../src/types/livekit.type'

let livekitComponent: ILivekitComponent
let deleteRoomSpy: jest.SpyInstance<Promise<void>, [roomName: string]>
let listRoomsSpy: jest.SpyInstance<Promise<Room[]>, [names?: string[]]>
let createRoomSpy: jest.SpyInstance<Promise<Room>, [options: any]>
let removeParticipantSpy: jest.SpyInstance
let updateParticipantMetadataSpy: jest.SpyInstance
let updateParticipantSpy: jest.SpyInstance
let updateRoomMetadataSpy: jest.SpyInstance
let listParticipantsSpy: jest.SpyInstance
let accessTokenToJwtSpy: jest.SpyInstance
let listIngressSpy: jest.SpyInstance
let createIngressSpy: jest.SpyInstance
let webhookReceiverSpy: jest.SpyInstance
let loggerInfoSpy: jest.Mock
let loggerWarnSpy: jest.Mock

const DEFAULT_LIVEKIT_CONFIG: Record<string, string> = {
  COMMS_ROOM_PREFIX: 'world-env-',
  WORLD_ROOM_PREFIX: 'world-prod-scene-room-',
  SCENE_ROOM_PREFIX: 'scene-',
  PRIVATE_MESSAGES_ROOM_ID: 'private-messages',
  PROD_LIVEKIT_HOST: 'prod.livekit.example.com',
  PROD_LIVEKIT_API_KEY: 'prod-api-key',
  PROD_LIVEKIT_API_SECRET: 'prod-secret',
  PREVIEW_LIVEKIT_HOST: 'preview.livekit.example.com',
  PREVIEW_LIVEKIT_API_KEY: 'preview-api-key',
  PREVIEW_LIVEKIT_API_SECRET: 'preview-secret'
}

async function buildLivekitComponent(
  configOverrides: Record<string, string> = {},
  logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock } = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  }
): Promise<ILivekitComponent> {
  const values: Record<string, string> = { ...DEFAULT_LIVEKIT_CONFIG, ...configOverrides }

  return createLivekitComponent({
    roomMetadataQueue: await createKeyedQueueTestComponent(),
    config: {
      requireString: jest
        .fn()
        .mockImplementation((key: string) =>
          key in values ? Promise.resolve(values[key]) : Promise.reject(new Error(`Unknown key: ${key}`))
        ),
      getString: jest.fn().mockImplementation((key: string) => (key === 'ALLOW_LOCAL_PREVIEW' ? 'true' : '')),
      getNumber: jest.fn().mockReturnValue(0),
      requireNumber: jest.fn().mockResolvedValue(0)
    },
    logs: {
      getLogger: jest.fn().mockReturnValue(logger)
    }
  })
}

beforeEach(async () => {
  deleteRoomSpy = jest.spyOn(RoomServiceClient.prototype, 'deleteRoom')
  listRoomsSpy = jest.spyOn(RoomServiceClient.prototype, 'listRooms')
  createRoomSpy = jest.spyOn(RoomServiceClient.prototype, 'createRoom')
  removeParticipantSpy = jest.spyOn(RoomServiceClient.prototype, 'removeParticipant')
  updateParticipantMetadataSpy = jest.spyOn(RoomServiceClient.prototype, 'updateParticipant')
  updateParticipantSpy = jest.spyOn(RoomServiceClient.prototype, 'updateParticipant')
  updateRoomMetadataSpy = jest.spyOn(RoomServiceClient.prototype, 'updateRoomMetadata')
  listParticipantsSpy = jest.spyOn(RoomServiceClient.prototype, 'listParticipants')
  accessTokenToJwtSpy = jest.spyOn(AccessToken.prototype, 'toJwt').mockResolvedValue('mock-jwt-token')
  listIngressSpy = jest.spyOn(IngressClient.prototype, 'listIngress')
  createIngressSpy = jest.spyOn(IngressClient.prototype, 'createIngress')
  webhookReceiverSpy = jest.spyOn(WebhookReceiver.prototype, 'receive')
  loggerInfoSpy = jest.fn()
  loggerWarnSpy = jest.fn()

  livekitComponent = await buildLivekitComponent({}, { info: loggerInfoSpy, warn: loggerWarnSpy, error: jest.fn() })
})

describe('when destroying a room', () => {
  const roomName = 'test-room'

  describe('when the room exists', () => {
    beforeEach(() => {
      deleteRoomSpy.mockResolvedValue(undefined)
    })

    it('should destroy the room and resolve', async () => {
      await livekitComponent.deleteRoom(roomName)
      expect(deleteRoomSpy).toHaveBeenCalledWith(roomName)
    })
  })

  describe('when the room does not exist', () => {
    beforeEach(() => {
      deleteRoomSpy.mockRejectedValue(new Error('Room not found'))
    })

    it('should resolve', async () => {
      await expect(livekitComponent.deleteRoom(roomName)).resolves.toBeUndefined()
    })
  })
})

describe('when getting room info', () => {
  const roomName = 'test-room'
  const mockRoom = {
    sid: 'room-sid',
    name: roomName,
    emptyTimeout: 0,
    maxParticipants: 100,
    creationTime: BigInt(Date.now()),
    turnPassword: '',
    enabledCodecs: [],
    numParticipants: 2,
    numPublishers: 1,
    activeRecording: false
  } as Room

  describe('when the room exists', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([mockRoom])
    })

    it('should return the room info', async () => {
      const result = await livekitComponent.getRoomInfo(roomName)
      expect(result).toEqual(mockRoom)
      expect(listRoomsSpy).toHaveBeenCalledWith([roomName])
    })
  })

  describe('when the room does not exist', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([])
    })

    it('should return null', async () => {
      const result = await livekitComponent.getRoomInfo(roomName)
      expect(result).toBeNull()
      expect(listRoomsSpy).toHaveBeenCalledWith([roomName])
    })
  })

  describe('when an error occurs', () => {
    beforeEach(() => {
      listRoomsSpy.mockRejectedValue(new Error('Network error'))
    })

    it('should return null and log warning', async () => {
      const result = await livekitComponent.getRoomInfo(roomName)
      expect(result).toBeNull()
    })
  })
})

describe('when getting or creating a room', () => {
  const roomName = 'test-room'
  const mockRoom = {
    sid: 'room-sid',
    name: roomName,
    emptyTimeout: 0,
    maxParticipants: 100,
    creationTime: BigInt(Date.now()),
    turnPassword: '',
    enabledCodecs: [],
    numParticipants: 0,
    numPublishers: 0,
    activeRecording: false
  } as Room

  describe('when the room exists', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([mockRoom])
    })

    it('should return the existing room', async () => {
      const result = await livekitComponent.getRoom(roomName)
      expect(result).toEqual(mockRoom)
      expect(listRoomsSpy).toHaveBeenCalledWith([roomName])
      expect(createRoomSpy).not.toHaveBeenCalled()
    })
    describe('and recovery supplies a creation-only timeout', () => {
      it('should leave the existing room settings unchanged', async () => {
        await livekitComponent.getRoom(roomName, { emptyTimeout: 60 })
        expect(createRoomSpy).not.toHaveBeenCalled()
      })
    })
  })

  describe('when the room does not exist', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([])
      createRoomSpy.mockResolvedValue(mockRoom)
    })

    it('should create and return a new room', async () => {
      const result = await livekitComponent.getRoom(roomName)
      expect(result).toEqual(mockRoom)
      expect(listRoomsSpy).toHaveBeenCalledWith([roomName])
      expect(createRoomSpy).toHaveBeenCalledWith({
        name: roomName
      })
    })
    describe('and recovery supplies a creation-only timeout', () => {
      it('should create the missing room with the bounded empty timeout', async () => {
        await livekitComponent.getRoom(roomName, { emptyTimeout: 60 })
        expect(createRoomSpy).toHaveBeenCalledWith({ name: roomName, emptyTimeout: 60 })
      })
    })
  })
})

describe('when checking if a realm is a local preview', () => {
  it('should return true for LocalPreview', () => {
    expect(livekitComponent.isLocalPreview('LocalPreview')).toBe(true)
  })

  it('should return true for localpreview (lowercase)', () => {
    expect(livekitComponent.isLocalPreview('localpreview')).toBe(true)
  })

  it('should return true for LOCALPREVIEW (uppercase)', () => {
    expect(livekitComponent.isLocalPreview('LOCALPREVIEW')).toBe(true)
  })

  it('should return true for preview', () => {
    expect(livekitComponent.isLocalPreview('preview')).toBe(true)
  })

  it('should return true for Preview (mixed case)', () => {
    expect(livekitComponent.isLocalPreview('Preview')).toBe(true)
  })

  it('should return false for a production realm', () => {
    expect(livekitComponent.isLocalPreview('hela')).toBe(false)
  })

  it('should return false for a world name', () => {
    expect(livekitComponent.isLocalPreview('myworld.eth')).toBe(false)
  })

  it('should return false for undefined', () => {
    expect(livekitComponent.isLocalPreview(undefined)).toBe(false)
  })

  it('should return false for an empty string', () => {
    expect(livekitComponent.isLocalPreview('')).toBe(false)
  })

  it('should return false for a string containing preview', () => {
    expect(livekitComponent.isLocalPreview('preview-something')).toBe(false)
  })

  it('should return false when ALLOW_LOCAL_PREVIEW is not enabled', async () => {
    const componentWithoutPreview = await createLivekitComponent({
      roomMetadataQueue: await createKeyedQueueTestComponent(),
      config: {
        requireString: jest.fn().mockResolvedValue('test'),
        getString: jest.fn().mockReturnValue(''),
        getNumber: jest.fn().mockReturnValue(0),
        requireNumber: jest.fn().mockResolvedValue(0)
      },
      logs: {
        getLogger: jest.fn().mockReturnValue({
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn()
        })
      }
    })
    expect(componentWithoutPreview.isLocalPreview('localpreview')).toBe(false)
  })
})

describe('when checking if a realm name is a preview realm', () => {
  it('should return true for LocalPreview', () => {
    expect(livekitComponent.isPreviewRealmName('LocalPreview')).toBe(true)
  })

  it('should return true for localpreview (lowercase)', () => {
    expect(livekitComponent.isPreviewRealmName('localpreview')).toBe(true)
  })

  it('should return true for preview', () => {
    expect(livekitComponent.isPreviewRealmName('preview')).toBe(true)
  })

  it('should return true for Preview (mixed case)', () => {
    expect(livekitComponent.isPreviewRealmName('Preview')).toBe(true)
  })

  it('should return false for a production realm', () => {
    expect(livekitComponent.isPreviewRealmName('hela')).toBe(false)
  })

  it('should return false for undefined', () => {
    expect(livekitComponent.isPreviewRealmName(undefined)).toBe(false)
  })

  it('should return false for an empty string', () => {
    expect(livekitComponent.isPreviewRealmName('')).toBe(false)
  })

  it('should return false for a string containing preview', () => {
    expect(livekitComponent.isPreviewRealmName('preview-something')).toBe(false)
  })

  it('should return true even when ALLOW_LOCAL_PREVIEW is not enabled', async () => {
    const componentWithoutPreview = await createLivekitComponent({
      roomMetadataQueue: await createKeyedQueueTestComponent(),
      config: {
        requireString: jest.fn().mockResolvedValue('test'),
        getString: jest.fn().mockReturnValue(''),
        getNumber: jest.fn().mockReturnValue(0),
        requireNumber: jest.fn().mockResolvedValue(0)
      },
      logs: {
        getLogger: jest.fn().mockReturnValue({
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn()
        })
      }
    })
    expect(componentWithoutPreview.isPreviewRealmName('localpreview')).toBe(true)
  })
})

describe('when getting a world room name', () => {
  it('should return world room name with prefix and world name', () => {
    const worldName = 'test-world'
    const result = livekitComponent.getWorldRoomName(worldName)
    expect(result).toBe('world-env-test-world')
  })

  it('should lower-case the world name so it matches the room the worlds-content-server mints', () => {
    const result = livekitComponent.getWorldRoomName('MyWorld.dcl.eth')
    expect(result).toBe('world-env-myworld.dcl.eth')
  })
})

describe('when getting a world scene room name', () => {
  it('should return world scene room name with prefix, world name and scene id', () => {
    const worldName = 'test-world'
    const sceneId = 'bafkreiabcdef123'
    const result = livekitComponent.getWorldSceneRoomName(worldName, sceneId)
    expect(result).toBe('world-prod-scene-room-test-world-bafkreiabcdef123')
  })

  it('should lower-case the world name and scene id so it matches the room the worlds-content-server mints', () => {
    const result = livekitComponent.getWorldSceneRoomName('MyWorld.dcl.eth', 'BAFKREIABCDEF123')
    expect(result).toBe('world-prod-scene-room-myworld.dcl.eth-bafkreiabcdef123')
  })
})

describe.each(['', '  ', ' main', 'main ', 'ma\u200bin', 'a:b', 'a\nb', 'a\u0000b', 'a\u007fb'])(
  'when a scene room component is invalid (%j)',
  (part) => {
    it('should reject the realm name', () => {
      expect(() => livekitComponent.getSceneRoomName(part, 'scene')).toThrow('Invalid realm name')
    })

    it('should reject the scene ID', () => {
      expect(() => livekitComponent.getSceneRoomName('main', part)).toThrow('Invalid scene ID')
    })
  }
)

describe.each(['main', 'main:', ':id', 'main:id:', 'main:id:extra', 'ma\nin:id', 'main:i\td'])(
  'when a stored scene room has malformed components (%j)',
  (suffix) => {
    it('should return unknown without any scene or realm metadata', () => {
      expect(livekitComponent.getRoomMetadataFromRoomName(`scene-${suffix}`)).toEqual({ roomType: RoomType.UNKNOWN })
    })
  }
)

describe.each([
  ['main', 'bafkreiscene'],
  ['LocalPreview', 'b64-preview-scene'],
  ['Realm_2.test', 'scene-id']
])('when building a room for %s and %s', (realmName, sceneId) => {
  it('should preserve both identifiers on parsing', () => {
    expect(livekitComponent.getRoomMetadataFromRoomName(livekitComponent.getSceneRoomName(realmName, sceneId))).toEqual(
      {
        roomType: RoomType.SCENE,
        realmName,
        sceneId
      }
    )
  })
})

describe('when getting a scene room name', () => {
  it('should return scene room name with prefix', () => {
    const realmName = 'test-realm'
    const sceneId = 'test-scene'
    const result = livekitComponent.getSceneRoomName(realmName, sceneId)
    expect(result).toBe('scene-test-realm:test-scene')
  })
})

describe('when getting a room name', () => {
  describe('when isWorld is true', () => {
    it('should return world scene room name with the scene id', () => {
      const realmName = 'test-world.dcl.eth'
      const sceneId = 'bafkreiscene123'
      const result = livekitComponent.getRoomName(realmName, { isWorld: true, sceneId })
      expect(result).toBe('world-prod-scene-room-test-world.dcl.eth-bafkreiscene123')
    })

    describe('and the sceneId is missing (legacy world room)', () => {
      it('should fall back to the world-level (comms-prefixed) room name', () => {
        const realmName = 'test-world.dcl.eth'
        const result = livekitComponent.getRoomName(realmName, { isWorld: true })
        expect(result).toBe('world-env-test-world.dcl.eth')
      })
    })
  })

  describe('when isWorld is false', () => {
    it('should return scene room name with the realm and scene id', () => {
      const realmName = 'test-realm'
      const sceneId = 'test-scene'
      const result = livekitComponent.getRoomName(realmName, { isWorld: false, sceneId })
      expect(result).toBe('scene-test-realm:test-scene')
    })

    describe('and the sceneId is missing', () => {
      it('should throw because non-world rooms require a sceneId to identify the scene', () => {
        const realmName = 'test-realm'
        expect(() => livekitComponent.getRoomName(realmName, { isWorld: false })).toThrow(/missing sceneId/)
      })
    })
  })
})

describe('when updating participant metadata', () => {
  const roomId = 'test-room'
  const participantId = 'test-participant'

  beforeEach(() => {
    updateParticipantMetadataSpy.mockResolvedValue(undefined)
  })

  describe('when participant has no existing metadata', () => {
    beforeEach(() => {
      // Mock participant with no metadata
      listParticipantsSpy.mockResolvedValue([
        {
          identity: participantId,
          metadata: undefined // No existing metadata
        }
      ])
    })

    it('should update with only the new metadata', async () => {
      const newMetadata = { isRequestingToSpeak: true }
      await livekitComponent.updateParticipantMetadata(roomId, participantId, newMetadata)

      expect(listParticipantsSpy).toHaveBeenCalledWith(roomId)
      expect(updateParticipantMetadataSpy).toHaveBeenCalledWith(roomId, participantId, JSON.stringify(newMetadata))
    })
  })

  describe('when participant has existing metadata', () => {
    beforeEach(() => {
      // Mock participant with existing metadata
      listParticipantsSpy.mockResolvedValue([
        {
          identity: participantId,
          metadata: JSON.stringify({
            role: 'moderator',
            joinedAt: '2023-01-01T00:00:00Z',
            someOtherField: 'value'
          })
        }
      ])
    })

    it('should merge existing metadata with new metadata', async () => {
      const newMetadata = { isRequestingToSpeak: true }
      await livekitComponent.updateParticipantMetadata(roomId, participantId, newMetadata)

      const expectedMergedMetadata = {
        role: 'moderator',
        joinedAt: '2023-01-01T00:00:00Z',
        someOtherField: 'value',
        isRequestingToSpeak: true // New field added
      }

      expect(listParticipantsSpy).toHaveBeenCalledWith(roomId)
      expect(updateParticipantMetadataSpy).toHaveBeenCalledWith(
        roomId,
        participantId,
        JSON.stringify(expectedMergedMetadata)
      )
    })

    it('should override existing fields with new values', async () => {
      const newMetadata = {
        role: 'member', // Override existing role
        isRequestingToSpeak: true // Add new field
      }
      await livekitComponent.updateParticipantMetadata(roomId, participantId, newMetadata)

      const expectedMergedMetadata = {
        role: 'member', // Updated value
        joinedAt: '2023-01-01T00:00:00Z', // Preserved existing value
        someOtherField: 'value', // Preserved existing value
        isRequestingToSpeak: true // New field
      }

      expect(updateParticipantMetadataSpy).toHaveBeenCalledWith(
        roomId,
        participantId,
        JSON.stringify(expectedMergedMetadata)
      )
    })
  })

  describe('when participant has invalid JSON metadata', () => {
    beforeEach(() => {
      // Mock participant with invalid JSON metadata
      listParticipantsSpy.mockResolvedValue([
        {
          identity: participantId,
          metadata: '{ invalid json' // Malformed JSON
        }
      ])
    })

    it('should treat existing metadata as empty object and use only new metadata', async () => {
      const newMetadata = { isRequestingToSpeak: true }
      await livekitComponent.updateParticipantMetadata(roomId, participantId, newMetadata)

      expect(updateParticipantMetadataSpy).toHaveBeenCalledWith(
        roomId,
        participantId,
        JSON.stringify(newMetadata) // Only new metadata, existing ignored due to parse error
      )
    })
  })

  describe('when participant is not found', () => {
    beforeEach(() => {
      // Mock empty participants list
      listParticipantsSpy.mockResolvedValue([])
    })

    it('should update with only new metadata (no existing metadata to merge)', async () => {
      const newMetadata = { isRequestingToSpeak: true }
      await livekitComponent.updateParticipantMetadata(roomId, participantId, newMetadata)

      expect(listParticipantsSpy).toHaveBeenCalledWith(roomId)
      expect(updateParticipantMetadataSpy).toHaveBeenCalledWith(roomId, participantId, JSON.stringify(newMetadata))
    })
  })

  describe('when getting participant info fails', () => {
    beforeEach(() => {
      listParticipantsSpy.mockRejectedValue(new Error('Failed to list participants'))
    })

    it('should still try to update metadata (getParticipantInfo catches errors internally)', async () => {
      const newMetadata = { isRequestingToSpeak: true }

      // getParticipantInfo catches errors and returns null, so the update should still proceed
      // with just the new metadata (no existing metadata to merge)
      await livekitComponent.updateParticipantMetadata(roomId, participantId, newMetadata)

      expect(listParticipantsSpy).toHaveBeenCalledWith(roomId)
      expect(updateParticipantMetadataSpy).toHaveBeenCalledWith(roomId, participantId, JSON.stringify(newMetadata))
    })
  })

  describe('when updating participant fails', () => {
    beforeEach(() => {
      listParticipantsSpy.mockResolvedValue([
        {
          identity: participantId,
          metadata: JSON.stringify({ role: 'moderator' })
        }
      ])
      updateParticipantMetadataSpy.mockRejectedValue(new Error('Failed to update participant'))
    })

    it('should propagate the error', async () => {
      const newMetadata = { isRequestingToSpeak: true }

      await expect(livekitComponent.updateParticipantMetadata(roomId, participantId, newMetadata)).rejects.toThrow(
        'Failed to update participant'
      )

      expect(listParticipantsSpy).toHaveBeenCalledWith(roomId)
      expect(updateParticipantMetadataSpy).toHaveBeenCalled()
    })
  })
})

describe('when building connection URL', () => {
  it('should return properly formatted connection URL', () => {
    const url = 'wss://test.livekit.com'
    const token = 'test-token'
    const result = livekitComponent.buildConnectionUrl(url, token)
    expect(result).toBe('livekit:wss://test.livekit.com?access_token=test-token')
  })
})

type TokenTimes = { nbf: number; exp: number }

function decodePayload(token: string): TokenTimes {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as TokenTimes
}

function signHs256(claims: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = `${header}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
}

describe('when generating credentials', () => {
  const identity = 'test-user'
  const roomId = 'test-room'
  const permissions = {
    canPublish: true,
    canSubscribe: true,
    canUpdateOwnMetadata: true,
    cast: []
  }

  describe('for production environment', () => {
    it('should generate credentials with production settings', async () => {
      const result = await livekitComponent.generateCredentials(identity, roomId, permissions, false)

      expect(result.url).toBe('wss://prod.livekit.example.com')
      expect(result.token).toBe('mock-jwt-token')
      expect(accessTokenToJwtSpy).toHaveBeenCalled()
    })

    it('should generate credentials with metadata', async () => {
      const metadata = { role: 'moderator' }
      const result = await livekitComponent.generateCredentials(identity, roomId, permissions, false, metadata)

      expect(result.url).toBe('wss://prod.livekit.example.com')
      expect(result.token).toBe('mock-jwt-token')
      expect(accessTokenToJwtSpy).toHaveBeenCalled()
    })

    it('should sign a subscribe-only grant without any source or data publishing permissions', async () => {
      accessTokenToJwtSpy.mockRestore()
      const { token } = await livekitComponent.generateCredentials(
        identity,
        'cast-view:place:access',
        {
          cast: [],
          canPublish: false,
          canSubscribe: true,
          canPublishData: false,
          canUpdateOwnMetadata: false,
          hidden: true
        },
        false
      )
      const { video } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
      expect(video).toMatchObject({
        room: 'cast-view:place:access',
        canPublish: false,
        canSubscribe: true,
        canPublishData: false,
        canUpdateOwnMetadata: false,
        hidden: true
      })
      expect(video.canPublishSources).toBeUndefined()
    })

    it('should give tokens the five-minute default lifetime', async () => {
      accessTokenToJwtSpy.mockRestore()

      const result = await livekitComponent.generateCredentials(identity, roomId, permissions, false)
      const payload = decodePayload(result.token)

      // A one-second tolerance: exp and nbf are stamped a few microseconds apart.
      expect(payload.exp - payload.nbf).toBeGreaterThanOrEqual(300)
      expect(payload.exp - payload.nbf).toBeLessThanOrEqual(301)
    })

    describe('and a lifetime is given', () => {
      let payload: TokenTimes

      beforeEach(async () => {
        accessTokenToJwtSpy.mockRestore()

        const result = await livekitComponent.generateCredentials(identity, roomId, permissions, false, undefined, {
          ttlSeconds: 60
        })
        payload = decodePayload(result.token)
      })

      it('should give the token that lifetime', () => {
        expect(payload.exp - payload.nbf).toBeGreaterThanOrEqual(60)
        expect(payload.exp - payload.nbf).toBeLessThanOrEqual(61)
      })
    })

    describe('and a not-before is given', () => {
      // A token as the SDK would mint it, with known claims, so the re-signing is checked exactly.
      const MINTED_CLAIMS = {
        iss: 'prod-api-key',
        sub: identity,
        nbf: 1_000_000,
        exp: 1_000_300,
        video: { room: roomId }
      }
      let token: string
      let payload: Record<string, unknown>

      beforeEach(async () => {
        accessTokenToJwtSpy.mockResolvedValue(signHs256(MINTED_CLAIMS, 'prod-secret'))

        const result = await livekitComponent.generateCredentials(identity, roomId, permissions, false, undefined, {
          notBefore: new Date(1_000_001_000)
        })
        token = result.token
        payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
      })

      it('should stamp the token with that nbf', () => {
        expect(payload.nbf).toBe(1_000_001)
      })

      it('should preserve the token lifetime and all grants across a future nbf', () => {
        expect(payload).toEqual({ ...MINTED_CLAIMS, nbf: 1_000_001, exp: 1_000_301 })
      })

      it('should sign it with the API secret, as the SDK does', () => {
        const [header, body, signature] = token.split('.')

        expect(signature).toBe(createHmac('sha256', 'prod-secret').update(`${header}.${body}`).digest('base64url'))
      })
    })

    it('should generate tokens whose nbf matches their issuance time', async () => {
      accessTokenToJwtSpy.mockRestore()
      const beforeIssuance = Math.floor(Date.now() / 1000)

      const result = await livekitComponent.generateCredentials(identity, roomId, permissions, false)
      const afterIssuance = Math.floor(Date.now() / 1000)
      const payload = JSON.parse(Buffer.from(result.token.split('.')[1], 'base64url').toString('utf8')) as {
        nbf?: number
      }

      expect(payload.nbf).toBeGreaterThanOrEqual(beforeIssuance)
      expect(payload.nbf).toBeLessThanOrEqual(afterIssuance)
    })

    it('should log community token timestamps without exposing the token', async () => {
      const now = Math.floor(Date.now() / 1000)
      const payload = Buffer.from(JSON.stringify({ nbf: now, exp: now + 300 })).toString('base64url')
      accessTokenToJwtSpy.mockResolvedValue(`header.${payload}.signature`)

      await livekitComponent.generateCredentials(
        identity,
        `${COMMUNITY_VOICE_CHAT_ROOM_PREFIX}-community-id`,
        permissions,
        false
      )

      expect(loggerInfoSpy).toHaveBeenCalledWith('Generated community voice chat token', {
        identity,
        roomId: `${COMMUNITY_VOICE_CHAT_ROOM_PREFIX}-community-id`,
        nbf: now,
        exp: now + 300,
        canPublish: 'true',
        forPreview: 'false'
      })
      expect(JSON.stringify(loggerInfoSpy.mock.calls)).not.toContain('signature')
    })
  })

  describe('for preview environment', () => {
    it('should generate credentials with preview settings', async () => {
      const result = await livekitComponent.generateCredentials(identity, roomId, permissions, true)

      expect(result.url).toBe('wss://preview.livekit.example.com')
      expect(result.token).toBe('mock-jwt-token')
      expect(accessTokenToJwtSpy).toHaveBeenCalled()
    })
  })

  describe('when user is in cast list', () => {
    it('should allow all sources for cast members', async () => {
      const castPermissions = {
        ...permissions,
        cast: [identity]
      }

      const result = await livekitComponent.generateCredentials(identity, roomId, castPermissions, false)

      expect(result.url).toBe('wss://prod.livekit.example.com')
      expect(result.token).toBe('mock-jwt-token')
      expect(accessTokenToJwtSpy).toHaveBeenCalled()
    })
  })
})

describe('when muting a participant', () => {
  const roomId = 'test-room'
  const participantId = 'test-participant'

  beforeEach(() => {
    updateParticipantSpy.mockResolvedValue(undefined)
  })

  it('should mute participant by removing publish sources', async () => {
    await livekitComponent.muteParticipant(roomId, participantId)

    expect(updateParticipantSpy).toHaveBeenCalledWith(roomId, participantId, undefined, {
      canPublishSources: []
    })
  })
})

describe('when updating participant permissions', () => {
  const roomId = 'test-room'
  const participantId = 'test-participant'
  const permissions = {
    canPublish: false,
    canSubscribe: true,
    canPublishData: false,
    canUpdateOwnMetadata: true,
    canPublishSources: []
  }

  beforeEach(() => {
    updateParticipantSpy.mockResolvedValue(undefined)
  })

  it('should update participant permissions', async () => {
    await livekitComponent.updateParticipantPermissions(roomId, participantId, permissions)

    expect(updateParticipantSpy).toHaveBeenCalledWith(roomId, participantId, undefined, permissions)
  })
})

describe('when updating room metadata', () => {
  const roomId = 'test-room'
  const mockRoom = {
    sid: 'room-sid',
    name: roomId,
    emptyTimeout: 0,
    maxParticipants: 100,
    creationTime: BigInt(Date.now()),
    turnPassword: '',
    enabledCodecs: [],
    numParticipants: 2,
    numPublishers: 1,
    activeRecording: false,
    metadata: JSON.stringify({
      existingField: 'existingValue',
      anotherField: 'anotherValue'
    })
  } as Room

  beforeEach(() => {
    updateRoomMetadataSpy.mockResolvedValue(undefined)
  })

  describe('when room has no existing metadata', () => {
    beforeEach(() => {
      const roomWithoutMetadata = { ...mockRoom, metadata: undefined } as Room
      listRoomsSpy.mockResolvedValue([roomWithoutMetadata])
    })

    it('should update with only the new metadata', async () => {
      const newMetadata = { bannedAddresses: ['0x123', '0x456'] }
      await livekitComponent.updateRoomMetadata(roomId, newMetadata)

      expect(listRoomsSpy).toHaveBeenCalledWith([roomId])
      expect(updateRoomMetadataSpy).toHaveBeenCalledWith(roomId, JSON.stringify(newMetadata))
    })
  })

  describe('when room has existing metadata', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([mockRoom])
    })

    it('should merge existing metadata with new metadata', async () => {
      const newMetadata = { bannedAddresses: ['0x123', '0x456'] }
      await livekitComponent.updateRoomMetadata(roomId, newMetadata)

      const expectedMergedMetadata = {
        existingField: 'existingValue',
        anotherField: 'anotherValue',
        bannedAddresses: ['0x123', '0x456']
      }

      expect(listRoomsSpy).toHaveBeenCalledWith([roomId])
      expect(updateRoomMetadataSpy).toHaveBeenCalledWith(roomId, JSON.stringify(expectedMergedMetadata))
    })

    it('should override existing fields with new values', async () => {
      const newMetadata = {
        existingField: 'updatedValue', // Override existing field
        bannedAddresses: ['0x123', '0x456'] // Add new field
      }
      await livekitComponent.updateRoomMetadata(roomId, newMetadata)

      const expectedMergedMetadata = {
        existingField: 'updatedValue', // Updated value
        anotherField: 'anotherValue', // Preserved existing value
        bannedAddresses: ['0x123', '0x456'] // New field
      }

      expect(updateRoomMetadataSpy).toHaveBeenCalledWith(roomId, JSON.stringify(expectedMergedMetadata))
    })
  })

  describe('when room has invalid JSON metadata', () => {
    beforeEach(() => {
      const roomWithInvalidMetadata = { ...mockRoom, metadata: '{ invalid json' } as Room
      listRoomsSpy.mockResolvedValue([roomWithInvalidMetadata])
    })

    it('should treat existing metadata as empty object and use only new metadata', async () => {
      const newMetadata = { bannedAddresses: ['0x123', '0x456'] }
      await livekitComponent.updateRoomMetadata(roomId, newMetadata)

      expect(updateRoomMetadataSpy).toHaveBeenCalledWith(roomId, JSON.stringify(newMetadata))
    })
  })

  describe('when room is not found', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([])
    })

    it('should update with only new metadata (no existing metadata to merge)', async () => {
      const newMetadata = { bannedAddresses: ['0x123', '0x456'] }
      await livekitComponent.updateRoomMetadata(roomId, newMetadata)

      expect(listRoomsSpy).toHaveBeenCalledWith([roomId])
      expect(updateRoomMetadataSpy).toHaveBeenCalledWith(roomId, JSON.stringify(newMetadata))
    })
  })

  describe('when getting room info fails', () => {
    beforeEach(() => {
      listRoomsSpy.mockRejectedValue(new Error('Failed to list rooms'))
    })

    it('should still try to update metadata (getRoomInfo catches errors internally)', async () => {
      const newMetadata = { bannedAddresses: ['0x123', '0x456'] }

      // getRoomInfo catches errors and returns null, so the update should still proceed
      // with just the new metadata (no existing metadata to merge)
      await livekitComponent.updateRoomMetadata(roomId, newMetadata)

      expect(listRoomsSpy).toHaveBeenCalledWith([roomId])
      expect(updateRoomMetadataSpy).toHaveBeenCalledWith(roomId, JSON.stringify(newMetadata))
    })
  })

  describe('when updating room metadata fails', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([mockRoom])
      updateRoomMetadataSpy.mockRejectedValue(new Error('Failed to update room metadata'))
    })

    it('should propagate the error', async () => {
      const newMetadata = { bannedAddresses: ['0x123', '0x456'] }

      await expect(livekitComponent.updateRoomMetadata(roomId, newMetadata)).rejects.toThrow(
        'Failed to update room metadata'
      )

      expect(listRoomsSpy).toHaveBeenCalledWith([roomId])
      expect(updateRoomMetadataSpy).toHaveBeenCalled()
    })
  })
})

describe('when getting room metadata from room name', () => {
  describe('when room name is a scene room', () => {
    it('should extract realm name and scene ID and return SCENE room type', () => {
      const roomName = 'scene-realm1:scene-id-123'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        realmName: 'realm1',
        sceneId: 'scene-id-123',
        roomType: 'scene'
      })
    })
  })

  describe('when room name is a world scene room', () => {
    describe('when room name has the new format with sceneId', () => {
      it('should extract world name and scene id and return WORLD room type', () => {
        const roomName = 'world-prod-scene-room-example.dcl.eth-bafkreiabcdef123'
        const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

        expect(result).toEqual({
          worldName: 'example.dcl.eth',
          sceneId: 'bafkreiabcdef123',
          roomType: 'world'
        })
      })

      describe('when world name contains dashes', () => {
        it('should correctly parse world name and scene id', () => {
          const roomName = 'world-prod-scene-room-my-world.dcl.eth-bafkreiabcdef123'
          const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

          expect(result).toEqual({
            worldName: 'my-world.dcl.eth',
            sceneId: 'bafkreiabcdef123',
            roomType: 'world'
          })
        })
      })
    })

    describe('when room name has the legacy format without sceneId', () => {
      it('should extract world name and return WORLD room type without sceneId', () => {
        const roomName = 'world-prod-scene-room-legacyworld'
        const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

        expect(result).toEqual({
          worldName: 'legacyworld',
          roomType: 'world'
        })
      })
    })
  })

  describe('when room name is a world room (comms prefix)', () => {
    it('should extract world name and return WORLD room type', () => {
      const roomName = 'world-env-myworld.dcl.eth'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        worldName: 'myworld.dcl.eth',
        roomType: 'world'
      })
    })

    it('should extract world name for .eth domain', () => {
      const roomName = 'world-env-myworld.eth'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        worldName: 'myworld.eth',
        roomType: 'world'
      })
    })
  })

  describe('when room name is a community voice chat room', () => {
    it('should extract community ID and return COMMUNITY_VOICE_CHAT room type', () => {
      const roomName = 'voice-chat-community-community-id-123'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        communityId: 'community-id-123',
        roomType: 'community-voice-chat'
      })
    })
  })

  describe('when room name is a private voice chat room', () => {
    it('should extract voice chat ID and return VOICE_CHAT room type', () => {
      const roomName = 'voice-chat-private-call-id-123'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        voiceChatId: 'call-id-123',
        roomType: 'voice-chat'
      })
    })
  })

  describe('when room name is an island room', () => {
    it('should extract island name and return ISLAND room type', () => {
      const roomName = 'island-island-name-123'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        islandName: 'island-name-123',
        roomType: 'island'
      })
    })
  })

  describe('when room name is a private messages room', () => {
    it('should return PRIVATE_MESSAGE room type', () => {
      const roomName = 'private-messages'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        roomType: 'private-message'
      })
    })
  })

  describe('when room name is unknown', () => {
    it('should return UNKNOWN room type', () => {
      const roomName = 'unknown-room-name'
      const result = livekitComponent.getRoomMetadataFromRoomName(roomName)

      expect(result).toEqual({
        roomType: 'unknown'
      })
    })
  })
})

describe('when getting an island room name', () => {
  it('should prefix the island name with island-', () => {
    expect(livekitComponent.getIslandRoomName('C12')).toBe('island-C12')
  })

  it('should use the island name verbatim, with no other transformation', () => {
    expect(livekitComponent.getIslandRoomName('C-99-main')).toBe('island-C-99-main')
  })

  it('should round-trip with getIslandNameFromRoomName', () => {
    expect(livekitComponent.getIslandNameFromRoomName(livekitComponent.getIslandRoomName('C12'))).toBe('C12')
  })
})

describe('when the scene prefix is empty and world prefixes overlap', () => {
  let component: ILivekitComponent

  beforeEach(async () => {
    component = await buildLivekitComponent({ SCENE_ROOM_PREFIX: '', WORLD_ROOM_PREFIX: 'world-env-scene-room-' })
  })

  it.each(worldRooms)('should round-trip $room using the shared world room format', ({ room, worldName, sceneId }) => {
    const actual = sceneId ? component.getWorldSceneRoomName(worldName, sceneId) : component.getWorldRoomName(worldName)
    expect(actual).toBe(room)
    expect(component.getRoomMetadataFromRoomName(actual)).toEqual({ roomType: RoomType.WORLD, worldName, sceneId })
  })
})

describe('when parsing room metadata for an island room', () => {
  describe('and the scene and world prefixes are empty', () => {
    let componentWithEmptyPrefixes: ILivekitComponent

    beforeEach(async () => {
      componentWithEmptyPrefixes = await buildLivekitComponent({ WORLD_ROOM_PREFIX: '', SCENE_ROOM_PREFIX: '' })
    })

    it('should classify an island room as ISLAND', () => {
      expect(componentWithEmptyPrefixes.getRoomMetadataFromRoomName('island-C12')).toEqual({
        islandName: 'C12',
        roomType: RoomType.ISLAND
      })
    })

    it('should classify an island room whose name contains a colon as ISLAND, keeping the full name', () => {
      expect(componentWithEmptyPrefixes.getRoomMetadataFromRoomName('island-C12:3')).toEqual({
        islandName: 'C12:3',
        roomType: RoomType.ISLAND
      })
    })

    it('should preserve a community voice room', () => {
      expect(componentWithEmptyPrefixes.getRoomMetadataFromRoomName('voice-chat-community-abc')).toEqual({
        roomType: RoomType.COMMUNITY_VOICE_CHAT,
        communityId: 'abc'
      })
    })

    it('should recognize an unprefixed world scene', () => {
      expect(componentWithEmptyPrefixes.getRoomMetadataFromRoomName('my-world.eth-bafkscene')).toEqual({
        roomType: RoomType.WORLD,
        worldName: 'my-world.eth',
        sceneId: 'bafkscene'
      })
    })

    it('should reject malformed scenes even without prefixes', () => {
      expect(componentWithEmptyPrefixes.getRoomMetadataFromRoomName('realm:id:extra')).toEqual({
        roomType: RoomType.UNKNOWN
      })
    })

    it('should still classify a scene room as SCENE', () => {
      expect(componentWithEmptyPrefixes.getRoomMetadataFromRoomName('my-realm:bafkscene')).toEqual({
        realmName: 'my-realm',
        sceneId: 'bafkscene',
        roomType: RoomType.SCENE
      })
    })
  })

  describe('and the scene and world prefixes are realistic (non-empty), as in the shared test setup', () => {
    it('should still classify a community voice room as COMMUNITY_VOICE_CHAT', () => {
      expect(livekitComponent.getRoomMetadataFromRoomName('voice-chat-community-abc')).toEqual({
        communityId: 'abc',
        roomType: RoomType.COMMUNITY_VOICE_CHAT
      })
    })
  })
})

describe('when getting webhook event', () => {
  const body = '{"event": "room_finished"}'
  const authorization = 'Bearer token123'

  beforeEach(() => {
    webhookReceiverSpy.mockResolvedValue({ event: 'room_finished' })
  })

  it('should process webhook event and return parsed data', async () => {
    const result = await livekitComponent.getWebhookEvent(body, authorization)

    expect(result).toEqual({ event: 'room_finished' })
    expect(webhookReceiverSpy).toHaveBeenCalledWith(body, authorization)
  })
})

describe('when listing room participants', () => {
  const roomName = 'test-room'

  describe('when room has participants', () => {
    const mockParticipants = [
      { identity: '0x1234567890abcdef1234567890abcdef12345678', metadata: '{}' },
      { identity: '0xabcdef1234567890abcdef1234567890abcdef12', metadata: '{}' }
    ]

    beforeEach(() => {
      listParticipantsSpy.mockResolvedValue(mockParticipants)
    })

    it('should return the list of participants', async () => {
      const result = await livekitComponent.listRoomParticipants(roomName)

      expect(result).toEqual(mockParticipants)
      expect(listParticipantsSpy).toHaveBeenCalledWith(roomName)
    })
  })

  describe('when room has no participants', () => {
    beforeEach(() => {
      listParticipantsSpy.mockResolvedValue([])
    })

    it('should return an empty array', async () => {
      const result = await livekitComponent.listRoomParticipants(roomName)

      expect(result).toEqual([])
      expect(listParticipantsSpy).toHaveBeenCalledWith(roomName)
    })
  })

  describe('when an error occurs', () => {
    beforeEach(() => {
      listParticipantsSpy.mockRejectedValue(new Error('Failed to list participants'))
    })

    it('should return an empty array and not throw', async () => {
      const result = await livekitComponent.listRoomParticipants(roomName)

      expect(result).toEqual([])
      expect(listParticipantsSpy).toHaveBeenCalledWith(roomName)
    })
  })
})

describe('when checking whether a room holds a participant', () => {
  let roomName: string
  let identity: string
  let getParticipantSpy: jest.SpyInstance

  beforeEach(() => {
    roomName = 'island-C5'
    identity = '0xAaBb0000000000000000000000000000000000cD'
    getParticipantSpy = jest.spyOn(RoomServiceClient.prototype, 'getParticipant')
    listParticipantsSpy.mockClear()
  })

  afterEach(() => {
    getParticipantSpy.mockRestore()
  })

  describe('and the participant exists', () => {
    beforeEach(() => {
      getParticipantSpy.mockResolvedValue({ identity: identity.toLowerCase() })
    })

    it('should report presence using the exact normalized identity without listing the room', async () => {
      expect(await livekitComponent.holdsParticipant(roomName, identity)).toBe(true)
      expect(getParticipantSpy).toHaveBeenCalledWith(roomName, identity.toLowerCase())
      expect(listParticipantsSpy).not.toHaveBeenCalled()
    })
  })

  describe('and the participant or room is absent', () => {
    beforeEach(() => {
      getParticipantSpy.mockRejectedValue(Object.assign(new Error('not found'), { code: 'not_found' }))
    })

    it('should report absence', async () => {
      expect(await livekitComponent.holdsParticipant(roomName, identity)).toBe(false)
    })
  })

  describe('and LiveKit answers a bare HTTP 404 without a Twirp code', () => {
    beforeEach(() => {
      getParticipantSpy.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))
    })

    it('should report absence, the same not-found shape removeIngress accepts', async () => {
      expect(await livekitComponent.holdsParticipant(roomName, identity)).toBe(false)
    })
  })

  describe('and the lookup rejects with something that is not an Error', () => {
    beforeEach(() => {
      getParticipantSpy.mockRejectedValue({ code: 'not_found' })
    })

    it('should still read the not-found code as absence', async () => {
      expect(await livekitComponent.holdsParticipant(roomName, identity)).toBe(false)
    })
  })

  describe('and LiveKit returns a different identity', () => {
    beforeEach(() => {
      getParticipantSpy.mockResolvedValue({ identity: 'someone-else' })
    })

    it('should not treat another participant as the requested wallet', async () => {
      expect(await livekitComponent.holdsParticipant(roomName, identity)).toBe(false)
    })
  })

  describe('and LiveKit cannot be reached', () => {
    beforeEach(() => {
      getParticipantSpy.mockRejectedValue(new Error('livekit unreachable'))
    })

    it('should propagate failure so recovery cannot mistake it for absence', async () => {
      await expect(livekitComponent.holdsParticipant(roomName, identity)).rejects.toThrow('livekit unreachable')
    })
  })
})

describe('when removing a participant from all rooms', () => {
  let participantIdentity: string

  beforeEach(() => {
    participantIdentity = '0xabc'
  })

  afterEach(() => {
    removeParticipantSpy.mockReset()
    listRoomsSpy.mockReset()
    listParticipantsSpy.mockReset()
  })

  describe('when the participant is in multiple rooms', () => {
    let mockRooms: Room[]

    beforeEach(() => {
      mockRooms = [
        { name: 'scene-realm1:scene1' } as Room,
        { name: 'voice-chat-private-call1' } as Room,
        { name: 'island-island1' } as Room
      ]
      listRoomsSpy.mockResolvedValue(mockRooms)
      // The user is present in every room, with the matching lowercase identity.
      listParticipantsSpy.mockResolvedValue([{ identity: participantIdentity } as ParticipantInfo])
      removeParticipantSpy.mockResolvedValue(undefined)
    })

    it('should list all rooms', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(listRoomsSpy).toHaveBeenCalledWith()
    })

    it('should call removeParticipant for each room', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(removeParticipantSpy).toHaveBeenCalledTimes(3)
      expect(removeParticipantSpy).toHaveBeenCalledWith('scene-realm1:scene1', participantIdentity)
      expect(removeParticipantSpy).toHaveBeenCalledWith('voice-chat-private-call1', participantIdentity)
      expect(removeParticipantSpy).toHaveBeenCalledWith('island-island1', participantIdentity)
    })

    it('should log info for each successful removal (plus the per-call scan summary)', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      // 1 scan summary + 3 per-room removal lines
      expect(loggerInfoSpy).toHaveBeenCalledTimes(4)
    })
  })

  describe('when the participant is in rooms but with a checksummed identity', () => {
    const checksummedIdentity = '0xAbC'

    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([{ name: 'scene-realm1:scene1' } as Room])
      // Participant in the room registered with checksummed casing.
      listParticipantsSpy.mockResolvedValue([{ identity: checksummedIdentity } as ParticipantInfo])
      removeParticipantSpy.mockResolvedValue(undefined)
    })

    it('should remove using the actual identity case present in the room', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(removeParticipantSpy).toHaveBeenCalledWith('scene-realm1:scene1', checksummedIdentity)
    })
  })

  describe('when no room contains the target participant', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([{ name: 'scene-realm1:scene1' } as Room, { name: 'island-island1' } as Room])
      // Both rooms have other participants but not the target one.
      listParticipantsSpy.mockResolvedValue([{ identity: '0xsomeoneelse' } as ParticipantInfo])
    })

    it('should not call removeParticipant', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(removeParticipantSpy).not.toHaveBeenCalled()
    })

    it('should not log any warning or per-room removal info', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(loggerWarnSpy).not.toHaveBeenCalled()
      // 1 up-front scan summary + 1 "no match" diagnostic per room (2 rooms).
      expect(loggerInfoSpy).toHaveBeenCalledTimes(3)
    })
  })

  describe('when listParticipants throws not_found for all rooms', () => {
    let mockRooms: Room[]

    beforeEach(() => {
      mockRooms = [{ name: 'scene-realm1:scene1' } as Room, { name: 'voice-chat-private-call1' } as Room]
      listRoomsSpy.mockResolvedValue(mockRooms)
      const notFoundError = Object.assign(new Error('room not found'), { code: 'not_found' })
      listParticipantsSpy.mockRejectedValue(notFoundError)
    })

    it('should resolve without throwing', async () => {
      await expect(livekitComponent.removeParticipantFromAllRooms(participantIdentity)).resolves.toBeUndefined()
    })

    it('should not log any warning', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(loggerWarnSpy).not.toHaveBeenCalled()
    })

    it('should not call removeParticipant', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(removeParticipantSpy).not.toHaveBeenCalled()
    })
  })

  describe('when removeParticipant throws an unexpected error', () => {
    let mockRooms: Room[]

    beforeEach(() => {
      mockRooms = [{ name: 'scene-realm1:scene1' } as Room]
      listRoomsSpy.mockResolvedValue(mockRooms)
      listParticipantsSpy.mockResolvedValue([{ identity: participantIdentity } as ParticipantInfo])
      removeParticipantSpy.mockRejectedValue(new Error('network timeout'))
    })

    it('should resolve without throwing', async () => {
      await expect(livekitComponent.removeParticipantFromAllRooms(participantIdentity)).resolves.toBeUndefined()
    })

    it('should log a warning with the error message', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(loggerWarnSpy).toHaveBeenCalledWith(
        `Failed to remove ${participantIdentity} from room scene-realm1:scene1`,
        { error: 'network timeout' }
      )
    })
  })

  describe('when there are no rooms', () => {
    beforeEach(() => {
      listRoomsSpy.mockResolvedValue([])
    })

    it('should not call removeParticipant', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(removeParticipantSpy).not.toHaveBeenCalled()
    })
  })

  describe('when removal fails for some rooms but succeeds for others', () => {
    let mockRooms: Room[]

    beforeEach(() => {
      mockRooms = [{ name: 'room-1' } as Room, { name: 'room-2' } as Room, { name: 'room-3' } as Room]
      listRoomsSpy.mockResolvedValue(mockRooms)
      listParticipantsSpy.mockResolvedValue([{ identity: participantIdentity } as ParticipantInfo])
      const notFoundError = Object.assign(new Error('participant not found'), { code: 'not_found' })
      removeParticipantSpy
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(notFoundError)
        .mockResolvedValueOnce(undefined)
    })

    it('should resolve without throwing', async () => {
      await expect(livekitComponent.removeParticipantFromAllRooms(participantIdentity)).resolves.toBeUndefined()
    })

    it('should attempt removal for all rooms', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(removeParticipantSpy).toHaveBeenCalledTimes(3)
    })

    it('should not log a warning for the not_found error', async () => {
      await livekitComponent.removeParticipantFromAllRooms(participantIdentity)

      expect(loggerWarnSpy).not.toHaveBeenCalled()
    })
  })
})

describe('when removing a participant', () => {
  const roomName = 'island-C5'
  const identity = '0x1111111111111111111111111111111111111111'

  beforeEach(() => {
    removeParticipantSpy.mockResolvedValue(undefined)
  })

  describe('and no revocation instant is given', () => {
    it('should only disconnect them, leaving the token they hold usable', async () => {
      await livekitComponent.removeParticipant(roomName, identity)

      expect(removeParticipantSpy).toHaveBeenCalledWith(roomName, identity, undefined)
    })
  })

  describe('and a revocation instant is given', () => {
    // LiveKit compares this against the token's `nbf`, which is in SECONDS. Sending
    // milliseconds would put it ~1000x into the future and revoke every token for this
    // identity, including the replacement session's, locking the wallet out of the room.
    it('should pass it as whole seconds, matching the unit nbf is expressed in', async () => {
      const revokeBefore = new Date(1_700_000_123_456)

      await livekitComponent.removeParticipant(roomName, identity, revokeBefore)

      expect(removeParticipantSpy).toHaveBeenCalledWith(roomName, identity, {
        revokeTokenTs: BigInt(1_700_000_123)
      })
    })
  })
})

describe('when cleaning up a replaced stream access', () => {
  let deleteIngressSpy: jest.SpyInstance
  let replaced: { place_id: string; ingress_id: string }

  beforeEach(() => {
    deleteIngressSpy = jest.spyOn(IngressClient.prototype, 'deleteIngress').mockResolvedValue(undefined)
    replaced = { place_id: 'place', ingress_id: 'old-ingress' }
  })

  afterEach(() => {
    deleteIngressSpy.mockRestore()
  })

  it('should remove the old ingress when its replacement differs', async () => {
    await livekitComponent.removeReplacedIngress(replaced.ingress_id, 'new-ingress')
    expect(deleteIngressSpy).toHaveBeenCalledWith('old-ingress')
  })

  describe('and the existing row has no ingress', () => {
    beforeEach(() => {
      replaced.ingress_id = ''
    })

    it('should leave ingresses untouched', async () => {
      await livekitComponent.removeReplacedIngress(replaced.ingress_id, 'new-ingress')
      expect(deleteIngressSpy).not.toHaveBeenCalled()
    })
  })

  describe('and the replacement reuses the ingress', () => {
    it('should keep the ingress', async () => {
      await livekitComponent.removeReplacedIngress(replaced.ingress_id, 'old-ingress')
      expect(deleteIngressSpy).not.toHaveBeenCalled()
    })
  })

  describe('and the replacement has no ingress', () => {
    it('should remove the old ingress', async () => {
      await livekitComponent.removeReplacedIngress(replaced.ingress_id, undefined)
      expect(deleteIngressSpy).toHaveBeenCalledWith('old-ingress')
    })
  })

  describe('and LiveKit rejects cleanup', () => {
    beforeEach(() => {
      deleteIngressSpy.mockRejectedValueOnce(new Error('unavailable'))
    })

    it('should log the failure without rejecting the persisted replacement', async () => {
      await expect(livekitComponent.removeReplacedIngress(replaced.ingress_id, 'new-ingress')).resolves.toBeUndefined()
      expect(loggerWarnSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ ingressId: 'old-ingress' })
      )
    })
  })
})

describe('when creating a fresh ingress for renewal', () => {
  beforeEach(() => {
    listIngressSpy.mockClear()
    createIngressSpy.mockClear()
    listIngressSpy.mockResolvedValue([{ ingressId: 'old-ingress', streamKey: 'old-key' }])
    createIngressSpy.mockResolvedValue({ ingressId: 'fresh-ingress', streamKey: 'fresh-key' })
  })

  it('should mint a fresh credential without reusing the room ingress', async () => {
    expect(await livekitComponent.createIngress('room', 'streamer')).toEqual(
      expect.objectContaining({ streamKey: 'fresh-key' })
    )
    expect(listIngressSpy).not.toHaveBeenCalled()
    expect(createIngressSpy).toHaveBeenCalledWith(0, expect.objectContaining({ roomName: 'room' }))
  })
})

describe('when checking ingress streaming state', () => {
  beforeEach(() => {
    listIngressSpy.mockReset()
  })

  describe.each([
    [IngressState_Status.ENDPOINT_INACTIVE, false],
    [IngressState_Status.ENDPOINT_BUFFERING, true],
    [IngressState_Status.ENDPOINT_PUBLISHING, true],
    [IngressState_Status.ENDPOINT_ERROR, false],
    [IngressState_Status.ENDPOINT_COMPLETE, false]
  ])('and LiveKit reports status %s', (status, expected) => {
    beforeEach(() => {
      listIngressSpy.mockResolvedValueOnce([{ ingressId: 'ingress', state: { status } }])
    })

    it('should distinguish an active or starting ingress from a stopped one', async () => {
      expect(await livekitComponent.isIngressStreaming('ingress')).toBe(expected)
      expect(listIngressSpy).toHaveBeenCalledWith({ ingressId: 'ingress' })
    })
  })

  describe('and the ingress no longer exists', () => {
    beforeEach(() => {
      listIngressSpy.mockResolvedValueOnce([])
    })

    it('should confirm it is not streaming', async () => {
      expect(await livekitComponent.isIngressStreaming('ingress')).toBe(false)
    })
  })

  describe('and LiveKit responds with not_found', () => {
    beforeEach(() => {
      listIngressSpy.mockRejectedValueOnce({ code: 'not_found' })
    })

    it('should confirm it is not streaming', async () => {
      expect(await livekitComponent.isIngressStreaming('ingress')).toBe(false)
    })
  })

  describe.each([
    { ingressId: 'ingress' },
    { ingressId: 'ingress', state: { status: 99 } },
    { ingressId: 'different', state: { status: IngressState_Status.ENDPOINT_INACTIVE } }
  ])('and the requested ingress has unknown state (%j)', (ingress) => {
    beforeEach(() => {
      listIngressSpy.mockResolvedValueOnce([ingress])
    })

    it('should leave the state unknown', async () => {
      expect(await livekitComponent.isIngressStreaming('ingress')).toBeUndefined()
    })
  })

  describe('and the API fails', () => {
    beforeEach(() => {
      listIngressSpy.mockRejectedValueOnce(new Error('unavailable'))
    })

    it('should propagate the failure instead of reporting an idle stream', async () => {
      await expect(livekitComponent.isIngressStreaming('ingress')).rejects.toThrow('unavailable')
    })
  })

  describe('and there is no ingress ID', () => {
    it('should avoid an unfiltered API request and keep state unknown', async () => {
      expect(await livekitComponent.isIngressStreaming('')).toBeUndefined()
      expect(listIngressSpy).not.toHaveBeenCalled()
    })
  })
})

describe('when listing deployment rooms for world moderation', () => {
  beforeEach(() => {
    listRoomsSpy.mockResolvedValue([
      new Room({ name: 'world-prod-scene-room-name.eth-bafkreia' }),
      new Room({ name: 'world-prod-scene-room-NAME.ETH-bafkreib' }),
      new Room({ name: 'world-prod-scene-room-other.eth-bafkreic' }),
      new Room({ name: 'world-env-name.eth' }),
      new Room({ name: 'scene-realm:bafkreia' })
    ])
  })
  it('should include only the requested world deployment rooms', async () => {
    await expect(livekitComponent.listWorldSceneRooms('name.eth')).resolves.toEqual([
      'world-prod-scene-room-name.eth-bafkreia',
      'world-prod-scene-room-NAME.ETH-bafkreib'
    ])
  })
})

describe('when inspecting Cast broadcasts', () => {
  it('should return only isolated audience rooms', async () => {
    listRoomsSpy.mockResolvedValue([new Room({ name: 'cast-view:a:b' }), new Room({ name: 'scene:main:b' })])
    await expect(livekitComponent.listBroadcastRooms()).resolves.toEqual(['cast-view:a:b'])
  })
  it('should exclude audience rooms from scene metadata', () => {
    expect(livekitComponent.getRoomMetadataFromRoomName('cast-view:a:b')).toEqual({ roomType: RoomType.UNKNOWN })
  })
  it('should match the ingress ID and source room together', async () => {
    listIngressSpy.mockResolvedValue([
      { ingressId: 'other', roomName: 'source', participantIdentity: 'wrong' },
      { ingressId: 'id', roomName: 'other', participantIdentity: 'wrong' },
      { ingressId: 'id', roomName: 'source', participantIdentity: 'obs' }
    ])
    await expect(livekitComponent.getBroadcastIngress('id', 'source')).resolves.toBe('obs')
    await expect(livekitComponent.getBroadcastIngress('id', 'unrelated')).resolves.toBeUndefined()
    await expect(livekitComponent.getBroadcastIngress('', 'source')).resolves.toBeUndefined()
    expect(listIngressSpy).toHaveBeenCalledTimes(2)
  })
})
