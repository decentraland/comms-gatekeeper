import { createWorldsMockedComponent } from '../../mocks/worlds-mock'
import { createDenyListMockedComponent } from '../../mocks/denylist-mock'
import { createCastComponent } from '../../../src/logic/cast/cast'
import { ICastComponent } from '../../../src/logic/cast/types'
import { InvalidStreamingKeyError, ExpiredStreamingKeyError } from '../../../src/logic/cast/errors'
import { createLivekitMockedComponent } from '../../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../../mocks/logger-mock'
import { createSceneStreamAccessManagerMockedComponent } from '../../mocks/scene-stream-access-manager-mock'
import { createSceneManagerMockedComponent } from '../../mocks/scene-manager-mock'
import { createPlacesMockedComponent, createMockedWorldPlace } from '../../mocks/places-mock'
import { createConfigMockedComponent } from '../../mocks/config-mock'
import { createSceneBanManagerMockedComponent } from '../../mocks/scene-ban-manager-mock'
import { createUserModerationMockedComponent } from '../../mocks/user-moderation-mock'

describe('when validating a streamer token', () => {
  let castComponent: ICastComponent
  let mockLivekit: ReturnType<typeof createLivekitMockedComponent>
  let mockLogs: ReturnType<typeof createLoggerMockedComponent>
  let mockSceneStreamAccessManager: ReturnType<typeof createSceneStreamAccessManagerMockedComponent>
  let mockSceneManager: ReturnType<typeof createSceneManagerMockedComponent>
  let mockPlaces: ReturnType<typeof createPlacesMockedComponent>
  let mockConfig: ReturnType<typeof createConfigMockedComponent>

  beforeEach(() => {
    const mockWorldPlace = createMockedWorldPlace({
      id: 'world-place-123',
      title: 'Test World Place',
      owner: '0xowner123',
      world_name: 'test-world.dcl.eth'
    })

    const validStreamAccess = {
      id: 'access-123',
      place_id: 'world-place-123',
      streaming_key: 'valid-stream-key',
      streaming_url: 'rtmp://test-url',
      ingress_id: 'test-ingress-id',
      created_at: Date.now(),
      active: true,
      streaming: false,
      streaming_start_time: 0,
      room_id: 'scene-test-realm:bafkreiscene123',
      expiration_time: String(Date.now() + 2 * 24 * 60 * 60 * 1000)
    }

    mockLivekit = createLivekitMockedComponent({
      getWorldSceneRoomName: jest.fn().mockReturnValue('world-prod-scene-room-test-world.dcl.eth-bafkreiscene123'),
      getSceneRoomName: jest.fn().mockReturnValue('scene-test-realm:bafkreiscene123'),
      createIngress: jest.fn().mockResolvedValue({
        url: 'rtmp://test-url',
        streamKey: 'test-stream-key',
        ingressId: 'test-ingress-id'
      }),
      generateCredentials: jest.fn().mockResolvedValue({
        url: 'wss://test-livekit-url',
        token: 'test-token'
      })
    })

    mockLogs = createLoggerMockedComponent()

    mockSceneStreamAccessManager = createSceneStreamAccessManagerMockedComponent({
      getLatestAccessByPlaceId: jest.fn().mockResolvedValue(null),
      getAccessByStreamingKey: jest.fn().mockResolvedValue(validStreamAccess)
    })

    mockSceneManager = createSceneManagerMockedComponent({
      isSceneOwnerOrAdmin: jest.fn().mockResolvedValue(true)
    })

    mockPlaces = createPlacesMockedComponent({
      getWorldScenePlace: jest.fn().mockResolvedValue(mockWorldPlace),
      getWorldByName: jest.fn().mockResolvedValue(mockWorldPlace)
    })

    mockConfig = createConfigMockedComponent({
      getString: jest.fn().mockResolvedValue('https://cast2.decentraland.org')
    })

    castComponent = createCastComponent({
      worlds: createWorldsMockedComponent(),
      denyList: createDenyListMockedComponent(),
      livekit: mockLivekit,
      logs: mockLogs,
      sceneStreamAccessManager: mockSceneStreamAccessManager,
      sceneManager: mockSceneManager,
      places: mockPlaces,
      config: mockConfig,
      sceneBanManager: createSceneBanManagerMockedComponent(),
      userModeration: createUserModerationMockedComponent()
    })
  })

  describe('and a legacy key has passed its four-day deadline', () => {
    beforeEach(() => {
      mockSceneStreamAccessManager.getAccessByStreamingKey.mockResolvedValueOnce({
        id: 'legacy',
        place_id: 'place',
        streaming_key: 'legacy-key',
        streaming_url: 'rtmp://test',
        ingress_id: 'ingress',
        active: true,
        streaming: false,
        streaming_start_time: 0,
        created_at: String(Date.now() - 5 * 24 * 60 * 60 * 1000),
        expiration_time: null,
        room_id: 'room'
      })
    })

    it('should reject before issuing credentials', async () => {
      await expect(castComponent.validateStreamerToken('legacy-key', 'streamer')).rejects.toThrow(
        ExpiredStreamingKeyError
      )
      expect(mockLivekit.generateCredentials).not.toHaveBeenCalled()
    })
  })

  describe('and the streaming key is valid', () => {
    it('should generate LiveKit credentials with the room id, publish permissions, and streamer role', async () => {
      await castComponent.validateStreamerToken('valid-stream-key', 'streamer-identity')

      expect(mockLivekit.generateCredentials).toHaveBeenCalledWith(
        expect.any(String),
        'scene-test-realm:bafkreiscene123',
        expect.objectContaining({
          canPublish: true,
          canSubscribe: true
        }),
        false,
        expect.objectContaining({
          role: 'streamer',
          displayName: 'streamer-identity'
        })
      )
    })

    it('should return the LiveKit credentials and room information', async () => {
      const result = await castComponent.validateStreamerToken('valid-stream-key', 'streamer-identity')

      expect(result.url).toBe('wss://test-livekit-url')
      expect(result.token).toBe('test-token')
      expect(result.roomId).toBe('scene-test-realm:bafkreiscene123')
      expect(result.identity).toMatch(/^stream:access-123:[0-9a-f-]+$/)
    })
  })

  describe('and the streaming key is invalid', () => {
    beforeEach(() => {
      mockSceneStreamAccessManager.getAccessByStreamingKey.mockResolvedValue(null)
    })

    it('should throw an InvalidStreamingKeyError', async () => {
      await expect(castComponent.validateStreamerToken('invalid-key', 'streamer-identity')).rejects.toThrow(
        InvalidStreamingKeyError
      )
    })
  })

  describe('and the stream access has no room_id', () => {
    beforeEach(() => {
      const streamAccessWithoutRoomId = {
        id: 'access-123',
        place_id: 'world-place-123',
        streaming_key: 'valid-stream-key',
        streaming_url: 'rtmp://test-url',
        ingress_id: 'test-ingress-id',
        created_at: Date.now(),
        active: true,
        streaming: false,
        streaming_start_time: 0,
        room_id: undefined,
        expiration_time: String(Date.now() + 2 * 24 * 60 * 60 * 1000)
      }

      mockSceneStreamAccessManager.getAccessByStreamingKey.mockResolvedValue(streamAccessWithoutRoomId)
    })

    it('should throw an InvalidStreamingKeyError', async () => {
      await expect(castComponent.validateStreamerToken('valid-stream-key', 'streamer-identity')).rejects.toThrow(
        InvalidStreamingKeyError
      )
    })
  })

  describe('and the streaming token has expired', () => {
    beforeEach(() => {
      const expiredStreamAccess = {
        id: 'access-123',
        place_id: 'world-place-123',
        streaming_key: 'expired-stream-key',
        streaming_url: 'rtmp://test-url',
        ingress_id: 'test-ingress-id',
        created_at: Date.now(),
        active: true,
        streaming: false,
        streaming_start_time: 0,
        room_id: 'scene-test-realm:bafkreiscene123',
        expiration_time: String(Date.now() - 1000)
      }

      mockSceneStreamAccessManager.getAccessByStreamingKey.mockResolvedValue(expiredStreamAccess)
    })

    it('should throw an ExpiredStreamingKeyError', async () => {
      await expect(castComponent.validateStreamerToken('expired-key', 'streamer-identity')).rejects.toThrow(
        ExpiredStreamingKeyError
      )
    })
  })
})
