import { createWorldsMockedComponent } from '../../mocks/worlds-mock'
import { createDenyListMockedComponent } from '../../mocks/denylist-mock'
import { createCastComponent } from '../../../src/logic/cast/cast'
import { ICastComponent } from '../../../src/logic/cast/types'
import { InvalidStreamingKeyError, ExpiredStreamingKeyError } from '../../../src/logic/cast/errors'
import { createLivekitMockedComponent } from '../../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../../mocks/logger-mock'
import { createSceneStreamAccessManagerMockedComponent } from '../../mocks/scene-stream-access-manager-mock'
import { createSceneManagerMockedComponent } from '../../mocks/scene-manager-mock'
import { createPlacesMockedComponent } from '../../mocks/places-mock'
import { createConfigMockedComponent } from '../../mocks/config-mock'
import { createSceneBanManagerMockedComponent } from '../../mocks/scene-ban-manager-mock'
import { createUserModerationMockedComponent } from '../../mocks/user-moderation-mock'

describe('when generating a presentation bot token', () => {
  let castComponent: ICastComponent
  let mockLivekit: ReturnType<typeof createLivekitMockedComponent>
  let mockLogs: ReturnType<typeof createLoggerMockedComponent>
  let mockSceneStreamAccessManager: ReturnType<typeof createSceneStreamAccessManagerMockedComponent>

  beforeEach(() => {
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
      generateCredentials: jest.fn().mockResolvedValue({
        url: 'wss://test-livekit-url',
        token: 'test-bot-token'
      })
    })

    mockLogs = createLoggerMockedComponent()

    mockSceneStreamAccessManager = createSceneStreamAccessManagerMockedComponent({
      getAccessByStreamingKey: jest.fn().mockResolvedValue(validStreamAccess)
    })

    castComponent = createCastComponent({
      worlds: createWorldsMockedComponent(),
      denyList: createDenyListMockedComponent(),
      livekit: mockLivekit,
      logs: mockLogs,
      sceneStreamAccessManager: mockSceneStreamAccessManager,
      sceneManager: createSceneManagerMockedComponent(),
      places: createPlacesMockedComponent(),
      config: createConfigMockedComponent(),
      sceneBanManager: createSceneBanManagerMockedComponent(),
      userModeration: createUserModerationMockedComponent()
    })
  })

  describe('and the streaming key is valid', () => {
    it('should generate LiveKit credentials that can publish and subscribe with the presentation role', async () => {
      await castComponent.generatePresentationBotToken('valid-stream-key')

      expect(mockLivekit.generateCredentials).toHaveBeenCalledWith(
        expect.stringMatching(/^presentation-bot:access-123:[0-9a-f-]+$/),
        'scene-test-realm:bafkreiscene123',
        expect.objectContaining({
          canPublish: true,
          canSubscribe: true
        }),
        false,
        expect.objectContaining({
          role: 'presentation'
        })
      )
    })

    it('should include the bot identity in the cast permissions array', async () => {
      await castComponent.generatePresentationBotToken('valid-stream-key')

      const callArgs = mockLivekit.generateCredentials.mock.calls[0]
      const botIdentity = callArgs[0]
      const permissions = callArgs[2]
      expect(permissions.cast).toEqual([botIdentity])
    })

    it('should allow the bot to update its own metadata', async () => {
      await castComponent.generatePresentationBotToken('valid-stream-key')

      const permissions = mockLivekit.generateCredentials.mock.calls[0][2]
      expect(permissions.canUpdateOwnMetadata).toBe(true)
    })

    it('should return the LiveKit url, token, and roomId', async () => {
      const result = await castComponent.generatePresentationBotToken('valid-stream-key')

      expect(result.url).toBe('wss://test-livekit-url')
      expect(result.token).toBe('test-bot-token')
      expect(result.roomId).toBe('scene-test-realm:bafkreiscene123')
    })
  })

  describe('and the streaming key is invalid', () => {
    beforeEach(() => {
      mockSceneStreamAccessManager.getAccessByStreamingKey.mockResolvedValue(null)
    })

    it('should throw an InvalidStreamingKeyError', async () => {
      await expect(castComponent.generatePresentationBotToken('invalid-key')).rejects.toThrow(InvalidStreamingKeyError)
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
      await expect(castComponent.generatePresentationBotToken('valid-stream-key')).rejects.toThrow(
        InvalidStreamingKeyError
      )
    })
  })

  describe('and the streaming key has expired', () => {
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
      await expect(castComponent.generatePresentationBotToken('expired-key')).rejects.toThrow(ExpiredStreamingKeyError)
    })
  })
})
