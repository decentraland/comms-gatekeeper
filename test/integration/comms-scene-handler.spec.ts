import { InvalidRequestError, ServiceUnavailableError } from '../../src/types/errors'
import { test } from '../components'
import { makeRequest, owner, nonOwner } from '../utils'
import { Room } from 'livekit-server-sdk'
import { PlaceAttributes } from '../../src/types/places.type'

type Metadata = {
  identity: string
  parcel: string
  sceneId: string
  realmName: string
}

test('POST /get-scene-adapter', ({ components, stubComponents }) => {
  const placeId = `place-id-comms-scene-ban-test`
  let metadata: Metadata

  beforeEach(async () => {
    stubComponents.places.resolveScenePlace.mockImplementation(async (sceneId) => ({
      sceneId: sceneId.toLowerCase(),
      place: { id: placeId, positions: ['10,20'] } as PlaceAttributes
    }))
    metadata = {
      identity: owner.authChain[0].payload,
      realmName: 'test-realm',
      parcel: '10,20',
      sceneId: 'test-scene'
    }

    stubComponents.places.getPlaceByParcel.mockResolvedValue({
      id: placeId,
      positions: ['10,20'],
      owner: owner.authChain[0].payload
    } as PlaceAttributes)

    stubComponents.places.getPlaceBySceneId.mockResolvedValue({ id: placeId, positions: ['10,20'] } as PlaceAttributes)
    stubComponents.places.getWorldScenePlace.mockResolvedValue({
      id: placeId,
      positions: ['10,20'],
      world: true
    } as PlaceAttributes)
    stubComponents.sceneBans.isUserBanned.mockResolvedValue(false)
    stubComponents.denyList.isDenylisted.mockResolvedValue(false)
    stubComponents.userModeration.getActiveBanForConnection.mockResolvedValue({ isBanned: false })
    stubComponents.livekit.getSceneRoomName.mockReturnValue(`test-realm:test-scene`)
  })

  describe.each([{ realmName: 'a:b' }, { realmName: 'a\nb' }, { sceneId: 'a:b' }])(
    'when signed metadata has an invalid room component %j',
    (overrides) => {
      beforeEach(() => {
        metadata = { ...metadata, ...overrides }
      })

      it('should reject the request before resolving a place or issuing credentials', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          { method: 'POST', metadata },
          owner
        )
        expect(response.status).toBe(400)
        expect(stubComponents.places.resolveScenePlace).not.toHaveBeenCalled()
        expect(stubComponents.livekit.generateCredentials).not.toHaveBeenCalled()
      })
    }
  )

  describe('when user is platform-banned', () => {
    beforeEach(() => {
      stubComponents.userModeration.getActiveBanForConnection.mockResolvedValue({ isBanned: true })
    })

    it('should reject access returning 403', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        {
          method: 'POST',
          metadata
        },
        nonOwner
      )

      expect(response.status).toBe(403)

      const body = await response.json()
      expect(body).toEqual({
        error: 'Access denied, platform-banned user'
      })
    })
  })

  describe('when the platform ban check fails', () => {
    beforeEach(() => {
      stubComponents.userModeration.getActiveBanForConnection.mockRejectedValue(
        new Error('moderation service unavailable')
      )
      stubComponents.sceneBans.isUserBanned.mockResolvedValue(false)
      stubComponents.livekit.generateCredentials.mockResolvedValue({
        url: 'wss://test-livekit-url',
        token: 'test-token'
      })
      stubComponents.livekit.buildConnectionUrl.mockReturnValue(
        'livekit:wss://test-livekit-url?access_token=test-token'
      )
    })

    it('should allow access (fail-open) returning 200', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        {
          method: 'POST',
          metadata
        },
        owner
      )

      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body).toEqual({
        adapter: 'livekit:wss://test-livekit-url?access_token=test-token'
      })
    })
  })

  describe('when user is banned', () => {
    beforeEach(() => {
      stubComponents.sceneBans.isUserBanned.mockResolvedValue(true)
    })

    it('should reject access returning 403', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        {
          method: 'POST',
          metadata
        },
        nonOwner
      )

      expect(response.status).toBe(403)

      const body = await response.json()
      expect(body).toEqual({
        error: 'User is banned from this scene'
      })
    })
  })

  describe('when user is not banned', () => {
    beforeEach(() => {
      stubComponents.sceneBans.isUserBanned.mockResolvedValue(false)
      stubComponents.livekit.generateCredentials.mockResolvedValue({
        url: 'wss://test-livekit-url',
        token: 'test-token'
      })
      stubComponents.publisher.publishMessages.mockResolvedValue({
        successfulMessageIds: ['test-message-id'],
        failedEvents: []
      })
      stubComponents.livekit.buildConnectionUrl.mockRestore()
    })

    it('should return the livekit adapter', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        {
          method: 'POST',
          metadata
        },
        owner
      )

      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body).toEqual({
        adapter: 'livekit:wss://test-livekit-url?access_token=test-token'
      })
    })
  })

  describe('when the request includes a device id and a Cloudflare IP header', () => {
    beforeEach(() => {
      // Accessing the stub here installs the jest spy (test-helpers wraps methods lazily on
      // first access) so the handler's call is recorded.
      stubComponents.playerConnectionDb.upsertPlayerConnection.mockResolvedValue(undefined)
      stubComponents.sceneBans.isUserBanned.mockResolvedValue(false)
      stubComponents.livekit.generateCredentials.mockResolvedValue({
        url: 'wss://test-livekit-url',
        token: 'test-token'
      })
      stubComponents.livekit.buildConnectionUrl.mockReturnValue(
        'livekit:wss://test-livekit-url?access_token=test-token'
      )
    })

    it('should record the player connection info with the IP and device id', async () => {
      await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        {
          method: 'POST',
          metadata: { ...metadata, deviceIdentifier: 'device-77' },
          headers: { 'cf-connecting-ip': '7.7.7.7' }
        },
        owner
      )

      expect(stubComponents.playerConnectionDb.upsertPlayerConnection).toHaveBeenCalledWith({
        address: owner.authChain[0].payload.toLowerCase(),
        ipAddress: '7.7.7.7',
        deviceId: 'device-77'
      })
    })
  })

  describe('when accessing a world', () => {
    let worldMetadata: Metadata

    beforeEach(() => {
      worldMetadata = {
        identity: owner.authChain[0].payload,
        realmName: 'test-world.eth',
        parcel: '10,20',
        sceneId: 'test-scene'
      }

      stubComponents.sceneBans.isUserBanned.mockResolvedValue(false)
      stubComponents.livekit.getWorldRoomName.mockReturnValue('test-world.eth')
      stubComponents.livekit.generateCredentials.mockResolvedValue({
        url: 'wss://test-livekit-url',
        token: 'test-token'
      })
      stubComponents.livekit.buildConnectionUrl.mockReturnValue(
        'livekit:wss://test-livekit-url?access_token=test-token'
      )
    })

    describe('when user does not have world access permission', () => {
      beforeEach(() => {
        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(false)
      })

      it('should reject access returning 401', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: worldMetadata
          },
          owner
        )

        expect(response.status).toBe(401)

        const body = await response.json()
        expect(body).toEqual({
          error: 'Access denied, you are not authorized to access this world'
        })
      })
    })

    describe('when user is the world owner', () => {
      beforeEach(() => {
        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
      })

      it('should return the livekit adapter', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: worldMetadata
          },
          owner
        )

        expect(response.status).toBe(200)
        const body = await response.json()
        expect(body).toEqual({
          adapter: 'livekit:wss://test-livekit-url?access_token=test-token'
        })
      })
    })

    describe('when user is in the world access allowlist', () => {
      beforeEach(() => {
        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
      })

      it('should return the livekit adapter', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: worldMetadata
          },
          nonOwner
        )

        expect(response.status).toBe(200)
        const body = await response.json()
        expect(body).toEqual({
          adapter: 'livekit:wss://test-livekit-url?access_token=test-token'
        })
      })
    })

    describe('when world has unrestricted access', () => {
      beforeEach(() => {
        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
      })

      it('should return the livekit adapter for any user', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: worldMetadata
          },
          nonOwner
        )

        expect(response.status).toBe(200)
        const body = await response.json()
        expect(body).toEqual({
          adapter: 'livekit:wss://test-livekit-url?access_token=test-token'
        })
      })
    })

    describe('when a banned user supplies an uppercase world content ID', () => {
      beforeEach(() => {
        worldMetadata.sceneId = 'BAFKREIABCDEF123'
        stubComponents.sceneBans.isUserBanned.mockImplementation(async (_identity, params) => {
          if (params.sceneId !== 'bafkreiabcdef123') throw new Error('Unknown scene')
          return true
        })
        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
      })

      it('should reject the canonical scene ban before minting credentials', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: worldMetadata
          },
          owner
        )
        expect(response.status).toBe(403)
        expect(stubComponents.livekit.generateCredentials).not.toHaveBeenCalled()
      })
    })

    describe('when client sends world name as sceneId', () => {
      let worldNameAsSceneIdMetadata: Metadata

      beforeEach(() => {
        worldNameAsSceneIdMetadata = {
          identity: owner.authChain[0].payload,
          realmName: 'test-world.eth',
          parcel: '10,20',
          sceneId: 'test-world.eth'
        }

        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
      })

      describe('and the world about endpoint returns the scene ID', () => {
        beforeEach(() => {
          stubComponents.places.resolveScenePlace.mockResolvedValue({
            sceneId: 'bafkreiabcdef123',
            place: { id: placeId, positions: ['10,20'] } as PlaceAttributes
          })
          stubComponents.livekit.getWorldSceneRoomName.mockReturnValue(
            'world-prd-scene-room-test-world.eth-bafkreiabcdef123'
          )
        })

        it('should fetch the real sceneId and use it for both the ban check and room name', async () => {
          const response = await makeRequest(
            components.localFetch,
            '/get-scene-adapter',
            {
              method: 'POST',
              metadata: worldNameAsSceneIdMetadata
            },
            owner
          )

          expect(response.status).toBe(200)
          expect(stubComponents.places.resolveScenePlace).toHaveBeenCalledWith(
            'test-world.eth',
            'test-world.eth',
            '10,20',
            { allowPreviousDeployment: true, allowMissingPlace: false }
          )
          expect(stubComponents.sceneBans.isUserBanned.mock.calls[0][1].sceneId).toBe('bafkreiabcdef123')
          expect(stubComponents.livekit.getWorldSceneRoomName).toHaveBeenCalledWith(
            'test-world.eth',
            'bafkreiabcdef123'
          )
        })
      })

      describe('and the world about endpoint fails', () => {
        beforeEach(() => {
          stubComponents.places.resolveScenePlace.mockRejectedValue(
            new ServiceUnavailableError('World scene verification is temporarily unavailable')
          )
        })

        it('should return 503 with a retry hint without reaching the ban check', async () => {
          const response = await makeRequest(
            components.localFetch,
            '/get-scene-adapter',
            {
              method: 'POST',
              metadata: worldNameAsSceneIdMetadata
            },
            owner
          )

          expect(response.status).toBe(503)
          expect(response.headers.get('retry-after')).toBe('1')
          const body = await response.json()
          expect(body).toEqual({
            error: 'Scene-ban verification is temporarily unavailable'
          })
          expect(stubComponents.sceneBans.isUserBanned).not.toHaveBeenCalled()
        })
      })

      describe('and the user is banned from the resolved world scene', () => {
        beforeEach(() => {
          stubComponents.places.resolveScenePlace.mockResolvedValue({
            sceneId: 'bafkreiabcdef123',
            place: { id: placeId, positions: ['10,20'] } as PlaceAttributes
          })
          stubComponents.sceneBans.isUserBanned.mockResolvedValue(true)
        })

        it('should resolve the sceneId, detect the ban, and reject with 403', async () => {
          const response = await makeRequest(
            components.localFetch,
            '/get-scene-adapter',
            {
              method: 'POST',
              metadata: worldNameAsSceneIdMetadata
            },
            owner
          )

          expect(response.status).toBe(403)
          const body = await response.json()
          expect(body).toEqual({
            error: 'User is banned from this scene'
          })
          expect(stubComponents.places.resolveScenePlace).toHaveBeenCalledWith(
            'test-world.eth',
            'test-world.eth',
            '10,20',
            { allowPreviousDeployment: true, allowMissingPlace: false }
          )
          expect(stubComponents.sceneBans.isUserBanned.mock.calls[0][1].sceneId).toBe('bafkreiabcdef123')
          expect(stubComponents.worlds.hasWorldAccessPermission).not.toHaveBeenCalled()
        })
      })
    })

    describe('when user is a scene admin', () => {
      let adminWorldMetadata: Metadata

      beforeEach(() => {
        adminWorldMetadata = {
          identity: owner.authChain[0].payload,
          realmName: 'test-world.eth',
          parcel: '10,20',
          sceneId: 'bafytest123'
        }

        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
        stubComponents.livekit.getWorldSceneRoomName.mockReturnValue('world-prd-scene-room-test-world.eth-bafytest123')
        stubComponents.places.getWorldByName.mockResolvedValue({
          id: 'place-123',
          title: 'Test World',
          owner: owner.authChain[0].payload
        } as PlaceAttributes)
        stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(true)
        stubComponents.livekit.generateCredentials.mockResolvedValue({
          url: 'wss://test-livekit-url',
          token: 'test-token'
        })
      })

      it('should add admin as presenter in room metadata', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: adminWorldMetadata
          },
          owner
        )

        expect(response.status).toBe(200)
        expect(stubComponents.livekit.appendToRoomMetadataArray).toHaveBeenCalledTimes(1)
        const appendCall = stubComponents.livekit.appendToRoomMetadataArray.mock.calls[0]
        expect(appendCall[0]).toBe('world-prd-scene-room-test-world.eth-bafytest123')
        expect(appendCall[1]).toBe('presenters')
        expect(appendCall[2]).toBe(owner.authChain[0].payload)
      })
    })

    describe('when user is NOT an admin', () => {
      let nonAdminWorldMetadata: Metadata

      beforeEach(() => {
        nonAdminWorldMetadata = {
          identity: nonOwner.authChain[0].payload,
          realmName: 'test-world.eth',
          parcel: '10,20',
          sceneId: 'bafytest123'
        }

        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
        stubComponents.livekit.getWorldSceneRoomName.mockReturnValue('world-prd-scene-room-test-world.eth-bafytest123')
        stubComponents.places.getWorldByName.mockResolvedValue({
          id: 'place-123',
          title: 'Test World',
          owner: owner.authChain[0].payload
        } as PlaceAttributes)
        stubComponents.sceneManager.isSceneOwnerOrAdmin.mockResolvedValue(false)
        stubComponents.livekit.generateCredentials.mockResolvedValue({
          url: 'wss://test-livekit-url',
          token: 'test-token'
        })
      })

      it('should not add user as presenter', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: nonAdminWorldMetadata
          },
          nonOwner
        )

        expect(response.status).toBe(200)
        expect(stubComponents.livekit.appendToRoomMetadataArray).not.toHaveBeenCalled()
      })
    })

    describe('when the admin check fails', () => {
      let failingMetadata: Metadata

      beforeEach(() => {
        failingMetadata = {
          identity: owner.authChain[0].payload,
          realmName: 'test-world.eth',
          parcel: '10,20',
          sceneId: 'bafytest123'
        }

        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
        stubComponents.livekit.getWorldSceneRoomName.mockReturnValue('world-prd-scene-room-test-world.eth-bafytest123')
        stubComponents.sceneManager.isSceneOwnerOrAdmin.mockRejectedValue(new Error('Admin lookup down'))
        stubComponents.livekit.generateCredentials.mockResolvedValue({
          url: 'wss://test-livekit-url',
          token: 'test-token'
        })
      })

      it('should still return 200 (fail-open)', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: failingMetadata
          },
          owner
        )

        expect(response.status).toBe(200)
        expect(stubComponents.livekit.appendToRoomMetadataArray).not.toHaveBeenCalled()
      })
    })

    describe('when client sends a content hash as sceneId', () => {
      let contentHashMetadata: Metadata

      beforeEach(() => {
        contentHashMetadata = {
          identity: owner.authChain[0].payload,
          realmName: 'test-world.eth',
          parcel: '10,20',
          sceneId: 'bafkreiabcdef123'
        }

        stubComponents.worlds.hasWorldAccessPermission.mockResolvedValue(true)
        stubComponents.livekit.getWorldSceneRoomName.mockReturnValue(
          'world-prd-scene-room-test-world.eth-bafkreiabcdef123'
        )
      })

      it('should use the sceneId as-is without fetching from the about endpoint', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: contentHashMetadata
          },
          owner
        )

        expect(response.status).toBe(200)
        expect(stubComponents.worlds.fetchWorldSceneId).not.toHaveBeenCalled()
        expect(stubComponents.sceneBans.isUserBanned.mock.calls[0][1].sceneId).toBe('bafkreiabcdef123')
        expect(stubComponents.livekit.getWorldSceneRoomName).toHaveBeenCalledWith('test-world.eth', 'bafkreiabcdef123')
      })
    })
  })

  describe('when accessing a local preview realm', () => {
    let previewMetadata: Metadata

    beforeEach(() => {
      previewMetadata = {
        identity: owner.authChain[0].payload,
        realmName: 'LocalPreview',
        parcel: '10,20',
        sceneId: 'test-preview-scene'
      }

      stubComponents.livekit.isLocalPreview.mockReturnValue(true)
      stubComponents.livekit.getSceneRoomName.mockReturnValue('scene-LocalPreview:test-preview-scene')
      stubComponents.livekit.generateCredentials.mockResolvedValue({
        url: 'wss://test-livekit-url',
        token: 'test-token'
      })
      stubComponents.livekit.buildConnectionUrl.mockReturnValue(
        'livekit:wss://test-livekit-url?access_token=test-token'
      )
    })

    describe('and sceneId is provided', () => {
      it('should build the room name from the scene id and generate credentials with forPreview=false', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: previewMetadata
          },
          owner
        )

        expect(response.status).toBe(200)
        const body = await response.json()
        expect(body).toEqual({
          adapter: 'livekit:wss://test-livekit-url?access_token=test-token'
        })
        expect(stubComponents.livekit.getSceneRoomName).toHaveBeenCalledWith('LocalPreview', 'test-preview-scene')
        // cast.addPresenter internally appends to the 'presenters' metadata array
        expect(stubComponents.livekit.appendToRoomMetadataArray).toHaveBeenCalledWith(
          'scene-LocalPreview:test-preview-scene',
          'presenters',
          owner.authChain[0].payload
        )
        // generateCredentials signature: (identity, room, permissions, forPreview)
        expect(stubComponents.livekit.generateCredentials.mock.calls[0][3]).toBe(false)
      })

      it('should skip the scene ban check', async () => {
        await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: previewMetadata
          },
          owner
        )

        expect(stubComponents.sceneBans.isUserBanned).not.toHaveBeenCalled()
      })
    })

    describe('and sceneId is missing', () => {
      it('should reject the request returning 400', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          {
            method: 'POST',
            metadata: {
              identity: owner.authChain[0].payload,
              realmName: 'LocalPreview',
              parcel: '10,20'
            }
          },
          owner
        )

        expect(response.status).toBe(400)
        const body = await response.json()
        expect(body).toEqual({
          error: 'Access denied, invalid signed-fetch request, no sceneId'
        })
      })
    })
  })
  describe('when scene-ban verification fails', () => {
    beforeEach(() => {
      stubComponents.sceneBans.isUserBanned.mockRejectedValueOnce(new Error('database unavailable'))
    })

    it('should return a retryable 503 without issuing a token', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        { method: 'POST', metadata },
        owner
      )
      expect(response.status).toBe(503)
      expect(response.headers.get('retry-after')).toBe('1')
      expect(stubComponents.livekit.generateCredentials).not.toHaveBeenCalled()
    })
  })

  describe('when a previous world deployment reconnects', () => {
    beforeEach(() => {
      metadata.realmName = 'name.eth'
      metadata.sceneId = 'old-deployment'
      stubComponents.places.resolveScenePlace.mockResolvedValueOnce({
        sceneId: 'current-deployment',
        place: { id: placeId, positions: ['10,20'] } as PlaceAttributes
      })
      stubComponents.worlds.hasWorldAccessPermission.mockResolvedValueOnce(true)
      stubComponents.sceneBans.isUserBanned.mockResolvedValue(true)
    })

    it('should enforce the current place ban before issuing a current-room token', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        { method: 'POST', metadata },
        owner
      )
      expect(response.status).toBe(403)
      expect(stubComponents.sceneBans.isUserBanned).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          verifiedPlaceId: placeId,
          sceneId: 'current-deployment'
        })
      )
      expect(stubComponents.livekit.generateCredentials).not.toHaveBeenCalled()
    })
    describe('and the user is not banned', () => {
      beforeEach(() => {
        stubComponents.sceneBans.isUserBanned.mockResolvedValue(false)
        stubComponents.livekit.getWorldSceneRoomName.mockReturnValue('world-room-current-deployment')
        stubComponents.livekit.generateCredentials.mockResolvedValue({ url: 'wss://livekit.example', token: 'token' })
      })

      it('should issue credentials for the current deployment room', async () => {
        const response = await makeRequest(
          components.localFetch,
          '/get-scene-adapter',
          { method: 'POST', metadata },
          owner
        )
        expect(response.status).toBe(200)
        expect(stubComponents.livekit.getWorldSceneRoomName).toHaveBeenCalledWith('name.eth', 'current-deployment')
        expect(stubComponents.livekit.generateCredentials).toHaveBeenCalledWith(
          expect.any(String),
          'world-room-current-deployment',
          expect.any(Object),
          false
        )
      })
    })
  })
  describe('when a verified Genesis scene is opted out or not indexed in Places', () => {
    beforeEach(() => {
      stubComponents.places.resolveScenePlace.mockResolvedValue({ sceneId: 'test-scene', place: undefined })
      stubComponents.livekit.generateCredentials.mockResolvedValue({ url: 'wss://livekit.example', token: 'token' })
    })
    it('should issue scene credentials without a place ban check or presenter grant', async () => {
      const response = await makeRequest(
        components.localFetch,
        '/get-scene-adapter',
        { method: 'POST', metadata },
        owner
      )
      expect(response.status).toBe(200)
      expect(stubComponents.sceneBans.isUserBanned).not.toHaveBeenCalled()
      expect(stubComponents.sceneManager.isSceneOwnerOrAdmin).not.toHaveBeenCalled()
      expect(stubComponents.cast.addPresenter).not.toHaveBeenCalled()
    })
  })
})
