import { createSceneManagerComponent } from '../../../src/adapters/scene-manager'
import { createWorldsComponent } from '../../../src/adapters/worlds'
import { cachedFetchComponent } from '../../../src/adapters/fetch'
import { createFetchMockedComponent } from '../../mocks/fetch-mock'
import { test } from '../../components'
import { makeRequest, owner, admin, nonOwner } from '../../utils'
import { TestCleanup } from '../../db-cleanup'
import { PlaceAttributes } from '../../../src/types/places.type'
import { AuthLinkType } from '@dcl/crypto'
import SQL from 'sql-template-strings'
import { createMockedPlace, createMockedWorldPlace } from '../../mocks/places-mock'
import { UserScenePermissions } from '../../../src/types/scene-manager.type'

test('POST /scene-bans', ({ components, stubComponents }) => {
  let testPlaceId: string
  let worldPlaceId: string

  type Metadata = {
    identity: string
    parcel: string
    sceneId: string
    realm: {
      serverName: string
      hostname: string
      protocol: string
    }
  }
  let cleanup: TestCleanup
  let metadataLand: Metadata
  let metadataWorld: Metadata
  let mockedPlace: PlaceAttributes
  let mockedWorldPlace: PlaceAttributes
  let userScenePermissions: UserScenePermissions

  beforeAll(async () => {
    cleanup = new TestCleanup(components.database)
  })

  beforeEach(async () => {
    // Generate unique place IDs for each test to avoid interference
    testPlaceId = `place-id-ban-${Date.now()}-${Math.random()}`
    worldPlaceId = `world-place-id-ban-${Date.now()}-${Math.random()}`

    userScenePermissions = {
      owner: false,
      admin: false,
      hasExtendedPermissions: false,
      hasLandLease: false
    }

    metadataLand = {
      identity: owner.authChain[0].payload,
      parcel: '-9,-9',
      sceneId: 'test-scene',
      realm: {
        serverName: 'test-realm',
        hostname: 'https://peer.decentraland.zone',
        protocol: 'https'
      }
    }

    metadataWorld = {
      identity: owner.authChain[0].payload,
      parcel: '20,20',
      sceneId: 'test-scene',
      realm: {
        serverName: 'name.dcl.eth',
        hostname: 'https://worlds-content-server.decentraland.org/',
        protocol: 'https'
      }
    }

    mockedPlace = createMockedPlace({
      positions: [metadataLand.parcel],
      id: testPlaceId,
      world: false,
      title: 'Test Land Scene',
      owner: owner.authChain[0].payload
    })
    mockedWorldPlace = createMockedWorldPlace({
      id: worldPlaceId,
      world_name: 'name.dcl.eth',
      world: true,
      title: 'Test World',
      owner: owner.authChain[0].payload
    })

    stubComponents.places.resolveScenePlace.mockImplementation(async (_sceneId, worldName) => ({
      sceneId: _sceneId,
      place: await (worldName ? mockedWorldPlace : mockedPlace)
    }))

    stubComponents.livekit.removeParticipant.mockResolvedValue(undefined)
    stubComponents.livekit.getRoomName.mockReturnValue('test-room-name')
    stubComponents.livekit.updateRoomMetadata.mockResolvedValue(undefined)
  })

  afterEach(async () => {
    await cleanup.cleanup()
  })

  describe('when user is land owner', () => {
    beforeEach(async () => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
    })

    it('should successfully ban a user from a land scene', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataLand
        },
        owner
      )

      expect(response.status).toBe(204)

      // Verify ban was added to database
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
      )
      expect(banResult.rowCount).toBe(1)
      expect(banResult.rows[0].banned_by).toBe(owner.authChain[0].payload.toLowerCase())

      // Track the ban for cleanup
      cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
    })
  })

  describe('when user is scene admin', () => {
    beforeEach(async () => {
      // Add admin to database using real sceneAdminManager
      await components.sceneAdminManager.addAdmin({
        place_id: testPlaceId,
        admin: admin.authChain[0].payload,
        added_by: owner.authChain[0].payload
      })

      // Track the admin insert for cleanup
      const adminResult = await components.database.query(
        SQL`SELECT * FROM scene_admin WHERE place_id = ${testPlaceId} AND admin = ${admin.authChain[0].payload.toLowerCase()}`
      )
      if (adminResult.rows.length > 0) {
        cleanup.trackInsert('scene_admin', { id: adminResult.rows[0].id })
      }

      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
    })

    it('should successfully ban a user from a land scene', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: nonOwner.authChain[0].payload
          }),
          metadata: metadataLand
        },
        admin
      )

      expect(response.status).toBe(204)

      // Verify ban was added to database
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${nonOwner.authChain[0].payload.toLowerCase()}`
      )
      expect(banResult.rowCount).toBe(1)
      expect(banResult.rows[0].banned_by).toBe(admin.authChain[0].payload.toLowerCase())

      // Track the ban for cleanup
      cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
    })
  })

  describe('when user has land operator permission', () => {
    beforeEach(() => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
    })

    it('should successfully ban a user from a land scene', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataLand
        },
        nonOwner
      )

      expect(response.status).toBe(204)

      // Verify ban was added to database
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
      )
      expect(banResult.rowCount).toBe(1)
      expect(banResult.rows[0].banned_by).toBe(nonOwner.authChain[0].payload.toLowerCase())

      // Track the ban for cleanup
      cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
    })
  })

  describe('when a scene admin requests a world ban', () => {
    let upstream: ReturnType<typeof createFetchMockedComponent>

    beforeEach(async () => {
      upstream = createFetchMockedComponent()
      const { logs, config, lands } = components
      const cachedFetch = await cachedFetchComponent({ fetch: upstream, logs })
      const worlds = await createWorldsComponent({ config, logs, fetch: upstream, cachedFetch })
      stubComponents.sceneAdminManager.isAdmin.mockImplementation(
        async (_, address) => address === admin.authChain[0].payload
      )
      const manager = await createSceneManagerComponent({
        worlds,
        lands,
        sceneAdminManager: stubComponents.sceneAdminManager
      })
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockImplementation(manager.isSceneOwnerOrAdmin)
      stubComponents.sceneManager.getUserScenePermissions.mockImplementation(manager.getUserScenePermissions)
      metadataWorld.identity = admin.authChain[0].payload
    })

    async function banParticipant() {
      return makeRequest(
        components.localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({ banned_address: nonOwner.authChain[0].payload }),
          metadata: metadataWorld
        },
        admin
      )
    }

    describe('and the permissions response has no owner', () => {
      beforeEach(() => {
        upstream.fetch.mockImplementation(
          async (url) =>
            new Response(
              JSON.stringify(
                String(url).endsWith('/owner')
                  ? { owner: null }
                  : String(url).endsWith('/permissions')
                    ? {
                        permissions: {
                          access: { type: 'unrestricted' },
                          streaming: { type: 'allow-list', wallets: [] },
                          deployment: { type: 'allow-list', wallets: [] }
                        }
                      }
                    : { parcels: [] }
              )
            )
        )
      })

      it('should allow the admin to ban a participant', async () => {
        const response = await banParticipant()
        expect(response.status).toBe(204)
        cleanup.trackInsert('scene_bans', { place_id: worldPlaceId })
      })
    })

    describe('and the target is the new owner', () => {
      beforeEach(() => {
        upstream.fetch
          .mockResolvedValueOnce(new Response(JSON.stringify({ owner: null })))
          .mockResolvedValueOnce(new Response(JSON.stringify({ owner: nonOwner.authChain[0].payload })))
        upstream.fetch.mockImplementation(
          async (url) =>
            new Response(
              JSON.stringify(
                String(url).endsWith('/permissions')
                  ? {
                      permissions: {
                        streaming: { type: 'allow-list', wallets: [] },
                        deployment: { type: 'allow-list', wallets: [] }
                      }
                    }
                  : { parcels: [] }
              )
            )
        )
      })

      it('should refresh ownership for the target before persisting a ban', async () => {
        const response = await banParticipant()
        expect(response.status).toBe(400)
        expect(upstream.fetch.mock.calls.filter(([url]) => String(url).endsWith('/owner'))).toHaveLength(2)
        expect(stubComponents.livekit.removeParticipant).not.toHaveBeenCalled()
      })
    })

    describe('and the permissions provider returns a failure', () => {
      beforeEach(() => {
        upstream.fetch.mockResolvedValueOnce(new Response('', { status: 503 }))
      })

      it('should return a retryable 503 without persisting a ban', async () => {
        const response = await banParticipant()
        expect(response.status).toBe(503)
        expect(response.headers.get('Retry-After')).toBe('1')
        const bans = await components.database.query(SQL`SELECT id FROM scene_bans WHERE place_id = ${worldPlaceId}`)
        expect(bans.rowCount).toBe(0)
      })
    })
  })

  describe('when user is world owner', () => {
    beforeEach(() => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
    })

    it('should successfully ban a user from a world', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataWorld
        },
        owner
      )

      expect(response.status).toBe(204)

      // Verify ban was added to database
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${worldPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
      )
      expect(banResult.rowCount).toBe(1)
      expect(banResult.rows[0].banned_by).toBe(owner.authChain[0].payload.toLowerCase())

      // Track the ban for cleanup
      cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
    })
  })

  describe('when user lacks permissions', () => {
    beforeEach(() => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(false)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
    })

    it('should return 401 for unauthorized user', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataLand
        },
        nonOwner
      )

      expect(response.status).toBe(401)

      // Verify no ban was added to database
      const banResult = await components.database.query(SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId}`)
      expect(banResult.rowCount).toBe(0)
    })
  })

  describe('when trying to ban an already banned user', () => {
    beforeEach(async () => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)

      const response = await makeRequest(
        components.localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataLand
        },
        owner
      )

      // Track the ban for cleanup
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
      )
      if (banResult.rows.length > 0) {
        cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
      }
    })

    it('should return a 204 without adding a new row to the database', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataLand
        },
        owner
      )

      expect(response.status).toBe(204)

      // Verify ban was added to database only once
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
      )
      expect(banResult.rowCount).toBe(1)
    })
  })

  describe('when room metadata update fails', () => {
    beforeEach(async () => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
      stubComponents.livekit.updateRoomMetadata.mockRejectedValue(new Error('Room metadata update failed'))
    })

    it('should still save the ban in the database', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataLand
        },
        owner
      )

      expect(response.status).toBe(204)

      // Verify ban was still added to database
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
      )
      expect(banResult.rowCount).toBe(1)
      expect(banResult.rows[0].banned_by).toBe(owner.authChain[0].payload.toLowerCase())

      // Track the ban for cleanup
      cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
    })
  })

  describe('when trying to ban a protected user', () => {
    beforeEach(async () => {
      // Add the user to be banned as an admin (protected user)
      await components.sceneAdminManager.addAdmin({
        place_id: testPlaceId,
        admin: admin.authChain[0].payload,
        added_by: owner.authChain[0].payload
      })

      // Track the admin insert for cleanup
      const adminResult = await components.database.query(
        SQL`SELECT * FROM scene_admin WHERE place_id = ${testPlaceId} AND admin = ${admin.authChain[0].payload.toLowerCase()}`
      )
      if (adminResult.rows.length > 0) {
        cleanup.trackInsert('scene_admin', { id: adminResult.rows[0].id })
      }

      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      userScenePermissions.admin = true
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
    })

    it('should return 400 when trying to ban an admin', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: admin.authChain[0].payload
          }),
          metadata: metadataLand
        },
        owner
      )

      expect(response.status).toBe(400)

      // Verify no ban was added to database
      const banResult = await components.database.query(
        SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
      )
      expect(banResult.rowCount).toBe(0)
    })
  })

  describe('when banning by name', () => {
    beforeEach(() => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
      stubComponents.names.getNameOwner.mockResolvedValue(admin.authChain[0].payload)
    })

    describe('from a land scene', () => {
      it('should successfully ban a user by name', async () => {
        const { localFetch } = components

        const response = await makeRequest(
          localFetch,
          '/scene-bans',
          {
            method: 'POST',
            body: JSON.stringify({
              banned_name: 'testuser'
            }),
            metadata: metadataLand
          },
          owner
        )

        expect(response.status).toBe(204)

        // Verify ban was added to database
        const banResult = await components.database.query(
          SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
        )
        expect(banResult.rowCount).toBe(1)
        expect(banResult.rows[0].banned_by).toBe(owner.authChain[0].payload.toLowerCase())

        // Track the ban for cleanup
        cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
      })
    })

    describe('from a world scene', () => {
      it('should successfully ban a user by name', async () => {
        const { localFetch } = components

        const response = await makeRequest(
          localFetch,
          '/scene-bans',
          {
            method: 'POST',
            body: JSON.stringify({
              banned_name: 'testuser'
            }),
            metadata: metadataWorld
          },
          owner
        )

        expect(response.status).toBe(204)

        // Verify ban was added to database
        const banResult = await components.database.query(
          SQL`SELECT * FROM scene_bans WHERE place_id = ${worldPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
        )
        expect(banResult.rowCount).toBe(1)
        expect(banResult.rows[0].banned_by).toBe(owner.authChain[0].payload.toLowerCase())

        // Track the ban for cleanup
        cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
      })
    })

    describe('and the user address is also provided', () => {
      it('should prioritize banned_address', async () => {
        const { localFetch } = components

        stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
        stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)

        const response = await makeRequest(
          localFetch,
          '/scene-bans',
          {
            method: 'POST',
            body: JSON.stringify({
              banned_address: admin.authChain[0].payload,
              banned_name: 'testuser'
            }),
            metadata: metadataLand
          },
          owner
        )

        expect(response.status).toBe(204)

        // Verify ban was added to database using the address, not the name
        const banResult = await components.database.query(
          SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId} AND banned_address = ${admin.authChain[0].payload.toLowerCase()}`
        )
        expect(banResult.rowCount).toBe(1)
        expect(banResult.rows[0].banned_by).toBe(owner.authChain[0].payload.toLowerCase())

        // Track the ban for cleanup
        cleanup.trackInsert('scene_bans', { id: banResult.rows[0].id })
      })
    })
  })

  describe('when name lookup fails', () => {
    beforeEach(() => {
      stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
      stubComponents.sceneManager.getUserScenePermissions.mockResolvedValue(userScenePermissions)
      stubComponents.names.getNameOwner.mockResolvedValue(null)
    })

    it('should return 404 when trying to ban a non-existent name', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_name: 'nonexistentuser'
          }),
          metadata: metadataLand
        },
        owner
      )

      expect(response.status).toBe(404)

      // Verify no ban was added to database
      const banResult = await components.database.query(SQL`SELECT * FROM scene_bans WHERE place_id = ${testPlaceId}`)
      expect(banResult.rowCount).toBe(0)
    })
  })

  describe('when authentication is invalid', () => {
    it('should return 400 for a malformed auth chain', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({ banned_address: admin.authChain[0].payload }),
          metadata: metadataLand
        },
        { ...owner, authChain: [...owner.authChain, { type: AuthLinkType.SIGNER, payload: 'invalid-signature' }] }
      )

      expect(response.status).toBe(400)
    })

    it('should return 400 when no authentication is provided', async () => {
      const { localFetch } = components

      const response = await localFetch.fetch('/scene-bans', {
        method: 'POST'
      })

      expect(response.status).toBe(400)
    })
  })

  describe('when request payload is invalid', () => {
    it('should return 400 for invalid banned_address', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({
            banned_address: 'invalid-address'
          }),
          metadata: metadataLand
        },
        owner
      )

      expect(response.status).toBe(400)
    })

    it('should return 400 for missing banned_address and banned_name', async () => {
      const { localFetch } = components

      const response = await makeRequest(
        localFetch,
        '/scene-bans',
        {
          method: 'POST',
          body: JSON.stringify({}),
          metadata: metadataLand
        },
        owner
      )

      expect(response.status).toBe(400)
    })
  })
})
