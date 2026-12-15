import { IAnalyticsComponent } from '@dcl/analytics-component'
import { Events, RoomType } from '@dcl/schemas'
import { IPublisherComponent } from '@dcl/sns-component'
import { ILoggerComponent } from '@well-known-components/interfaces'
import { createSceneBansComponent, ISceneBansComponent } from '../../src/logic/scene-bans'
import { ServiceUnavailableError } from '../../src/types/errors'
import { ISceneBanManager } from '../../src/types'
import { ILivekitComponent } from '../../src/types/livekit.type'
import { IPlacesComponent, PlaceAttributes } from '../../src/types/places.type'
import { ISceneManager, UserScenePermissions } from '../../src/types/scene-manager.type'
import { IRoomMetadataSyncComponent } from '../../src/logic/room-metadata-sync/types'
import { createLivekitMockedComponent } from '../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../mocks/logger-mock'
import { createSceneBanManagerMockedComponent } from '../mocks/scene-ban-manager-mock'
import { createMockedPlace, createMockedWorldPlace, createPlacesMockedComponent } from '../mocks/places-mock'
import { createSceneManagerMockedComponent } from '../mocks/scene-manager-mock'
import { createAnalyticsMockedComponent } from '../mocks/analytics-mocks'
import { AnalyticsEvent } from '../../src/types/analytics'
import { INamesComponent } from '../../src/types/names.type'
import { createNamesMockedComponent } from '../mocks/names-mock'
import { IsUserBannedParams } from '../../src/logic/scene-bans/types'
import { createPublisherMockedComponent } from '../mocks/publisher-mock'
import { createRoomMetadataSyncMockedComponent } from '../mocks/room-metadata-sync-mock'

describe('SceneBanComponent', () => {
  let sceneBanComponent: ISceneBansComponent
  let livekitMockedComponent: jest.Mocked<ILivekitComponent>
  let sceneManagerMockedComponent: jest.Mocked<ISceneManager>
  let sceneBanManagerMockedComponent: jest.Mocked<ISceneBanManager>
  let placesMockedComponent: jest.Mocked<IPlacesComponent>
  let logsMockedComponent: jest.Mocked<ILoggerComponent>
  let analyticsMockedComponent: jest.Mocked<IAnalyticsComponent>
  let namesMockedComponent: jest.Mocked<INamesComponent>
  let publisherMockedComponent: jest.Mocked<IPublisherComponent>
  let roomMetadataSyncMockedComponent: jest.Mocked<IRoomMetadataSyncComponent>

  let userScenePermissions: UserScenePermissions
  let mockPlace: PlaceAttributes
  let mockWorldPlace: PlaceAttributes

  beforeEach(async () => {
    livekitMockedComponent = createLivekitMockedComponent()
    sceneBanManagerMockedComponent = createSceneBanManagerMockedComponent()
    sceneManagerMockedComponent = createSceneManagerMockedComponent()
    placesMockedComponent = createPlacesMockedComponent()
    placesMockedComponent.getPlaceBySceneId.mockImplementation((_sceneId, worldName, parcel) =>
      worldName
        ? placesMockedComponent.getWorldScenePlace(worldName, parcel)
        : placesMockedComponent.getPlaceByParcel(parcel)
    )
    placesMockedComponent.resolveScenePlace.mockImplementation(async (sceneId, worldName, parcel) => ({
      sceneId,
      place: await placesMockedComponent.getPlaceBySceneId(sceneId, worldName, parcel)
    }))
    logsMockedComponent = createLoggerMockedComponent()
    analyticsMockedComponent = createAnalyticsMockedComponent()
    namesMockedComponent = createNamesMockedComponent()
    publisherMockedComponent = createPublisherMockedComponent()
    roomMetadataSyncMockedComponent = createRoomMetadataSyncMockedComponent()

    sceneBanComponent = createSceneBansComponent({
      sceneBanManager: sceneBanManagerMockedComponent,
      livekit: livekitMockedComponent,
      sceneManager: sceneManagerMockedComponent,
      places: placesMockedComponent,
      logs: logsMockedComponent,
      analytics: analyticsMockedComponent,
      names: namesMockedComponent,
      publisher: publisherMockedComponent,
      roomMetadataSync: roomMetadataSyncMockedComponent
    })

    userScenePermissions = {
      owner: false,
      admin: false,
      hasExtendedPermissions: false,
      hasLandLease: false
    }

    mockPlace = createMockedPlace()
    mockWorldPlace = createMockedWorldPlace()

    placesMockedComponent.getPlaceByParcel.mockResolvedValue(mockPlace)
    placesMockedComponent.getWorldScenePlace.mockResolvedValue(mockWorldPlace)
    placesMockedComponent.getWorldScenePlaceByEntityId.mockResolvedValue(mockWorldPlace)
    placesMockedComponent.getPlaceBySceneId.mockResolvedValue(mockPlace)
    placesMockedComponent.getWorldByName.mockResolvedValue(mockWorldPlace)

    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  describe('when adding a scene ban', () => {
    describe('when adding a ban for a regular scene', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        sceneBanManagerMockedComponent.addBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1234567890123456789012345678901234567890'
        ])
        livekitMockedComponent.getRoomName.mockReturnValue('scene-test-realm:test-scene')
        livekitMockedComponent.removeParticipant.mockResolvedValue(undefined)
        livekitMockedComponent.updateRoomMetadata.mockResolvedValue(undefined)

        await sceneBanComponent.addSceneBan(
          '0x1234567890123456789012345678901234567890',
          '0x0987654321098765432109876543210987654321',
          {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          }
        )
      })

      it('should add the ban to the database', async () => {
        expect(sceneBanManagerMockedComponent.addBan).toHaveBeenCalledWith({
          placeId: 'test-place-id',
          bannedAddress: '0x1234567890123456789012345678901234567890',
          bannedBy: '0x0987654321098765432109876543210987654321'
        })
      })

      it('should remove the participant from the livekit scene room', async () => {
        expect(livekitMockedComponent.getRoomName).toHaveBeenCalledWith('test-realm', {
          isWorld: false,
          sceneId: 'test-scene'
        })

        expect(livekitMockedComponent.removeParticipant).toHaveBeenCalledWith(
          'scene-test-realm:test-scene',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should incrementally append the banned address via roomMetadataSync', async () => {
        expect(roomMetadataSyncMockedComponent.addBan).toHaveBeenCalledWith(
          'scene-test-realm:test-scene',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should track the ban in analytics', async () => {
        expect(analyticsMockedComponent.fireEvent).toHaveBeenCalledWith(AnalyticsEvent.SCENE_BAN_ADDED, {
          place_id: 'test-place-id',
          banned_address: '0x1234567890123456789012345678901234567890',
          banned_by: '0x0987654321098765432109876543210987654321',
          banned_at: expect.any(Number),
          scene_id: 'test-scene',
          parcel: '-9,-9',
          realm_name: 'test-realm'
        })
      })

      it('should publish an event notifying the user has been banned from the scene', async () => {
        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          {
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_BANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockPlace.title
            }
          }
        ])
      })
    })

    describe('when adding a ban for a world', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        sceneBanManagerMockedComponent.addBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1234567890123456789012345678901234567890'
        ])
        livekitMockedComponent.getRoomName.mockReturnValue('world-test-world.dcl.eth')
        livekitMockedComponent.removeParticipant.mockResolvedValue(undefined)
        livekitMockedComponent.updateRoomMetadata.mockResolvedValue(undefined)

        await sceneBanComponent.addSceneBan(
          '0x1234567890123456789012345678901234567890',
          '0x0987654321098765432109876543210987654321',
          {
            sceneId: 'world-scene-entity-id',
            realmName: 'test-world.dcl.eth',
            parcel: undefined,
            isWorld: true
          }
        )
      })

      it('should remove the participant from the livekit room', async () => {
        expect(livekitMockedComponent.getRoomName).toHaveBeenCalledWith('test-world.dcl.eth', {
          isWorld: true,
          sceneId: 'world-scene-entity-id'
        })

        expect(livekitMockedComponent.removeParticipant).toHaveBeenCalledWith(
          'world-test-world.dcl.eth',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should incrementally append the banned address via roomMetadataSync', async () => {
        expect(roomMetadataSyncMockedComponent.addBan).toHaveBeenCalledWith(
          'world-test-world.dcl.eth',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should track the ban in analytics', async () => {
        expect(analyticsMockedComponent.fireEvent).toHaveBeenCalledWith(AnalyticsEvent.SCENE_BAN_ADDED, {
          place_id: 'test-place-id',
          banned_address: '0x1234567890123456789012345678901234567890',
          banned_by: '0x0987654321098765432109876543210987654321',
          banned_at: expect.any(Number),
          realm_name: 'test-world.dcl.eth',
          scene_id: 'world-scene-entity-id',
          parcel: undefined
        })
      })

      it('should publish an event notifying the user has been banned from the world', async () => {
        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          {
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_BANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockWorldPlace.title
            }
          }
        ])
      })
    })

    describe('when adding a ban by name', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        sceneBanManagerMockedComponent.addBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1234567890123456789012345678901234567890'
        ])
        livekitMockedComponent.getRoomName.mockReturnValue('scene-test-realm:test-scene')
        livekitMockedComponent.removeParticipant.mockResolvedValue(undefined)
        livekitMockedComponent.updateRoomMetadata.mockResolvedValue(undefined)
        namesMockedComponent.getNameOwner.mockResolvedValue('0x1234567890123456789012345678901234567890')

        await sceneBanComponent.addSceneBanByName('testuser', '0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false
        })
      })

      it('should resolve the name to address and add the ban to the database', async () => {
        expect(namesMockedComponent.getNameOwner).toHaveBeenCalledWith('testuser')
        expect(sceneBanManagerMockedComponent.addBan).toHaveBeenCalledWith({
          placeId: 'test-place-id',
          bannedAddress: '0x1234567890123456789012345678901234567890',
          bannedBy: '0x0987654321098765432109876543210987654321'
        })
      })

      it('should remove the participant from the livekit scene room', async () => {
        expect(livekitMockedComponent.getRoomName).toHaveBeenCalledWith('test-realm', {
          isWorld: false,
          sceneId: 'test-scene'
        })

        expect(livekitMockedComponent.removeParticipant).toHaveBeenCalledWith(
          'scene-test-realm:test-scene',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should incrementally append the banned address via roomMetadataSync', async () => {
        expect(roomMetadataSyncMockedComponent.addBan).toHaveBeenCalledWith(
          'scene-test-realm:test-scene',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should track the ban in analytics', async () => {
        expect(analyticsMockedComponent.fireEvent).toHaveBeenCalledWith(AnalyticsEvent.SCENE_BAN_ADDED, {
          place_id: 'test-place-id',
          banned_address: '0x1234567890123456789012345678901234567890',
          banned_by: '0x0987654321098765432109876543210987654321',
          banned_at: expect.any(Number),
          scene_id: 'test-scene',
          parcel: '-9,-9',
          realm_name: 'test-realm'
        })
      })

      it('should publish an event notifying the user has been banned from the scene', async () => {
        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          {
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_BANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockPlace.title
            }
          }
        ])
      })
    })

    describe('when name lookup fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        namesMockedComponent.getNameOwner.mockResolvedValue(null)
      })

      it('should throw NotFoundError when name owner cannot be found', async () => {
        await expect(
          sceneBanComponent.addSceneBanByName('nonexistentuser', '0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('Could not find the owner of the name nonexistentuser')
      })
    })

    describe('when LiveKit removal fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        livekitMockedComponent.getRoomName.mockReturnValue('scene-test-realm:test-scene')
        livekitMockedComponent.removeParticipant.mockRejectedValue(new Error('LiveKit connection failed'))
      })

      it('should ignore the LiveKit error and ban the user in the database', async () => {
        await expect(
          sceneBanComponent.addSceneBan(
            '0x1234567890123456789012345678901234567890',
            '0x0987654321098765432109876543210987654321',
            {
              sceneId: 'test-scene',
              realmName: 'test-realm',
              parcel: '-9,-9',
              isWorld: false
            }
          )
        ).resolves.not.toThrow()

        expect(sceneBanManagerMockedComponent.addBan).toHaveBeenCalledWith({
          placeId: 'test-place-id',
          bannedAddress: '0x1234567890123456789012345678901234567890',
          bannedBy: '0x0987654321098765432109876543210987654321'
        })
      })
    })

    describe('when adding the ban to the database fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        livekitMockedComponent.removeParticipant.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.addBan.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(
          sceneBanComponent.addSceneBan(
            '0x1234567890123456789012345678901234567890',
            '0x0987654321098765432109876543210987654321',
            {
              sceneId: 'test-scene',
              realmName: 'test-realm',
              parcel: '-9,-9',
              isWorld: false
            }
          )
        ).rejects.toThrow('Database error')
      })
    })

    describe('when user lacks permission to ban', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(false)
      })

      it('should throw UnauthorizedError', async () => {
        await expect(
          sceneBanComponent.addSceneBan(
            '0x1234567890123456789012345678901234567890',
            '0x0987654321098765432109876543210987654321',
            {
              sceneId: 'test-scene',
              realmName: 'test-realm',
              parcel: '-9,-9',
              isWorld: false
            }
          )
        ).rejects.toThrow('You do not have permission to ban users from this place')
      })
    })

    describe('when trying to ban a protected user', () => {
      describe('and user is owner', () => {
        beforeEach(() => {
          userScenePermissions.owner = true
          sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
          sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        })

        it('should throw InvalidRequestError', async () => {
          await expect(
            sceneBanComponent.addSceneBan(
              '0x1234567890123456789012345678901234567890',
              '0x0987654321098765432109876543210987654321',
              {
                sceneId: 'test-scene',
                realmName: 'test-realm',
                parcel: '-9,-9',
                isWorld: false
              }
            )
          ).rejects.toThrow('Cannot ban this address')
        })
      })

      describe('and user is admin', () => {
        beforeEach(() => {
          userScenePermissions.admin = true
          sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
          sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        })

        it('should throw InvalidRequestError', async () => {
          await expect(
            sceneBanComponent.addSceneBan(
              '0x1234567890123456789012345678901234567890',
              '0x0987654321098765432109876543210987654321',
              {
                sceneId: 'test-scene',
                realmName: 'test-realm',
                parcel: '-9,-9',
                isWorld: false
              }
            )
          ).rejects.toThrow('Cannot ban this address')
        })
      })

      describe('and user has extended permissions', () => {
        beforeEach(() => {
          userScenePermissions.hasExtendedPermissions = true
          sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
          sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        })

        it('should throw InvalidRequestError', async () => {
          await expect(
            sceneBanComponent.addSceneBan(
              '0x1234567890123456789012345678901234567890',
              '0x0987654321098765432109876543210987654321',
              {
                sceneId: 'test-scene',
                realmName: 'test-realm',
                parcel: '-9,-9',
                isWorld: false
              }
            )
          ).rejects.toThrow('Cannot ban this address')
        })
      })
    })

    describe('when publishing the scene ban event fails', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        sceneBanManagerMockedComponent.addBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1234567890123456789012345678901234567890'
        ])
        livekitMockedComponent.getRoomName.mockReturnValue('scene-test-realm:test-scene')
        livekitMockedComponent.removeParticipant.mockResolvedValue(undefined)
        livekitMockedComponent.updateRoomMetadata.mockResolvedValue(undefined)
        publisherMockedComponent.publishMessages.mockRejectedValue(new Error('Failed to publish scene ban event'))
      })

      it('should not throw when publisher fails and should attempt to publish the event', async () => {
        await expect(
          sceneBanComponent.addSceneBan(
            '0x1234567890123456789012345678901234567890',
            '0x0987654321098765432109876543210987654321',
            {
              sceneId: 'test-scene',
              realmName: 'test-realm',
              parcel: '-9,-9',
              isWorld: false
            }
          )
        ).resolves.not.toThrow()

        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          expect.objectContaining({
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_BANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockPlace.title
            }
          })
        ])
      })
    })
  })

  describe('when removing a scene ban', () => {
    describe('when removing a ban for a regular scene', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.removeBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([])
        livekitMockedComponent.getRoomName.mockReturnValue('scene-test-realm:test-scene')
        livekitMockedComponent.updateRoomMetadata.mockResolvedValue(undefined)

        await sceneBanComponent.removeSceneBan(
          '0x1234567890123456789012345678901234567890',
          '0x0987654321098765432109876543210987654321',
          {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          }
        )
      })

      it('should remove the ban from the database', async () => {
        expect(sceneBanManagerMockedComponent.removeBan).toHaveBeenCalledWith(
          'test-place-id',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should incrementally remove the banned address via roomMetadataSync', async () => {
        expect(roomMetadataSyncMockedComponent.removeBan).toHaveBeenCalledWith(
          'scene-test-realm:test-scene',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should track the unban in analytics', async () => {
        expect(analyticsMockedComponent.fireEvent).toHaveBeenCalledWith(AnalyticsEvent.SCENE_BAN_REMOVED, {
          place_id: 'test-place-id',
          banned_address: '0x1234567890123456789012345678901234567890',
          unbanned_by: '0x0987654321098765432109876543210987654321',
          unbanned_at: expect.any(Number),
          scene_id: 'test-scene',
          parcel: '-9,-9',
          realm_name: 'test-realm'
        })
      })

      it('should publish an event notifying the user has been unbanned from the scene', async () => {
        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          {
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_UNBANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockPlace.title
            }
          }
        ])
      })
    })

    describe('when removing a ban for a world', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.removeBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([])
        livekitMockedComponent.getRoomName.mockReturnValue('world-test-world.dcl.eth')
        livekitMockedComponent.updateRoomMetadata.mockResolvedValue(undefined)

        await sceneBanComponent.removeSceneBan(
          '0x1234567890123456789012345678901234567890',
          '0x0987654321098765432109876543210987654321',
          {
            sceneId: 'world-scene-entity-id',
            realmName: 'test-world.dcl.eth',
            parcel: undefined,
            isWorld: true
          }
        )
      })

      it('should remove the ban from the database', async () => {
        expect(sceneBanManagerMockedComponent.removeBan).toHaveBeenCalledWith(
          'test-place-id',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should incrementally remove the banned address via roomMetadataSync', async () => {
        expect(roomMetadataSyncMockedComponent.removeBan).toHaveBeenCalledWith(
          'world-test-world.dcl.eth',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should track the unban in analytics', async () => {
        expect(analyticsMockedComponent.fireEvent).toHaveBeenCalledWith(AnalyticsEvent.SCENE_BAN_REMOVED, {
          place_id: 'test-place-id',
          banned_address: '0x1234567890123456789012345678901234567890',
          unbanned_by: '0x0987654321098765432109876543210987654321',
          unbanned_at: expect.any(Number),
          realm_name: 'test-world.dcl.eth',
          scene_id: 'world-scene-entity-id',
          parcel: undefined
        })
      })

      it('should publish an event notifying the user has been unbanned from the world', async () => {
        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          {
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_UNBANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockWorldPlace.title
            }
          }
        ])
      })
    })

    describe('when removing a ban by name', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.removeBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([])
        livekitMockedComponent.getRoomName.mockReturnValue('scene-test-realm:test-scene')
        livekitMockedComponent.updateRoomMetadata.mockResolvedValue(undefined)
        namesMockedComponent.getNameOwner.mockResolvedValue('0x1234567890123456789012345678901234567890')

        await sceneBanComponent.removeSceneBanByName('testuser', '0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false
        })
      })

      it('should resolve the name to address and remove the ban from the database', async () => {
        expect(namesMockedComponent.getNameOwner).toHaveBeenCalledWith('testuser')
        expect(sceneBanManagerMockedComponent.removeBan).toHaveBeenCalledWith(
          'test-place-id',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should incrementally remove the banned address via roomMetadataSync', async () => {
        expect(roomMetadataSyncMockedComponent.removeBan).toHaveBeenCalledWith(
          'scene-test-realm:test-scene',
          '0x1234567890123456789012345678901234567890'
        )
      })

      it('should track the unban in analytics', async () => {
        expect(analyticsMockedComponent.fireEvent).toHaveBeenCalledWith(AnalyticsEvent.SCENE_BAN_REMOVED, {
          place_id: 'test-place-id',
          banned_address: '0x1234567890123456789012345678901234567890',
          unbanned_by: '0x0987654321098765432109876543210987654321',
          unbanned_at: expect.any(Number),
          scene_id: 'test-scene',
          parcel: '-9,-9',
          realm_name: 'test-realm'
        })
      })

      it('should publish an event notifying the user has been unbanned from the scene', async () => {
        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          {
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_UNBANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockPlace.title
            }
          }
        ])
      })
    })

    describe('when name lookup fails during unban', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        namesMockedComponent.getNameOwner.mockResolvedValue(null)
      })

      it('should throw NotFoundError when name owner cannot be found', async () => {
        await expect(
          sceneBanComponent.removeSceneBanByName('nonexistentuser', '0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('Could not find the owner of the name nonexistentuser')
      })
    })

    describe('when removing the ban from the database fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.removeBan.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(
          sceneBanComponent.removeSceneBan(
            '0x1234567890123456789012345678901234567890',
            '0x0987654321098765432109876543210987654321',
            {
              sceneId: 'test-scene',
              realmName: 'test-realm',
              parcel: '-9,-9',
              isWorld: false
            }
          )
        ).rejects.toThrow('Database error')
      })
    })

    describe('when user lacks permission to unban', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(false)
      })

      it('should throw UnauthorizedError', async () => {
        await expect(
          sceneBanComponent.removeSceneBan(
            '0x1234567890123456789012345678901234567890',
            '0x0987654321098765432109876543210987654321',
            {
              sceneId: 'test-scene',
              realmName: 'test-realm',
              parcel: '-9,-9',
              isWorld: false
            }
          )
        ).rejects.toThrow('You do not have permission to unban users from this place')
      })
    })

    describe('when publishing the scene unban event fails', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
        sceneBanManagerMockedComponent.addBan.mockResolvedValue(undefined)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1234567890123456789012345678901234567890'
        ])
        livekitMockedComponent.getRoomName.mockReturnValue('scene-test-realm:test-scene')
        livekitMockedComponent.removeParticipant.mockResolvedValue(undefined)
        publisherMockedComponent.publishMessages.mockRejectedValue(new Error('Failed to publish scene ban event'))
      })

      it('should not throw to avoid breaking flow', async () => {
        await expect(
          sceneBanComponent.addSceneBan(
            '0x1234567890123456789012345678901234567890',
            '0x0987654321098765432109876543210987654321',
            {
              sceneId: 'test-scene',
              realmName: 'test-realm',
              parcel: '-9,-9',
              isWorld: false
            }
          )
        ).resolves.not.toThrow()

        jest.runAllTimers()

        expect(publisherMockedComponent.publishMessages).toHaveBeenCalledWith([
          expect.objectContaining({
            type: Events.Type.COMMS,
            subType: Events.SubType.Comms.USER_BANNED_FROM_SCENE,
            key: expect.any(String),
            timestamp: expect.any(Number),
            metadata: {
              userAddress: '0x1234567890123456789012345678901234567890',
              placeTitle: mockPlace.title
            }
          })
        ])
      })
    })
  })

  describe('when listing scene bans', () => {
    describe('when listing bans for a regular scene', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111',
          '0x2222222222222222222222222222222222222222'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(2)
        namesMockedComponent.getNamesFromAddresses.mockResolvedValue({
          '0x1111111111111111111111111111111111111111': 'User One',
          '0x2222222222222222222222222222222222222222': 'User Two'
        })
      })

      it('should call the scene manager to check permissions', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneManagerMockedComponent.isSceneOwnerOrAdmin).toHaveBeenCalledWith(
          mockPlace,
          '0x0987654321098765432109876543210987654321',
          { shortCache: true }
        )
      })

      it('should call the scene ban manager to list bans with pagination', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of bans with total count', async () => {
        const result = await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          bans: [
            {
              bannedAddress: '0x1111111111111111111111111111111111111111',
              name: 'User One'
            },
            {
              bannedAddress: '0x2222222222222222222222222222222222222222',
              name: 'User Two'
            }
          ],
          total: 2
        })
      })
    })

    describe('when listing bans for a world', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(1)
        namesMockedComponent.getNamesFromAddresses.mockResolvedValue({
          '0x1111111111111111111111111111111111111111': 'User One'
        })
      })

      it('should call the places component to get world place', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(placesMockedComponent.getWorldScenePlace).toHaveBeenCalledWith('test-world.dcl.eth', '1,2')
      })

      it('should call the scene ban manager to list bans with pagination', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of bans with total count', async () => {
        const result = await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          bans: [
            {
              bannedAddress: '0x1111111111111111111111111111111111111111',
              name: 'User One'
            }
          ],
          total: 1
        })
      })
    })

    describe('when listing bans with no results', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(0)
        namesMockedComponent.getNamesFromAddresses.mockResolvedValue({})
      })

      it('should return an empty result with total count', async () => {
        const result = await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          bans: [],
          total: 0
        })
      })
    })

    describe('when user lacks permission to list bans', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(false)
      })

      it('should throw UnauthorizedError', async () => {
        await expect(
          sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('User does not have permission to list scene bans')
      })
    })

    describe('when listing bans from the database fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(
          sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('Database error')
      })
    })
  })

  describe('when listing scene banned addresses', () => {
    describe('when listing banned addresses for a regular scene', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111',
          '0x2222222222222222222222222222222222222222'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(2)
      })

      it('should call the scene manager to check permissions', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneManagerMockedComponent.isSceneOwnerOrAdmin).toHaveBeenCalledWith(
          mockPlace,
          '0x0987654321098765432109876543210987654321',
          { shortCache: true }
        )
      })

      it('should call the scene ban manager to list banned addresses with pagination', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of banned addresses with total count', async () => {
        const result = await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          addresses: ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222'],
          total: 2
        })
      })
    })

    describe('when listing banned addresses for a world', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(1)
      })

      it('should call the places component to get world place', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(placesMockedComponent.getWorldScenePlace).toHaveBeenCalledWith('test-world.dcl.eth', '1,2')
      })

      it('should call the scene ban manager to list banned addresses with pagination', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of banned addresses with total count', async () => {
        const result = await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          addresses: ['0x1111111111111111111111111111111111111111'],
          total: 1
        })
      })
    })

    describe('when listing banned addresses with no results', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(0)
      })

      it('should return an empty result with total count', async () => {
        const result = await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          addresses: [],
          total: 0
        })
      })
    })

    describe('when user lacks permission to list banned addresses', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(false)
      })

      it('should throw UnauthorizedError', async () => {
        await expect(
          sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('User does not have permission to list scene bans')
      })
    })

    describe('when listing banned addresses from the database fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(
          sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('Database error')
      })
    })
  })

  describe('when listing scene bans', () => {
    describe('when listing bans for a regular scene', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111',
          '0x2222222222222222222222222222222222222222'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(2)
        namesMockedComponent.getNamesFromAddresses.mockResolvedValue({
          '0x1111111111111111111111111111111111111111': 'User One',
          '0x2222222222222222222222222222222222222222': 'User Two'
        })
      })

      it('should call the scene manager to check permissions', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneManagerMockedComponent.isSceneOwnerOrAdmin).toHaveBeenCalledWith(
          mockPlace,
          '0x0987654321098765432109876543210987654321',
          { shortCache: true }
        )
      })

      it('should call the scene ban manager to list bans with pagination', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of bans with total count', async () => {
        const result = await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          bans: [
            {
              bannedAddress: '0x1111111111111111111111111111111111111111',
              name: 'User One'
            },
            {
              bannedAddress: '0x2222222222222222222222222222222222222222',
              name: 'User Two'
            }
          ],
          total: 2
        })
      })
    })

    describe('when listing bans for a world', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(1)
        namesMockedComponent.getNamesFromAddresses.mockResolvedValue({
          '0x1111111111111111111111111111111111111111': 'User One'
        })
      })

      it('should call the places component to get world place', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(placesMockedComponent.getWorldScenePlace).toHaveBeenCalledWith('test-world.dcl.eth', '1,2')
      })

      it('should call the scene ban manager to list bans with pagination', async () => {
        await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of bans with total count', async () => {
        const result = await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          bans: [
            {
              bannedAddress: '0x1111111111111111111111111111111111111111',
              name: 'User One'
            }
          ],
          total: 1
        })
      })
    })

    describe('when listing bans with no results', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(0)
        namesMockedComponent.getNamesFromAddresses.mockResolvedValue({})
      })

      it('should return an empty result with total count', async () => {
        const result = await sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          bans: [],
          total: 0
        })
      })
    })

    describe('when user lacks permission to list bans', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(false)
      })

      it('should throw UnauthorizedError', async () => {
        await expect(
          sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('User does not have permission to list scene bans')
      })
    })

    describe('when listing bans from the database fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(
          sceneBanComponent.listSceneBans('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('Database error')
      })
    })
  })

  describe('when listing scene banned addresses', () => {
    describe('when listing banned addresses for a regular scene', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111',
          '0x2222222222222222222222222222222222222222'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(2)
      })

      it('should call the scene manager to check permissions', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneManagerMockedComponent.isSceneOwnerOrAdmin).toHaveBeenCalledWith(
          mockPlace,
          '0x0987654321098765432109876543210987654321',
          { shortCache: true }
        )
      })

      it('should call the scene ban manager to list banned addresses with pagination', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of banned addresses with total count', async () => {
        const result = await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          addresses: ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222'],
          total: 2
        })
      })
    })

    describe('when listing banned addresses for a world', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([
          '0x1111111111111111111111111111111111111111'
        ])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(1)
      })

      it('should call the places component to get world place', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(placesMockedComponent.getWorldScenePlace).toHaveBeenCalledWith('test-world.dcl.eth', '1,2')
      })

      it('should call the scene ban manager to list banned addresses with pagination', async () => {
        await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(sceneBanManagerMockedComponent.listBannedAddresses).toHaveBeenCalledWith('test-place-id', {
          limit: 20,
          offset: 0
        })
      })

      it('should return the list of banned addresses with total count', async () => {
        const result = await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: undefined,
          realmName: 'test-world.dcl.eth',
          parcel: '1,2',
          isWorld: true,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          addresses: ['0x1111111111111111111111111111111111111111'],
          total: 1
        })
      })
    })

    describe('when listing banned addresses with no results', () => {
      beforeEach(async () => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockResolvedValue([])
        sceneBanManagerMockedComponent.countBannedAddresses.mockResolvedValue(0)
      })

      it('should return an empty result with total count', async () => {
        const result = await sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false,
          page: 1,
          limit: 20
        })

        expect(result).toEqual({
          addresses: [],
          total: 0
        })
      })
    })

    describe('when user lacks permission to list banned addresses', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(false)
      })

      it('should throw UnauthorizedError', async () => {
        await expect(
          sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('User does not have permission to list scene bans')
      })
    })

    describe('when listing banned addresses from the database fails', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
        sceneBanManagerMockedComponent.listBannedAddresses.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(
          sceneBanComponent.listSceneBannedAddresses('0x0987654321098765432109876543210987654321', {
            sceneId: 'test-scene',
            realmName: 'test-realm',
            parcel: '-9,-9',
            isWorld: false
          })
        ).rejects.toThrow('Database error')
      })
    })
  })

  describe('when checking if a user is banned', () => {
    const testAddress = '0x1234567890123456789012345678901234567890'
    let params: IsUserBannedParams

    describe('for a regular scene', () => {
      beforeEach(() => {
        params = {
          sceneId: 'test-scene',
          realmName: 'test-realm',
          parcel: '-9,-9',
          isWorld: false
        }
        sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
      })

      describe('and the place lookup fails', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceBySceneId.mockRejectedValue(new Error('Place not found'))
        })

        it('should propagate the error', async () => {
          await expect(sceneBanComponent.isUserBanned(testAddress, params)).rejects.toThrow('Place not found')
        })
      })

      describe('and the place lookup succeeds', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceBySceneId.mockResolvedValue(mockPlace)
        })

        describe('and the user is banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
          })

          it('should bind the scene id and parcel, check ban status, and return true', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)

            expect(placesMockedComponent.getPlaceBySceneId).toHaveBeenCalledWith('test-scene', undefined, '-9,-9')
            expect(sceneBanManagerMockedComponent.isBanned).toHaveBeenCalledWith('test-place-id', testAddress)
            expect(result).toBe(true)
          })
        })

        describe('and the user is not banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(false)
          })

          it('should return false', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)

            expect(result).toBe(false)
          })
        })
      })
    })

    describe('for a world', () => {
      beforeEach(() => {
        params = {
          sceneId: undefined,
          realmName: 'world-realm',
          parcel: '0,0',
          isWorld: true
        }
        sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
      })

      describe('and the world place lookup fails', () => {
        beforeEach(() => {
          placesMockedComponent.getWorldScenePlace.mockRejectedValue(new Error('World not found'))
        })

        it('should propagate the error', async () => {
          await expect(sceneBanComponent.isUserBanned(testAddress, params)).rejects.toThrow('World not found')
        })
      })

      describe('and the world place lookup succeeds', () => {
        beforeEach(() => {
          placesMockedComponent.getWorldScenePlace.mockResolvedValue(mockWorldPlace)
        })

        describe('and the user is banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
          })

          it('should get place by world name and parcel, check ban status, and return true', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)

            expect(placesMockedComponent.getWorldScenePlace).toHaveBeenCalledWith('world-realm', '0,0')
            expect(sceneBanManagerMockedComponent.isBanned).toHaveBeenCalledWith('test-place-id', testAddress)
            expect(result).toBe(true)
          })
        })

        describe('and the user is not banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(false)
          })

          it('should return false', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)
            expect(result).toBe(false)
          })
        })
      })
    })

    describe('for a world with sceneId (no parcel)', () => {
      beforeEach(() => {
        params = {
          sceneId: 'world-scene-entity-id',
          realmName: 'world-realm',
          parcel: undefined,
          isWorld: true
        }
        sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
      })

      describe('and the place lookup by sceneId fails', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceBySceneId.mockRejectedValue(new Error('World scene not found'))
        })

        it('should propagate the error', async () => {
          await expect(sceneBanComponent.isUserBanned(testAddress, params)).rejects.toThrow('World scene not found')
        })
      })

      describe('and the place lookup by sceneId succeeds', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceBySceneId.mockResolvedValue(mockWorldPlace)
        })

        describe('and the user is banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
          })

          it('should resolve the place by sceneId and world name, check ban status, and return true', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)

            expect(placesMockedComponent.getPlaceBySceneId).toHaveBeenCalledWith('world-scene-entity-id', 'world-realm')
            expect(sceneBanManagerMockedComponent.isBanned).toHaveBeenCalledWith('test-place-id', testAddress)
            expect(result).toBe(true)
          })
        })

        describe('and the user is not banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(false)
          })

          it('should return false', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)
            expect(result).toBe(false)
          })
        })
      })
    })

    describe('and the database check fails', () => {
      beforeEach(() => {
        params = {
          sceneId: undefined,
          realmName: 'world-realm',
          parcel: '0,0',
          isWorld: true
        }
        placesMockedComponent.getWorldScenePlace.mockResolvedValue(mockWorldPlace)
        sceneBanManagerMockedComponent.isBanned.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(sceneBanComponent.isUserBanned(testAddress, params)).rejects.toThrow('Database error')
      })
    })

    describe('for a scene with parcel only (no isWorld flag)', () => {
      beforeEach(() => {
        params = {
          sceneId: undefined,
          realmName: 'test-realm',
          parcel: '-10,-10',
          isWorld: undefined
        }
        sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
      })

      describe('and the place lookup fails', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceByParcel.mockRejectedValue(new Error('Place not found'))
        })

        it('should propagate the error', async () => {
          await expect(sceneBanComponent.isUserBanned(testAddress, params)).rejects.toThrow('Place not found')
        })
      })

      describe('and the place lookup succeeds', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceByParcel.mockResolvedValue(mockPlace)
        })

        describe('and the user is banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
          })

          it('should get place by parcel, check ban status, and return true', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)

            expect(placesMockedComponent.getPlaceByParcel).toHaveBeenCalledWith('-10,-10')
            expect(sceneBanManagerMockedComponent.isBanned).toHaveBeenCalledWith('test-place-id', testAddress)
            expect(result).toBe(true)
          })
        })

        describe('and the user is not banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(false)
          })

          it('should return false', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)
            expect(result).toBe(false)
          })
        })
      })
    })

    describe('for a scene with sceneId only', () => {
      beforeEach(() => {
        params = {
          sceneId: 'test-scene-id',
          realmName: 'test-realm',
          parcel: undefined,
          isWorld: undefined
        }
        sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
      })

      describe('and the place lookup by sceneId fails', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceBySceneId.mockRejectedValue(new Error('Place not found'))
        })

        it('should propagate the error', async () => {
          await expect(sceneBanComponent.isUserBanned(testAddress, params)).rejects.toThrow('Place not found')
        })
      })

      describe('and the place lookup by sceneId succeeds', () => {
        beforeEach(() => {
          placesMockedComponent.getPlaceBySceneId.mockResolvedValue(mockPlace)
        })

        describe('and the user is banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(true)
          })

          it('should resolve the place by sceneId, check ban status, and return true', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)

            expect(placesMockedComponent.getPlaceBySceneId).toHaveBeenCalledWith('test-scene-id')
            expect(sceneBanManagerMockedComponent.isBanned).toHaveBeenCalledWith('test-place-id', testAddress)
            expect(result).toBe(true)
          })
        })

        describe('and the user is not banned', () => {
          beforeEach(() => {
            sceneBanManagerMockedComponent.isBanned.mockResolvedValue(false)
          })

          it('should return false', async () => {
            const result = await sceneBanComponent.isUserBanned(testAddress, params)
            expect(result).toBe(false)
          })
        })
      })
    })

    describe('for invalid request (no sceneId, worldName or parcel)', () => {
      beforeEach(() => {
        params = {
          sceneId: undefined,
          realmName: 'test-realm',
          parcel: undefined,
          isWorld: undefined
        }
      })

      it('should throw InvalidRequestError', async () => {
        await expect(sceneBanComponent.isUserBanned(testAddress, params)).rejects.toThrow(
          'No scene ID, world name or parcel provided'
        )
      })
    })
  })

  describe('when removing bans from disabled places', () => {
    describe('and there are no places with bans', () => {
      beforeEach(() => {
        sceneBanManagerMockedComponent.getPlacesIdWithBans.mockResolvedValue([])
      })

      it('should not remove any bans', async () => {
        await sceneBanComponent.removeBansFromDisabledPlaces()

        expect(sceneBanManagerMockedComponent.getPlacesIdWithBans).toHaveBeenCalled()
        expect(sceneBanManagerMockedComponent.removeBansByPlaceIds).not.toHaveBeenCalled()
      })
    })

    describe('and there are places with bans but none are disabled', () => {
      beforeEach(() => {
        sceneBanManagerMockedComponent.getPlacesIdWithBans.mockResolvedValue(['place1', 'place2'])
        placesMockedComponent.getPlaceStatusByIds.mockResolvedValue([
          { id: 'place1', disabled: false, world: false, world_name: '', base_position: '0,0' },
          { id: 'place2', disabled: false, world: false, world_name: '', base_position: '0,0' }
        ])
      })

      it('should not remove any bans', async () => {
        await sceneBanComponent.removeBansFromDisabledPlaces()

        expect(sceneBanManagerMockedComponent.getPlacesIdWithBans).toHaveBeenCalled()
        expect(placesMockedComponent.getPlaceStatusByIds).toHaveBeenCalledWith(['place1', 'place2'])
        expect(sceneBanManagerMockedComponent.removeBansByPlaceIds).not.toHaveBeenCalled()
      })
    })

    describe('and there are disabled places with bans', () => {
      beforeEach(() => {
        sceneBanManagerMockedComponent.getPlacesIdWithBans.mockResolvedValue(['place1', 'place2', 'place3'])
        placesMockedComponent.getPlaceStatusByIds.mockResolvedValue([
          { id: 'place1', disabled: false, world: false, world_name: '', base_position: '0,0' },
          { id: 'place2', disabled: true, world: false, world_name: '', base_position: '0,0' },
          { id: 'place3', disabled: true, world: false, world_name: '', base_position: '0,0' }
        ])
        sceneBanManagerMockedComponent.removeBansByPlaceIds.mockResolvedValue(undefined)
      })

      it('should remove bans for disabled places', async () => {
        await sceneBanComponent.removeBansFromDisabledPlaces()

        expect(sceneBanManagerMockedComponent.getPlacesIdWithBans).toHaveBeenCalled()
        expect(placesMockedComponent.getPlaceStatusByIds).toHaveBeenCalledWith(['place1', 'place2', 'place3'])
        expect(sceneBanManagerMockedComponent.removeBansByPlaceIds).toHaveBeenCalledWith(['place2', 'place3'])
      })
    })

    describe('and one disabled place is a world scene whose owner opted out', () => {
      beforeEach(async () => {
        sceneBanManagerMockedComponent.getPlacesIdWithBans.mockResolvedValue(['place1', 'place2'])
        placesMockedComponent.getPlaceStatusByIds.mockResolvedValue([
          {
            id: 'place1',
            disabled: true,
            disabled_reason: 'opt_out',
            world: true,
            world_name: 'lantern.dcl.eth',
            base_position: '0,0'
          },
          {
            id: 'place2',
            disabled: true,
            disabled_reason: 'moderation',
            world: true,
            world_name: 'lantern.dcl.eth',
            base_position: '5,5'
          }
        ])
        sceneBanManagerMockedComponent.removeBansByPlaceIds.mockResolvedValue(undefined)
        await sceneBanComponent.removeBansFromDisabledPlaces()
      })

      it('should keep the bans of the opted-out place and remove the rest', () => {
        expect(sceneBanManagerMockedComponent.removeBansByPlaceIds).toHaveBeenCalledWith(['place2'])
      })
    })

    describe('and the only disabled place is a world scene whose owner opted out', () => {
      beforeEach(async () => {
        sceneBanManagerMockedComponent.getPlacesIdWithBans.mockResolvedValue(['place1'])
        placesMockedComponent.getPlaceStatusByIds.mockResolvedValue([
          {
            id: 'place1',
            disabled: true,
            disabled_reason: 'opt_out',
            world: true,
            world_name: 'lantern.dcl.eth',
            base_position: '0,0'
          }
        ])
        await sceneBanComponent.removeBansFromDisabledPlaces()
      })

      it('should not remove any bans', () => {
        expect(sceneBanManagerMockedComponent.removeBansByPlaceIds).not.toHaveBeenCalled()
      })
    })

    describe('and there are many places requiring batching', () => {
      beforeEach(() => {
        const placeIds = Array.from({ length: 250 }, (_, i) => `place${i + 1}`)
        sceneBanManagerMockedComponent.getPlacesIdWithBans.mockResolvedValue(placeIds)

        // Mock places with some disabled
        const placeStatuses = placeIds.map((placeId, index) => ({
          id: placeId,
          disabled: index % 3 === 0,
          world: false,
          world_name: '',
          base_position: '0,0',
          positions: ['0,0'] as string[]
        }))

        placesMockedComponent.getPlaceStatusByIds
          .mockResolvedValueOnce(placeStatuses.slice(0, 100))
          .mockResolvedValueOnce(placeStatuses.slice(100, 200))
          .mockResolvedValueOnce(placeStatuses.slice(200, 250))

        sceneBanManagerMockedComponent.removeBansByPlaceIds.mockResolvedValue(undefined)
      })

      it('should process places in batches and remove bans for disabled places', async () => {
        await sceneBanComponent.removeBansFromDisabledPlaces()

        expect(sceneBanManagerMockedComponent.getPlacesIdWithBans).toHaveBeenCalled()
        expect(placesMockedComponent.getPlaceStatusByIds).toHaveBeenCalledTimes(3)
        expect(placesMockedComponent.getPlaceStatusByIds).toHaveBeenNthCalledWith(1, expect.any(Array))
        expect(placesMockedComponent.getPlaceStatusByIds).toHaveBeenNthCalledWith(2, expect.any(Array))
        expect(placesMockedComponent.getPlaceStatusByIds).toHaveBeenNthCalledWith(3, expect.any(Array))

        // Should have called removeBansByPlaceIds with the disabled places
        expect(sceneBanManagerMockedComponent.removeBansByPlaceIds).toHaveBeenCalled()
        const calledWith = sceneBanManagerMockedComponent.removeBansByPlaceIds.mock.calls[0][0]
        expect(calledWith).toHaveLength(84) // Approximately 1/3 of 250 places
        expect(calledWith.every((placeId) => placeId.startsWith('place'))).toBe(true)
      })
    })

    describe('and an error occurs during processing', () => {
      beforeEach(() => {
        sceneBanManagerMockedComponent.getPlacesIdWithBans.mockRejectedValue(new Error('Database error'))
      })

      it('should propagate the error', async () => {
        await expect(sceneBanComponent.removeBansFromDisabledPlaces()).rejects.toThrow('Database error')
      })
    })
  })
  describe('when moderating a world place with multiple deployment rooms', () => {
    beforeEach(() => {
      mockWorldPlace = createMockedWorldPlace({ id: 'place', world_name: 'name.eth', positions: ['1,2'] })
      placesMockedComponent.resolveScenePlace.mockResolvedValue({ sceneId: 'current', place: mockWorldPlace })
      sceneManagerMockedComponent.isSceneOwnerOrAdmin.mockResolvedValue(true)
      sceneManagerMockedComponent.getUserScenePermissions.mockResolvedValue(userScenePermissions)
      livekitMockedComponent.getRoomName.mockReturnValue('current-room')
      livekitMockedComponent.listWorldSceneRooms.mockResolvedValue(['current-room', 'old-room', 'other-room'])
      livekitMockedComponent.getRoomMetadataFromRoomName.mockImplementation((name) => ({
        roomType: RoomType.WORLD,
        sceneId: name,
        worldName: 'name.eth'
      }))
      placesMockedComponent.getWorldScenePlaceByEntityId.mockImplementation(async (_world, id) =>
        id === 'old-room' ? mockWorldPlace : createMockedWorldPlace({ id: 'other-place' })
      )
      livekitMockedComponent.removeParticipant.mockResolvedValue(undefined)
      sceneBanManagerMockedComponent.addBan.mockResolvedValue(undefined)
      sceneBanManagerMockedComponent.removeBan.mockResolvedValue(undefined)
    })

    describe('and ownership of the ban target cannot be verified', () => {
      beforeEach(() => {
        sceneManagerMockedComponent.getUserScenePermissions.mockRejectedValue(
          new ServiceUnavailableError('World ownership is temporarily unavailable')
        )
      })

      it('should stop before persisting a ban or disconnecting the participant', async () => {
        await expect(
          sceneBanComponent.addSceneBan('0x123', '0x456', {
            sceneId: 'old',
            realmName: 'name.eth',
            parcel: '1,2',
            isWorld: true
          })
        ).rejects.toThrow(ServiceUnavailableError)
        expect(sceneBanManagerMockedComponent.addBan).not.toHaveBeenCalled()
        expect(livekitMockedComponent.removeParticipant).not.toHaveBeenCalled()
      })
    })

    it('should kick and update both deployments without touching a different place', async () => {
      await sceneBanComponent.addSceneBan('0x123', '0x456', {
        sceneId: 'old',
        realmName: 'name.eth',
        parcel: '1,2',
        isWorld: true
      })
      expect(placesMockedComponent.resolveScenePlace).toHaveBeenCalledWith('old', 'name.eth', '1,2', {
        allowPreviousDeployment: true
      })
      expect(sceneManagerMockedComponent.isSceneOwnerOrAdmin).toHaveBeenCalledWith(mockWorldPlace, '0x456', {
        skipCache: true
      })
      expect(sceneManagerMockedComponent.getUserScenePermissions).toHaveBeenCalledWith(mockWorldPlace, '0x123', {
        shortCache: true
      })
      expect(livekitMockedComponent.removeParticipant.mock.calls).toEqual([
        ['current-room', '0x123'],
        ['old-room', '0x123']
      ])
      expect(roomMetadataSyncMockedComponent.addBan.mock.calls).toEqual([
        ['current-room', '0x123'],
        ['old-room', '0x123']
      ])
    })

    it('should clear ban metadata from both deployments', async () => {
      await sceneBanComponent.removeSceneBan('0x123', '0x456', {
        sceneId: 'old',
        realmName: 'name.eth',
        parcel: '1,2',
        isWorld: true
      })
      expect(roomMetadataSyncMockedComponent.removeBan.mock.calls).toEqual([
        ['current-room', '0x123'],
        ['old-room', '0x123']
      ])
    })
    describe('and historical-room discovery stalls', () => {
      let release: (rooms: string[]) => void
      beforeEach(() => {
        jest.useFakeTimers()
        livekitMockedComponent.listWorldSceneRooms.mockImplementation(
          () =>
            new Promise((resolve) => {
              release = resolve
            })
        )
      })
      afterEach(() => {
        jest.useRealTimers()
      })
      it('should kick the current room first and stop discovery at the deadline', async () => {
        const banning = sceneBanComponent.addSceneBan('0x123', '0x456', {
          sceneId: 'current',
          realmName: 'name.eth',
          parcel: '1,2',
          isWorld: true
        })
        await jest.advanceTimersByTimeAsync(0)
        expect(livekitMockedComponent.removeParticipant).toHaveBeenCalledWith('current-room', '0x123')
        await jest.advanceTimersByTimeAsync(5000)
        await banning
        release(['old-room'])
        await jest.advanceTimersByTimeAsync(0)
        expect(placesMockedComponent.getWorldScenePlaceByEntityId).not.toHaveBeenCalled()
      })
    })
  })
})
