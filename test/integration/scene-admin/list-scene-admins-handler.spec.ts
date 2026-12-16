import { test } from '../../components'
import { makeRequest, owner, admin, nonOwner } from '../../utils'
import { TestCleanup } from '../../db-cleanup'
import * as handlersUtils from '../../../src/logic/utils'
import { PlaceAttributes } from '../../../src/types/places.type'
import { PlaceNotFoundError } from '../../../src/types/errors'
import { SceneAdmin } from '../../../src/types'
import { PermissionType } from '../../../src/types/worlds.type'

type SceneAdminWithName = SceneAdmin & { name: string; canBeRemoved: boolean; updated_at: number }

test('GET /scene-admin - lists all active administrators for scenes', ({ components, stubComponents }) => {
  let cleanup: TestCleanup
  const placeId = `place-id-list`
  const placeId2 = `place-id-list-2`
  type Metadata = {
    identity: string
    sceneId: string
    parcel: string
    realm: {
      serverName: string
      hostname: string
      protocol: string
    }
    isWorld: boolean
  }

  let metadataLand: Metadata
  let metadataWorld: Metadata
  let adminResults: SceneAdmin[]
  let adminResults2: SceneAdmin[]
  let allAdminResults: SceneAdminWithName[]

  beforeEach(async () => {
    cleanup = new TestCleanup(components.database)
    allAdminResults = []

    const { sceneAdminManager } = components

    await sceneAdminManager.addAdmin({
      place_id: placeId,
      admin: admin.authChain[0].payload,
      added_by: owner.authChain[0].payload
    })

    adminResults = await sceneAdminManager.listActiveAdmins({
      place_id: placeId,
      admin: admin.authChain[0].payload
    })

    if (adminResults?.length > 0) {
      allAdminResults.push({
        ...adminResults[0],
        name: '',
        canBeRemoved: true,
        updated_at: Date.now()
      })
      cleanup.trackInsert('scene_admin', { id: adminResults[0].id })
    }

    await sceneAdminManager.addAdmin({
      place_id: placeId,
      admin: nonOwner.authChain[0].payload,
      added_by: owner.authChain[0].payload
    })

    adminResults2 = await sceneAdminManager.listActiveAdmins({
      place_id: placeId,
      admin: nonOwner.authChain[0].payload
    })

    if (adminResults2?.length > 0) {
      allAdminResults.push({
        ...adminResults2[0],
        name: 'SirTest',
        canBeRemoved: true,
        updated_at: Date.now()
      })
      cleanup.trackInsert('scene_admin', { id: adminResults2[0].id })
    }

    metadataLand = {
      identity: owner.authChain[0].payload,
      realm: {
        serverName: 'test-realm',
        hostname: 'https://peer.decentraland.zone',
        protocol: 'https'
      },
      sceneId: 'test-scene',
      parcel: '10,20',
      isWorld: false
    }

    metadataWorld = {
      identity: owner.authChain[0].payload,
      realm: {
        serverName: 'name.dcl.eth',
        hostname: 'https://worlds-content-server.decentraland.org/',
        protocol: 'https'
      },
      sceneId: 'test-scene',
      parcel: '20,20',
      isWorld: true
    }

    jest.spyOn(handlersUtils, 'validate').mockResolvedValue(metadataLand)
    stubComponents.places.getPlaceByParcel.mockResolvedValue({
      id: placeId,
      positions: ['10,20'],
      world: false
    } as PlaceAttributes)

    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
      admins: new Set(allAdminResults.filter((admin) => admin.canBeRemoved && 'id' in admin && 'place_id' in admin)),
      extraAddresses: new Set(allAdminResults.filter((admin) => !admin.canBeRemoved).map((admin) => admin.admin)),
      addresses: new Set(allAdminResults.map((admin) => admin.admin))
    })

    stubComponents.names.getNamesFromAddresses.mockResolvedValue({
      [admin.authChain[0].payload]: '',
      [nonOwner.authChain[0].payload]: 'SirTest'
    })
  })

  afterEach(async () => {
    await cleanup.cleanup()
    jest.restoreAllMocks()
  })

  describe.each([
    { serverName: '', sceneId: null },
    { serverName: undefined, sceneId: '' },
    { serverName: 'main', sceneId: null }
  ])('when a parcel-only request has optional metadata %j', ({ serverName, sceneId }) => {
    beforeEach(() => {
      jest.spyOn(handlersUtils, 'validate').mockRestore()
    })

    it('should resolve Genesis City by parcel without requiring a room', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/scene-admin',
        {
          method: 'GET',
          metadata: { ...metadataLand, realm: { ...metadataLand.realm, serverName }, sceneId }
        },
        owner
      )
      expect(response.status).toBe(200)
      expect(stubComponents.places.getPlaceByParcel).toHaveBeenCalledWith(metadataLand.parcel)
    })
  })

  describe('when a world place has no server name', () => {
    beforeEach(() => {
      jest.spyOn(handlersUtils, 'validate').mockRestore()
    })

    it('should reject the lookup before resolving a world', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/scene-admin',
        {
          method: 'GET',
          metadata: { ...metadataWorld, realm: { ...metadataWorld.realm, serverName: '' } }
        },
        owner
      )
      expect(response.status).toBe(400)
      expect(stubComponents.places.getWorldScenePlace).not.toHaveBeenCalled()
    })
  })

  it('returns 200 with a list of scene admins when user has land permission', async () => {
    const { localFetch } = components

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with a list of scene admins when user has world permission', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with a list of scene admins when user has world streaming permission', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getPlaceByParcel.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      nonOwner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with a list of scene admins when user has world deploy permission', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      nonOwner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with a list of scene admins when user is an admin', async () => {
    const { localFetch } = components

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      admin
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with a list of scene admins and a filtered list when using query parameters', async () => {
    const { localFetch } = components

    const response = await makeRequest(
      localFetch,
      '/scene-admin?admin=' + admin.authChain[0].payload,
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(200)
  })

  it('returns 200 when user is not an admin (endpoint is public for all authenticated participants)', async () => {
    const { localFetch } = components

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      nonOwner
    )

    expect(response.status).toBe(200)
  })

  it('returns 404 when place is not found', async () => {
    const { localFetch } = components

    stubComponents.places.getPlaceByParcel.mockRejectedValue(new PlaceNotFoundError('Could not find scene information'))

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(404)
  })

  it('returns 400 when no authentication is provided', async () => {
    const { localFetch } = components

    const response = await localFetch.fetch('/scene-admin', {
      method: 'GET'
    })

    expect(response.status).toBe(400)
  })

  it('returns 200 with only active scene admins for land owner', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataLand)
    stubComponents.places.getPlaceByParcel.mockResolvedValue({
      id: placeId,
      positions: ['10,20']
    } as PlaceAttributes)

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with only active scene admins for the world owner', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth'
    } as PlaceAttributes)

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 404 when the scene is not found', async () => {
    const { localFetch } = components

    stubComponents.places.getPlaceByParcel.mockRejectedValue(new PlaceNotFoundError('Could not find scene information'))

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(404)
  })

  it('returns 200 with a list of scene admins when user is streaming admin', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      nonOwner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with a list of scene admins when user has world deploy permission', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      nonOwner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(allAdminResults)
  })

  it('returns 200 with a list of scene admins when user has unclaimed name', async () => {
    const { localFetch } = components

    const mockAdmin1 = {
      id: '1',
      place_id: placeId,
      admin: admin.authChain[0].payload,
      added_by: owner.authChain[0].payload,
      created_at: Date.now(),
      updated_at: Date.now(),
      deleted_at: null,
      active: true,
      canBeRemoved: true,
      name: 'TestUser#1234'
    }

    const mockAdmin2 = {
      admin: nonOwner.authChain[0].payload,
      canBeRemoved: false,
      name: 'SirTest'
    }

    const expectedAdmins = [mockAdmin1, mockAdmin2]

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
      admins: new Set([mockAdmin1]),
      extraAddresses: new Set([mockAdmin2.admin]),
      addresses: new Set([mockAdmin1.admin, mockAdmin2.admin])
    })

    stubComponents.names.getNamesFromAddresses.mockResolvedValue({
      [admin.authChain[0].payload]: 'TestUser#1234',
      [nonOwner.authChain[0].payload]: 'SirTest'
    })

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(expectedAdmins)
  })

  it('returns 200 with a list of scene admins including addresses from world permissions', async () => {
    const { localFetch } = components

    const extraAddress1 = '0x1111111111111111111111111111111111111111'
    const extraAddress2 = '0x2222222222222222222222222222222222222222'

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    stubComponents.names.getNamesFromAddresses.mockResolvedValue({
      [admin.authChain[0].payload]: '',
      [nonOwner.authChain[0].payload]: 'SirTest',
      [extraAddress1]: 'ExtraUser1',
      [extraAddress2]: 'ExtraUser2'
    })

    const expectedAdmins = [
      ...allAdminResults.map((admin) => ({
        ...admin,
        canBeRemoved: true
      })),
      {
        admin: extraAddress1,
        name: 'ExtraUser1',
        canBeRemoved: false
      },
      {
        admin: extraAddress2,
        name: 'ExtraUser2',
        canBeRemoved: false
      },
      {
        admin: '0xuseraddress',
        canBeRemoved: false,
        name: ''
      }
    ]

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
      admins: new Set(
        expectedAdmins.filter((admin) => 'id' in admin && 'place_id' in admin) as unknown as Set<SceneAdmin>
      ),
      extraAddresses: new Set(expectedAdmins.filter((admin) => !admin.canBeRemoved).map((admin) => admin.admin)),
      addresses: new Set(expectedAdmins.map((admin) => admin.admin))
    })

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual(expectedAdmins)
  })

  it('returns 200 with a list of scene admins where some cannot be removed due to world permissions', async () => {
    const { localFetch } = components

    jest.spyOn(handlersUtils, 'validate').mockResolvedValueOnce(metadataWorld)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      world_name: 'name.dcl.eth',
      world: true
    } as PlaceAttributes)

    const mockAdmin1 = {
      id: '1',
      place_id: placeId,
      admin: admin.authChain[0].payload,
      added_by: owner.authChain[0].payload,
      created_at: Date.now(),
      updated_at: Date.now(),
      deleted_at: null,
      active: true,
      canBeRemoved: true,
      name: 'TestUser#1234'
    }

    const mockAdmin2 = {
      admin: nonOwner.authChain[0].payload,
      canBeRemoved: false,
      name: 'SirTest'
    }

    const expectedAdmins = [mockAdmin1, mockAdmin2]

    stubComponents.names.getNamesFromAddresses.mockResolvedValue({
      [admin.authChain[0].payload]: 'TestUser#1234',
      [nonOwner.authChain[0].payload]: 'SirTest'
    })

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
      admins: new Set([mockAdmin1]),
      extraAddresses: new Set([mockAdmin2.admin]),
      addresses: new Set([mockAdmin1.admin, mockAdmin2.admin])
    })

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataWorld
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual(expectedAdmins)
  })

  it('returns 200 with a list of scene admins including land operators', async () => {
    const { localFetch } = components

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
      admins: new Set([]),
      extraAddresses: new Set(['0xOwnerAddress', '0xOperatorAddress']),
      addresses: new Set([admin.authChain[0].payload, '0xOwnerAddress', '0xOperatorAddress'])
    })

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual([
      { admin: '0xOwnerAddress', canBeRemoved: false, name: '' },
      { admin: '0xOperatorAddress', canBeRemoved: false, name: '' }
    ])
    expect(stubComponents.sceneAdmins.getAdminsAndExtraAddresses).toHaveBeenCalledTimes(1)
  })

  it('returns 200 with a list of scene admins including only land owner when no operator exists', async () => {
    const { localFetch } = components

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
      admins: new Set([]),
      extraAddresses: new Set(['0xOwnerAddress']),
      addresses: new Set([admin.authChain[0].payload, '0xOwnerAddress'])
    })

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual([
      {
        admin: '0xOwnerAddress',
        canBeRemoved: false,
        name: ''
      }
    ])
    expect(stubComponents.sceneAdmins.getAdminsAndExtraAddresses).toHaveBeenCalledTimes(1)
  })

  it('returns 200 with empty names when no profiles are found for any admin', async () => {
    const { localFetch } = components

    const mockAdmin = {
      id: '1',
      place_id: placeId,
      admin: admin.authChain[0].payload,
      added_by: owner.authChain[0].payload,
      created_at: Date.now(),
      updated_at: Date.now(),
      deleted_at: null,
      active: true,
      canBeRemoved: true,
      name: ''
    }

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
      admins: new Set([mockAdmin]),
      extraAddresses: new Set(),
      addresses: new Set([mockAdmin.admin])
    })

    stubComponents.names.getNamesFromAddresses.mockResolvedValue({})

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Array.isArray(body)).toBe(true)
    expect(body).toEqual([mockAdmin])
  })

  it('returns 500 when getAdminsAndExtraAddresses request fails', async () => {
    const { localFetch } = components

    stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockRejectedValue(
      new Error('Failed to get admins and extra addresses')
    )

    const response = await makeRequest(
      localFetch,
      '/scene-admin',
      {
        method: 'GET',
        metadata: metadataLand
      },
      owner
    )

    expect(response.status).toBe(500)
    expect(stubComponents.sceneAdmins.getAdminsAndExtraAddresses).toHaveBeenCalledTimes(1)
  })

  describe('when the user has land lease permission', () => {
    let testPlaceId: string
    let metadataLandLease: Metadata

    beforeEach(async () => {
      testPlaceId = 'place-id-land-lease'
      metadataLandLease = {
        identity: nonOwner.authChain[0].payload,
        parcel: '-73,50',
        sceneId: 'test-scene',
        realm: {
          serverName: 'test-realm',
          hostname: 'https://peer.decentraland.zone',
          protocol: 'v3'
        },
        isWorld: false
      }

      jest.spyOn(handlersUtils, 'validate').mockResolvedValue(metadataLandLease)

      stubComponents.places.getPlaceByParcel.mockResolvedValue({
        positions: [metadataLandLease.parcel],
        id: testPlaceId,
        world: false
      } as PlaceAttributes)

      // User is not owner, admin, or has extended permissions
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: false,
        updateManager: false,
        approvedForAll: false
      })

      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue({
        owner: false,
        admin: false,
        hasExtendedPermissions: false,
        hasLandLease: true // User has land lease
      })

      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true) // Should be true due to land lease

      stubComponents.sceneAdminManager.isAdmin.mockResolvedValue(false)
      stubComponents.sceneManager.isSceneOwner.mockResolvedValue(false)

      // Mock land lease component to return true for this user and parcel
      stubComponents.lands.hasLandLease.mockResolvedValue(true)

      // Mock getAuthorizations to return authorizations for the test parcel
      stubComponents.lands.getAuthorizations.mockResolvedValue({
        authorizations: [
          {
            name: 'Test Land Lease',
            desc: 'Test description',
            contactInfo: { name: 'Test Contact' },
            addresses: [nonOwner.authChain[0].payload.toLowerCase()],
            plots: [metadataLandLease.parcel]
          }
        ]
      })

      stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
        admins: new Set([
          {
            id: 'test-admin-id',
            place_id: testPlaceId,
            admin: '0x1234567890123456789012345678901234567890',
            added_by: owner.authChain[0].payload.toLowerCase(),
            active: true,
            created_at: Date.now()
          }
        ]),
        extraAddresses: new Set(),
        addresses: new Set(['0x1234567890123456789012345678901234567890'])
      })

      stubComponents.names.getNamesFromAddresses.mockResolvedValue({
        '0x1234567890123456789012345678901234567890': 'Test User'
      })
    })

    it('should return 200 status with admin list', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-admin',
        {
          method: 'GET',
          metadata: metadataLandLease
        },
        nonOwner
      )

      expect(response.status).toBe(200)
      const body = await response.json()
      expect(Array.isArray(body)).toBe(true)
      expect(body.length).toBeGreaterThan(0)
    })
  })

  describe('when request comes from authoritative server identity', () => {
    // Use admin identity's address as the server public key (so we can use valid signatures)
    const serverPublicKey = admin.authChain[0].payload
    let metadataServer: Metadata

    beforeEach(async () => {
      metadataServer = {
        identity: serverPublicKey,
        realm: {
          serverName: 'test-realm',
          hostname: 'https://peer.decentraland.zone',
          protocol: 'https'
        },
        sceneId: 'test-scene',
        parcel: '10,20',
        isWorld: false
      }

      jest.spyOn(handlersUtils, 'validate').mockResolvedValue(metadataServer)

      // Mock config to return the server public key (admin's address)
      stubComponents.config.getString.mockImplementation(async (name: string) =>
        name === 'AUTHORITATIVE_SERVER_ADDRESS' ? serverPublicKey : undefined
      )

      stubComponents.places.getPlaceByParcel.mockResolvedValue({
        id: placeId,
        positions: ['10,20'],
        world: false
      } as PlaceAttributes)

      // Server is NOT owner/admin (this should be bypassed for server identity)
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(false)

      stubComponents.sceneAdmins.getAdminsAndExtraAddresses.mockResolvedValue({
        admins: new Set(allAdminResults.filter((a) => a.canBeRemoved && 'id' in a && 'place_id' in a)),
        extraAddresses: new Set(allAdminResults.filter((a) => !a.canBeRemoved).map((a) => a.admin)),
        addresses: new Set(allAdminResults.map((a) => a.admin))
      })

      stubComponents.names.getNamesFromAddresses.mockResolvedValue({
        [admin.authChain[0].payload]: '',
        [nonOwner.authChain[0].payload]: 'SirTest'
      })

      stubComponents.lands.getAuthorizations.mockResolvedValue({ authorizations: [] })
    })

    it('should return 200 with scene admins without checking owner/admin permissions', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-admin',
        {
          method: 'GET',
          metadata: {
            ...metadataServer,
            signer: 'dcl:authoritative-server'
          }
        },
        admin // Use admin identity which matches serverPublicKey
      )

      expect(response.status).toBe(200)
      const body = await response.json()
      expect(Array.isArray(body)).toBe(true)
      // Verify isSceneOwnerOrAdmin was NOT called since server identity bypasses this check
      expect(stubComponents.sceneManager.isSceneOwnerOrAdmin).not.toHaveBeenCalled()
    })

    describe('and server identity matches case-insensitively', () => {
      let metadataServerUpper: Metadata

      beforeEach(async () => {
        // Mock config to return uppercase server address
        stubComponents.config.getString.mockImplementation(async (name: string) =>
          name === 'AUTHORITATIVE_SERVER_ADDRESS' ? serverPublicKey.toUpperCase() : undefined
        )

        metadataServerUpper = {
          ...metadataServer,
          identity: serverPublicKey.toLowerCase()
        }

        jest.spyOn(handlersUtils, 'validate').mockResolvedValue(metadataServerUpper)
      })

      it('should return 200 and bypass owner/admin permission check', async () => {
        const { localFetch } = components

        const response = await makeRequest(
          localFetch,
          '/scene-admin',
          {
            method: 'GET',
            metadata: {
              ...metadataServerUpper,
              signer: 'dcl:authoritative-server'
            } as any
          },
          admin
        )

        expect(response.status).toBe(200)
        // Verify isSceneOwnerOrAdmin was NOT called
        expect(stubComponents.sceneManager.isSceneOwnerOrAdmin).not.toHaveBeenCalled()
      })
    })
  })

  describe('when request comes from non-server identity', () => {
    // Use admin's address as server public key (different from nonOwner)
    const serverPublicKey = admin.authChain[0].payload

    beforeEach(async () => {
      // Mock config to return the server public key
      stubComponents.config.getString.mockImplementation(async (name: string) =>
        name === 'AUTHORITATIVE_SERVER_ADDRESS' ? serverPublicKey : undefined
      )
    })

    it('should return 200 even for non-server non-admin users (endpoint is public)', async () => {
      const { localFetch } = components

      stubComponents.lands.getAuthorizations.mockResolvedValue({ authorizations: [] })

      const response = await makeRequest(
        localFetch,
        '/scene-admin',
        {
          method: 'GET',
          metadata: metadataLand
        },
        nonOwner
      )

      expect(response.status).toBe(200)
    })
  })
})
