import { createWorldsMockedComponent } from '../../mocks/worlds-mock'
import { createDenyListMockedComponent } from '../../mocks/denylist-mock'
import { createCastComponent } from '../../../src/logic/cast/cast'
import { ICastComponent } from '../../../src/logic/cast/types'
import { NoActiveStreamError, ExpiredStreamAccessError } from '../../../src/logic/cast/errors'
import { ForbiddenError } from '../../../src/types/errors'
import { createLivekitMockedComponent } from '../../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../../mocks/logger-mock'
import { createSceneStreamAccessManagerMockedComponent } from '../../mocks/scene-stream-access-manager-mock'
import { createSceneManagerMockedComponent } from '../../mocks/scene-manager-mock'
import { createPlacesMockedComponent, createMockedPlace, createMockedWorldPlace } from '../../mocks/places-mock'
import { createConfigMockedComponent } from '../../mocks/config-mock'
import { createSceneBanManagerMockedComponent } from '../../mocks/scene-ban-manager-mock'
import { createUserModerationMockedComponent } from '../../mocks/user-moderation-mock'
import { makeBan } from '../user-moderation/utils'
import { PlaceAttributes } from '../../../src/types/places.type'

const WATCHER_ADDRESS = '0xwatcher00000000000000000000000000000abc'

describe('when generating watcher credentials by location', () => {
  let worlds: ReturnType<typeof createWorldsMockedComponent>
  let denyList: ReturnType<typeof createDenyListMockedComponent>
  let castComponent: ICastComponent
  let mockLivekit: ReturnType<typeof createLivekitMockedComponent>
  let mockLogs: ReturnType<typeof createLoggerMockedComponent>
  let mockSceneStreamAccessManager: ReturnType<typeof createSceneStreamAccessManagerMockedComponent>
  let mockSceneManager: ReturnType<typeof createSceneManagerMockedComponent>
  let mockPlaces: ReturnType<typeof createPlacesMockedComponent>
  let mockConfig: ReturnType<typeof createConfigMockedComponent>
  let mockSceneBanManager: ReturnType<typeof createSceneBanManagerMockedComponent>
  let mockUserModeration: ReturnType<typeof createUserModerationMockedComponent>
  let mockPlace: PlaceAttributes
  let mockWorldPlace: PlaceAttributes

  beforeEach(() => {
    mockPlace = createMockedPlace({
      id: 'place-123',
      title: 'Test Place',
      owner: '0xowner123',
      positions: ['10,20']
    })

    mockWorldPlace = createMockedWorldPlace({
      id: 'world-place-123',
      title: 'Test World Place',
      owner: '0xowner123',
      world_name: 'test-world.dcl.eth'
    })

    const validStreamAccess = {
      id: 'access-123',
      place_id: 'place-123',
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
      getLatestAccessByPlaceId: jest.fn().mockResolvedValue(validStreamAccess)
    })

    mockSceneManager = createSceneManagerMockedComponent({
      isSceneOwnerOrAdmin: jest.fn().mockResolvedValue(true)
    })

    mockPlaces = createPlacesMockedComponent({
      getWorldScenePlace: jest.fn().mockResolvedValue(mockWorldPlace),
      getPlaceByParcel: jest.fn().mockResolvedValue(mockPlace)
    })

    mockConfig = createConfigMockedComponent({
      getString: jest.fn().mockResolvedValue('https://cast2.decentraland.org')
    })

    mockSceneBanManager = createSceneBanManagerMockedComponent({
      isBanned: jest.fn().mockResolvedValue(false)
    })

    mockUserModeration = createUserModerationMockedComponent()

    worlds = createWorldsMockedComponent()
    denyList = createDenyListMockedComponent()
    castComponent = createCastComponent({
      worlds,
      denyList,
      livekit: mockLivekit,
      logs: mockLogs,
      sceneStreamAccessManager: mockSceneStreamAccessManager,
      sceneManager: mockSceneManager,
      places: mockPlaces,
      config: mockConfig,
      sceneBanManager: mockSceneBanManager,
      userModeration: mockUserModeration
    })
  })

  describe('and the location is a world name', () => {
    const worldLocation = 'test-world.dcl.eth'
    const identity = 'watcher-identity'

    beforeEach(() => {
      const worldStreamAccess = {
        id: 'access-123',
        place_id: 'world-place-123',
        streaming_key: 'valid-stream-key',
        streaming_url: 'rtmp://test-url',
        ingress_id: 'test-ingress-id',
        created_at: Date.now(),
        active: true,
        streaming: false,
        streaming_start_time: 0,
        room_id: 'world-room-id',
        expiration_time: String(Date.now() + 2 * 24 * 60 * 60 * 1000)
      }

      mockPlaces.getWorldScenePlace.mockResolvedValue(mockWorldPlace)
      mockSceneStreamAccessManager.getLatestAccessByPlaceId.mockResolvedValue(worldStreamAccess)
    })

    it('should reject private worlds before looking up a stream, even for the owner', async () => {
      worlds.isWorldPublic.mockResolvedValueOnce(false)
      await expect(
        castComponent.generateWatcherCredentialsByLocation(worldLocation, identity, '0xowner123')
      ).rejects.toThrow(ForbiddenError)
      expect(mockSceneStreamAccessManager.getLatestAccessByPlaceId).not.toHaveBeenCalled()
      expect(mockLivekit.generateCredentials).not.toHaveBeenCalled()
    })

    it('should reject denylisted wallets', async () => {
      denyList.isDenylisted.mockResolvedValueOnce(true)
      await expect(
        castComponent.generateWatcherCredentialsByLocation(worldLocation, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(ForbiddenError)
      expect(mockLivekit.generateCredentials).not.toHaveBeenCalled()
    })

    it('should look up the world by name and stream access by place id', async () => {
      await castComponent.generateWatcherCredentialsByLocation(worldLocation, identity, WATCHER_ADDRESS)

      expect(mockPlaces.getWorldScenePlace).toHaveBeenCalledWith(worldLocation, undefined)
      expect(mockPlaces.getPlaceByParcel).not.toHaveBeenCalled()
      expect(mockSceneStreamAccessManager.getLatestAccessByPlaceId).toHaveBeenCalledWith('world-place-123')
    })

    it('should return the place name', async () => {
      const result = await castComponent.generateWatcherCredentialsByLocation(worldLocation, identity, WATCHER_ADDRESS)

      expect(result.placeName).toBe('Test World Place')
    })
  })

  describe('and the location is a parcel', () => {
    const parcelLocation = '10,20'
    const identity = 'watcher-identity'

    beforeEach(() => {
      const parcelStreamAccess = {
        id: 'access-123',
        place_id: 'place-123',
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

      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
      mockSceneStreamAccessManager.getLatestAccessByPlaceId.mockResolvedValue(parcelStreamAccess)
    })

    it('should look up the place by parcel and stream access by place id', async () => {
      await castComponent.generateWatcherCredentialsByLocation(parcelLocation, identity, WATCHER_ADDRESS)

      expect(mockPlaces.getPlaceByParcel).toHaveBeenCalledWith(parcelLocation)
      expect(mockPlaces.getWorldScenePlace).not.toHaveBeenCalled()
      expect(mockSceneStreamAccessManager.getLatestAccessByPlaceId).toHaveBeenCalledWith('place-123')
    })

    it('should return the place name', async () => {
      const result = await castComponent.generateWatcherCredentialsByLocation(parcelLocation, identity, WATCHER_ADDRESS)

      expect(result.placeName).toBe('Test Place')
    })
  })

  describe('and there is no active stream for the location', () => {
    const location = '10,20'
    const identity = 'watcher-identity'

    beforeEach(() => {
      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
      mockSceneStreamAccessManager.getLatestAccessByPlaceId.mockResolvedValue(null)
    })

    it('should throw a NoActiveStreamError', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(NoActiveStreamError)
    })
  })

  describe('and the stream access has expired', () => {
    const location = '10,20'
    const identity = 'watcher-identity'

    beforeEach(() => {
      const expiredStreamAccess = {
        id: 'access-123',
        place_id: 'place-123',
        streaming_key: 'valid-stream-key',
        streaming_url: 'rtmp://test-url',
        ingress_id: 'test-ingress-id',
        created_at: Date.now(),
        active: true,
        streaming: false,
        streaming_start_time: 0,
        room_id: 'scene-test-realm:bafkreiscene123',
        expiration_time: String(Date.now() - 1000)
      }

      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
      mockSceneStreamAccessManager.getLatestAccessByPlaceId.mockResolvedValue(expiredStreamAccess)
    })

    it('should throw an ExpiredStreamAccessError', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(ExpiredStreamAccessError)
    })
  })

  describe('and the stream access is valid', () => {
    const location = '10,20'
    const identity = 'watcher-identity'

    beforeEach(() => {
      const validStreamAccess = {
        id: 'access-123',
        place_id: 'place-123',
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

      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
      mockSceneStreamAccessManager.getLatestAccessByPlaceId.mockResolvedValue(validStreamAccess)
    })

    it('should return the LiveKit credentials and room information', async () => {
      const result = await castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)

      expect(result.url).toBe('wss://test-livekit-url')
      expect(result.token).toBe('test-token')
      expect(result.isolated).toBe(true)
      expect(result.roomId).toBe('cast-view:place-123:access-123')
      expect(result.identity).toBe(WATCHER_ADDRESS)
    })

    it('should not let the watcher update its own metadata', async () => {
      await castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)

      const permissions = mockLivekit.generateCredentials.mock.calls[0][2]
      expect(permissions.canUpdateOwnMetadata).toBe(false)
    })

    it('should mint the credentials with watch-only permissions and the watcher role', async () => {
      await castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)

      expect(mockLivekit.generateCredentials).toHaveBeenCalledWith(
        expect.any(String),
        'cast-view:place-123:access-123',
        expect.objectContaining({
          canPublish: false,
          canPublishData: false,
          hidden: true,
          canSubscribe: true,
          cast: []
        }),
        false,
        expect.objectContaining({
          role: 'watcher',
          displayName: identity
        })
      )
    })
  })

  describe('and the identity contains special characters', () => {
    const location = '10,20'
    const specialIdentity = 'User With Spaces & Special Chars!'

    beforeEach(() => {
      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
    })

    it('should pass the identity through to the credential metadata', async () => {
      await castComponent.generateWatcherCredentialsByLocation(location, specialIdentity, WATCHER_ADDRESS)

      expect(mockLivekit.generateCredentials).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.any(Object),
        expect.any(Boolean),
        expect.objectContaining({
          displayName: specialIdentity
        })
      )
    })
  })

  describe('and the place has no title', () => {
    const worldLocation = 'unnamed-world.dcl.eth'
    const identity = 'watcher-identity'

    beforeEach(() => {
      const placeWithoutTitle = createMockedWorldPlace({
        id: 'place-no-title',
        title: null as unknown as string,
        owner: '0xowner123',
        world_name: 'unnamed-world.dcl.eth'
      })

      const streamAccess = {
        id: 'access-123',
        place_id: 'place-no-title',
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

      mockPlaces.getWorldScenePlace.mockResolvedValue(placeWithoutTitle)
      mockSceneStreamAccessManager.getLatestAccessByPlaceId.mockResolvedValue(streamAccess)
    })

    it('should use the world name as place name', async () => {
      const result = await castComponent.generateWatcherCredentialsByLocation(worldLocation, identity, WATCHER_ADDRESS)

      expect(result.placeName).toBe('unnamed-world.dcl.eth')
    })
  })

  describe('and the parcel place has no title', () => {
    const parcelLocation = '50,60'
    const identity = 'watcher-identity'

    beforeEach(() => {
      const placeWithoutTitle = createMockedPlace({
        id: 'place-no-title-parcel',
        title: null as unknown as string,
        owner: '0xowner123',
        positions: ['50,60']
      })

      const streamAccess = {
        id: 'access-123',
        place_id: 'place-no-title-parcel',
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

      mockPlaces.getPlaceByParcel.mockResolvedValue(placeWithoutTitle)
      mockSceneStreamAccessManager.getLatestAccessByPlaceId.mockResolvedValue(streamAccess)
    })

    it('should use the location as place name', async () => {
      const result = await castComponent.generateWatcherCredentialsByLocation(parcelLocation, identity, WATCHER_ADDRESS)

      expect(result.placeName).toBe('50,60')
    })
  })

  describe('and the watcher is banned from the scene', () => {
    const location = '10,20'
    const identity = 'watcher-identity'

    beforeEach(() => {
      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
      mockSceneBanManager.isBanned.mockResolvedValue(true)
    })

    it('should check the ban against the resolved place and the watcher address', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(ForbiddenError)

      expect(mockSceneBanManager.isBanned).toHaveBeenCalledWith('place-123', WATCHER_ADDRESS.toLowerCase())
    })

    it('should not issue any LiveKit credentials', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(ForbiddenError)

      expect(mockLivekit.generateCredentials).not.toHaveBeenCalled()
    })
  })

  describe('and the request carries a device id another wallet is banned on', () => {
    const location = '10,20'
    const identity = 'watcher-identity'

    beforeEach(() => {
      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
      mockUserModeration.getActiveBanForConnection.mockImplementation(async ({ deviceId }) =>
        deviceId === 'banned-device'
          ? { isBanned: true, ban: makeBan({ bannedAddress: '0xsomeone-else', bannedDeviceId: 'banned-device' }) }
          : { isBanned: false }
      )
    })

    it('should pass the request device id to the gate', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(
          location,
          identity,
          WATCHER_ADDRESS,
          undefined,
          'banned-device'
        )
      ).rejects.toThrow(ForbiddenError)

      expect(mockUserModeration.getActiveBanForConnection).toHaveBeenCalledWith({
        address: WATCHER_ADDRESS.toLowerCase(),
        deviceId: 'banned-device'
      })
    })

    it('should not issue any LiveKit credentials', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(
          location,
          identity,
          WATCHER_ADDRESS,
          undefined,
          'banned-device'
        )
      ).rejects.toThrow(ForbiddenError)

      expect(mockLivekit.generateCredentials).not.toHaveBeenCalled()
    })

    it('should still issue credentials when the request device is clean', async () => {
      const result = await castComponent.generateWatcherCredentialsByLocation(
        location,
        identity,
        WATCHER_ADDRESS,
        undefined,
        'clean-device'
      )

      expect(result.token).toBe('test-token')
    })
  })

  describe('and the watcher has an active platform ban', () => {
    const location = '10,20'
    const identity = 'watcher-identity'

    beforeEach(() => {
      mockPlaces.getPlaceByParcel.mockResolvedValue(mockPlace)
      mockUserModeration.getActiveBanForConnection.mockResolvedValue({
        isBanned: true,
        ban: makeBan({ bannedAddress: WATCHER_ADDRESS.toLowerCase() })
      })
    })

    it('should throw a ForbiddenError stating the user is platform-banned', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(new ForbiddenError('Access denied, platform-banned user'))
    })

    it('should check the ban against the lowercased watcher address', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(ForbiddenError)

      expect(mockUserModeration.getActiveBanForConnection).toHaveBeenCalledWith({
        address: WATCHER_ADDRESS.toLowerCase()
      })
    })

    it('should not issue any LiveKit credentials', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(ForbiddenError)

      expect(mockLivekit.generateCredentials).not.toHaveBeenCalled()
    })

    it('should reject without resolving the location, so an unresolvable place still rejects', async () => {
      await expect(
        castComponent.generateWatcherCredentialsByLocation(location, identity, WATCHER_ADDRESS)
      ).rejects.toThrow(ForbiddenError)

      expect(mockPlaces.getPlaceByParcel).not.toHaveBeenCalled()
    })
  })
})
