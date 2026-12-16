import { InvalidRequestError, PlaceNotFoundError } from '../../src/types/errors'
import { ICacheStorageComponent } from '@dcl/core-commons'
import { createInMemoryCacheComponent } from '@dcl/memory-cache-component'
import { RoomType } from '@dcl/schemas'
import { ILoggerComponent } from '@well-known-components/interfaces'
import { createRoomMetadataSyncComponent } from '../../src/logic/room-metadata-sync'
import { IRoomMetadataSyncComponent } from '../../src/logic/room-metadata-sync/types'
import { ISceneBanManager } from '../../src/types'
import { ILivekitComponent } from '../../src/types/livekit.type'
import { IPlacesComponent, PlaceAttributes } from '../../src/types/places.type'
import { ISceneAdmins } from '../../src/types/scene.type'
import { ILandComponent } from '../../src/adapters/lands'
import { createLivekitMockedComponent } from '../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../mocks/logger-mock'
import { createSceneBanManagerMockedComponent } from '../mocks/scene-ban-manager-mock'
import { createMockedPlace, createPlacesMockedComponent } from '../mocks/places-mock'
import { createSceneAdminsMockedComponent } from '../mocks/scene-admins-mock'
import { createLandsMockedComponent } from '../mocks/lands-mock'

describe('RoomMetadataSyncComponent', () => {
  let component: IRoomMetadataSyncComponent
  let livekit: jest.Mocked<ILivekitComponent>
  let sceneBanManager: jest.Mocked<ISceneBanManager>
  let sceneAdmins: jest.Mocked<ISceneAdmins>
  let places: jest.Mocked<IPlacesComponent>
  let lands: jest.Mocked<ILandComponent>
  let cache: ICacheStorageComponent
  let logs: jest.Mocked<ILoggerComponent>
  let mockPlace: PlaceAttributes

  beforeEach(() => {
    livekit = createLivekitMockedComponent()
    sceneBanManager = createSceneBanManagerMockedComponent()
    sceneAdmins = createSceneAdminsMockedComponent()
    places = createPlacesMockedComponent()
    lands = createLandsMockedComponent()
    cache = createInMemoryCacheComponent()
    logs = createLoggerMockedComponent()
    mockPlace = createMockedPlace({ id: 'test-place-id' })

    component = createRoomMetadataSyncComponent({
      sceneBanManager,
      sceneAdmins,
      livekit,
      places,
      lands,
      cache,
      logs
    })
  })

  describe('when refreshing room metadata for a place', () => {
    describe('and there are bans and admins', () => {
      beforeEach(async () => {
        sceneBanManager.listBannedAddresses.mockResolvedValue(['0xban1', '0xban2'])
        sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
          admins: new Set(),
          extraAddresses: new Set(),
          addresses: new Set(['0xadmin1', '0xadmin2', '0xowner'])
        })
        livekit.updateRoomMetadata.mockResolvedValue(undefined)

        await component.refreshRoomMetadata(mockPlace, 'test-room-name')
      })

      it('should fetch banned addresses, admins, and land-lease holders in parallel', () => {
        expect(sceneBanManager.listBannedAddresses).toHaveBeenCalledWith('test-place-id')
        expect(sceneAdmins.getAdminsAndExtraAddresses).toHaveBeenCalledWith(mockPlace)
        expect(lands.getLeaseHoldersForParcels).toHaveBeenCalledWith(mockPlace.positions)
      })

      it('should write both keys to room metadata in a single call', () => {
        expect(livekit.updateRoomMetadata).toHaveBeenCalledTimes(1)
        const [roomName, payload] = livekit.updateRoomMetadata.mock.calls[0]
        expect(roomName).toBe('test-room-name')
        expect(payload.bannedAddresses).toEqual(['0xban1', '0xban2'])
        expect(new Set(payload.sceneAdmins as string[])).toEqual(new Set(['0xadmin1', '0xadmin2', '0xowner']))
      })
    })

    describe('and the place has lease holders', () => {
      beforeEach(async () => {
        mockPlace = createMockedPlace({ id: 'test-place-id', positions: ['10,20', '11,20'], world: false })
        sceneBanManager.listBannedAddresses.mockResolvedValue([])
        sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
          admins: new Set(),
          extraAddresses: new Set(),
          addresses: new Set(['0xadmin1'])
        })
        lands.getLeaseHoldersForParcels.mockResolvedValue(['0xlease1', '0xlease2'])
        livekit.updateRoomMetadata.mockResolvedValue(undefined)

        await component.refreshRoomMetadata(mockPlace, 'test-room-name')
      })

      it('should fold the lease holders into the sceneAdmins union', () => {
        const payload = livekit.updateRoomMetadata.mock.calls[0][1]
        expect(new Set(payload.sceneAdmins as string[])).toEqual(new Set(['0xadmin1', '0xlease1', '0xlease2']))
      })
    })

    describe('and the place is a world', () => {
      beforeEach(async () => {
        mockPlace = createMockedPlace({ id: 'test-place-id', world: true })
        sceneBanManager.listBannedAddresses.mockResolvedValue([])
        sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
          admins: new Set(),
          extraAddresses: new Set(),
          addresses: new Set()
        })
        livekit.updateRoomMetadata.mockResolvedValue(undefined)

        await component.refreshRoomMetadata(mockPlace, 'test-room-name')
      })

      it('should not query land-lease holders (lease only applies to Genesis City)', () => {
        expect(lands.getLeaseHoldersForParcels).not.toHaveBeenCalled()
      })
    })

    describe('and the place has no bans or admins', () => {
      beforeEach(async () => {
        sceneBanManager.listBannedAddresses.mockResolvedValue([])
        sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
          admins: new Set(),
          extraAddresses: new Set(),
          addresses: new Set()
        })
        livekit.updateRoomMetadata.mockResolvedValue(undefined)

        await component.refreshRoomMetadata(mockPlace, 'test-room-name')
      })

      it('should write empty arrays for both keys', () => {
        expect(livekit.updateRoomMetadata).toHaveBeenCalledWith('test-room-name', {
          bannedAddresses: [],
          sceneAdmins: []
        })
      })
    })

    describe('and a downstream lookup fails', () => {
      beforeEach(() => {
        sceneBanManager.listBannedAddresses.mockRejectedValue(new Error('boom'))
      })

      it('should swallow the error to avoid breaking the caller', async () => {
        await expect(component.refreshRoomMetadata(mockPlace, 'test-room-name')).resolves.not.toThrow()
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
      })
    })

    describe('and the LiveKit metadata write fails', () => {
      beforeEach(() => {
        sceneBanManager.listBannedAddresses.mockResolvedValue([])
        sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
          admins: new Set(),
          extraAddresses: new Set(),
          addresses: new Set()
        })
        livekit.updateRoomMetadata.mockRejectedValue(new Error('livekit unavailable'))
      })

      it('should not propagate the error', async () => {
        await expect(component.refreshRoomMetadata(mockPlace, 'test-room-name')).resolves.not.toThrow()
      })
    })
  })

  describe('when updating room metadata for a webhook room', () => {
    const mockRoom = { name: 'test-room' } as any

    beforeEach(() => {
      sceneBanManager.listBannedAddresses.mockResolvedValue(['0xban1'])
      sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
        admins: new Set(),
        extraAddresses: new Set(),
        addresses: new Set(['0xadmin1'])
      })
      livekit.updateRoomMetadata.mockResolvedValue(undefined)
    })

    describe('and the room is a scene room', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'scene-id',
          worldName: undefined,
          realmName: 'test-realm',
          roomType: RoomType.SCENE
        })
        places.getPlaceBySceneId.mockResolvedValue(mockPlace)

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should resolve the place by deployment identity', () => {
        expect(places.getPlaceBySceneId).toHaveBeenCalledWith('scene-id', undefined, undefined, {
          allowPreviousDeployment: true
        })
      })

      it('should refresh metadata for the resolved place', () => {
        expect(livekit.updateRoomMetadata).toHaveBeenCalledWith('test-room', {
          bannedAddresses: ['0xban1'],
          sceneAdmins: ['0xadmin1']
        })
      })
    })

    describe('and the room is a world scene room with sceneId', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'scene-id',
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlaceByEntityId.mockResolvedValue(mockPlace)

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should resolve the place via getWorldScenePlaceByEntityId', () => {
        expect(places.getWorldScenePlaceByEntityId).toHaveBeenCalledWith('test-world', 'scene-id', {
          allowPreviousDeployment: true
        })
      })

      it('should not resolve a Genesis place', () => {
        expect(places.getPlaceBySceneId).not.toHaveBeenCalled()
      })
    })

    describe('and the room is a legacy world room without sceneId', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: undefined,
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlace.mockResolvedValue(mockPlace)

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should fall back to getWorldScenePlace', () => {
        expect(places.getWorldScenePlace).toHaveBeenCalledWith('test-world')
        expect(places.getWorldScenePlaceByEntityId).not.toHaveBeenCalled()
        expect(places.getPlaceBySceneId).not.toHaveBeenCalled()
      })
    })

    describe('and a malformed scene room name parses without a sceneId', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: undefined,
          worldName: undefined,
          realmName: 'test-realm',
          roomType: RoomType.SCENE
        })

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should not perform any place lookup or metadata write', () => {
        expect(places.getPlaceByParcel).not.toHaveBeenCalled()
        expect(places.getPlaceBySceneId).not.toHaveBeenCalled()
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
      })
    })

    describe('and the room type is neither scene nor world', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: undefined,
          worldName: undefined,
          realmName: 'test-realm',
          roomType: RoomType.UNKNOWN
        })

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should not perform any place lookup or metadata write', () => {
        expect(places.getWorldScenePlace).not.toHaveBeenCalled()
        expect(places.getWorldScenePlace).not.toHaveBeenCalled()
        expect(places.getPlaceByParcel).not.toHaveBeenCalled()
        expect(places.getPlaceBySceneId).not.toHaveBeenCalled()
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
      })
    })

    describe('and the room belongs to a preview realm', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'b64-preview-scene',
          worldName: undefined,
          realmName: 'LocalPreview',
          roomType: RoomType.SCENE
        })

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should not attempt a place lookup, since a preview scene id resolves to no entity', () => {
        expect(places.getPlaceBySceneId).not.toHaveBeenCalled()
        expect(places.getPlaceByParcel).not.toHaveBeenCalled()
      })

      it('should not write room metadata', () => {
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
      })
    })

    describe('and the room belongs to a preview world realm', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'b64-preview-scene',
          worldName: 'preview',
          realmName: undefined,
          roomType: RoomType.WORLD
        })

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should not attempt a place lookup', () => {
        expect(places.getWorldScenePlaceByEntityId).not.toHaveBeenCalled()
        expect(places.getWorldScenePlace).not.toHaveBeenCalled()
      })

      it('should not write room metadata', () => {
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
      })
    })

    describe('and the place lookup fails', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'scene-id',
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlaceByEntityId.mockRejectedValue(new Error('Place not found'))

        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should swallow the error and not write metadata', () => {
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
      })
    })

    describe.each([
      ['ambiguous legacy', new InvalidRequestError('A parcel is required')],
      ['retired deployment', new PlaceNotFoundError('Scene is no longer active')]
    ])('and the room has an %s lookup failure', (_label, error) => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'old-scene',
          worldName: 'name.eth',
          realmName: 'name.eth',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlaceByEntityId.mockRejectedValue(error)
        await component.updateRoomMetadataForRoom(mockRoom)
        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should retain the cooldown and existing metadata without repeated errors', () => {
        expect(places.getWorldScenePlaceByEntityId).toHaveBeenCalledTimes(1)
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
        expect(logs.getLogger('room-metadata-sync').error).not.toHaveBeenCalled()
      })
    })

    describe('and the world admin list is incomplete', () => {
      beforeEach(() => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'scene-id',
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlaceByEntityId.mockResolvedValue(mockPlace)
        sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValueOnce({
          partial: true,
          admins: new Set(),
          extraAddresses: new Set(),
          addresses: new Set()
        })
      })

      it('should preserve the existing metadata and let the next webhook retry', async () => {
        await component.updateRoomMetadataForRoom(mockRoom)
        expect(livekit.updateRoomMetadata).not.toHaveBeenCalled()
        await component.updateRoomMetadataForRoom(mockRoom)
        expect(livekit.updateRoomMetadata).toHaveBeenCalledWith('test-room', {
          bannedAddresses: ['0xban1'],
          sceneAdmins: ['0xadmin1']
        })
      })
    })

    describe('and the place lookup fails followed by a successful retry', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'scene-id',
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlaceByEntityId
          .mockRejectedValueOnce(new Error('transient blip'))
          .mockResolvedValueOnce(mockPlace)

        await component.updateRoomMetadataForRoom(mockRoom)
        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should release the cooldown so the next webhook retries promptly', () => {
        expect(places.getWorldScenePlaceByEntityId).toHaveBeenCalledTimes(2)
        expect(livekit.updateRoomMetadata).toHaveBeenCalledTimes(1)
      })
    })

    describe('and the same room is refreshed twice in quick succession', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'scene-id',
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlaceByEntityId.mockResolvedValue(mockPlace)

        await component.updateRoomMetadataForRoom(mockRoom)
        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should only perform one place lookup and one metadata write (cooldown deduplicates)', () => {
        expect(places.getWorldScenePlaceByEntityId).toHaveBeenCalledTimes(1)
        expect(livekit.updateRoomMetadata).toHaveBeenCalledTimes(1)
      })
    })

    describe('and the cooldown entry has expired before the next refresh', () => {
      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockReturnValue({
          sceneId: 'scene-id',
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        })
        places.getWorldScenePlaceByEntityId.mockResolvedValue(mockPlace)

        await component.updateRoomMetadataForRoom(mockRoom)
        // Simulate the cache TTL expiring by clearing the cooldown entry
        // directly. Avoids relying on jest fake timers, which don't always
        // play well with lru-cache's internal scheduling.
        const keys = await cache.keys()
        for (const key of keys) {
          await cache.remove(key)
        }
        await component.updateRoomMetadataForRoom(mockRoom)
      })

      it('should refresh again', () => {
        expect(livekit.updateRoomMetadata).toHaveBeenCalledTimes(2)
      })
    })

    describe('and refreshes for different rooms run in parallel', () => {
      const otherRoom = { name: 'other-room' } as any

      beforeEach(async () => {
        livekit.getRoomMetadataFromRoomName.mockImplementation((roomName: string) => ({
          sceneId: 'scene-id',
          worldName: 'test-world',
          realmName: 'test-realm',
          roomType: RoomType.WORLD
        }))
        places.getWorldScenePlaceByEntityId.mockResolvedValue(mockPlace)

        await Promise.all([
          component.updateRoomMetadataForRoom(mockRoom),
          component.updateRoomMetadataForRoom(otherRoom)
        ])
      })

      it('should refresh both because the cooldown is per-room', () => {
        expect(livekit.updateRoomMetadata).toHaveBeenCalledTimes(2)
      })
    })
  })

  describe('when applying incremental ban updates', () => {
    describe('and addBan is called', () => {
      beforeEach(async () => {
        await component.addBan('test-room', '0xabc')
      })

      it('should append the address to the bannedAddresses metadata field without any DB or external fetches', () => {
        expect(livekit.appendToRoomMetadataArray).toHaveBeenCalledWith('test-room', 'bannedAddresses', '0xabc')
        expect(sceneBanManager.listBannedAddresses).not.toHaveBeenCalled()
        expect(sceneAdmins.getAdminsAndExtraAddresses).not.toHaveBeenCalled()
      })
    })

    describe('and the underlying LiveKit append fails', () => {
      beforeEach(() => {
        livekit.appendToRoomMetadataArray.mockRejectedValue(new Error('livekit unavailable'))
      })

      it('should swallow the error so the caller is not broken', async () => {
        await expect(component.addBan('test-room', '0xabc')).resolves.not.toThrow()
      })
    })

    describe('and removeBan is called', () => {
      beforeEach(async () => {
        await component.removeBan('test-room', '0xabc')
      })

      it('should remove the address from the bannedAddresses metadata field', () => {
        expect(livekit.removeFromRoomMetadataArray).toHaveBeenCalledWith('test-room', 'bannedAddresses', '0xabc')
        expect(sceneBanManager.listBannedAddresses).not.toHaveBeenCalled()
      })
    })

    describe('and the underlying LiveKit remove fails', () => {
      beforeEach(() => {
        livekit.removeFromRoomMetadataArray.mockRejectedValue(new Error('livekit unavailable'))
      })

      it('should swallow the error so the caller is not broken', async () => {
        await expect(component.removeBan('test-room', '0xabc')).resolves.not.toThrow()
      })
    })
  })

  describe('when applying incremental admin updates', () => {
    describe('and addAdmin is called', () => {
      beforeEach(async () => {
        await component.addAdmin('test-room', '0xadmin')
      })

      it('should append the address to the sceneAdmins metadata field without re-fetching admin sources', () => {
        expect(livekit.appendToRoomMetadataArray).toHaveBeenCalledWith('test-room', 'sceneAdmins', '0xadmin')
        expect(sceneAdmins.getAdminsAndExtraAddresses).not.toHaveBeenCalled()
        expect(sceneBanManager.listBannedAddresses).not.toHaveBeenCalled()
      })
    })

    describe('and the underlying LiveKit append fails for an admin', () => {
      beforeEach(() => {
        livekit.appendToRoomMetadataArray.mockRejectedValue(new Error('livekit unavailable'))
      })

      it('should swallow the error so the caller is not broken', async () => {
        await expect(component.addAdmin('test-room', '0xadmin')).resolves.not.toThrow()
      })
    })

    describe('and removeAdmin is called', () => {
      beforeEach(async () => {
        await component.removeAdmin('test-room', '0xadmin')
      })

      it('should remove the address from the sceneAdmins metadata field', () => {
        expect(livekit.removeFromRoomMetadataArray).toHaveBeenCalledWith('test-room', 'sceneAdmins', '0xadmin')
        expect(sceneAdmins.getAdminsAndExtraAddresses).not.toHaveBeenCalled()
      })
    })

    describe('and the underlying LiveKit remove fails', () => {
      beforeEach(() => {
        livekit.removeFromRoomMetadataArray.mockRejectedValue(new Error('livekit unavailable'))
      })

      it('should swallow the error so the caller is not broken', async () => {
        await expect(component.removeAdmin('test-room', '0xadmin')).resolves.not.toThrow()
      })
    })
  })
})
