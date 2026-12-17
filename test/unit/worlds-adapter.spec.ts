import { InvalidRequestError, ServiceUnavailableError, StaleSceneDeploymentError } from '../../src/types/errors'
import { ILoggerComponent } from '@well-known-components/interfaces'
import { createWorldsComponent } from '../../src/adapters/worlds'
import { cachedFetchComponent } from '../../src/adapters/fetch'
import { IWorldComponent, WorldScene } from '../../src/types/worlds.type'
import { createConfigMockedComponent } from '../mocks/config-mock'
import { createCachedFetchMockedComponent } from '../mocks/cached-fetch'
import { createLoggerMockedComponent } from '../mocks/logger-mock'

describe('worlds adapter', () => {
  const worldContentUrl = 'https://worlds-content.example.com'

  let worldsComponent: IWorldComponent
  let mockConfig: ReturnType<typeof createConfigMockedComponent>
  let mockLogger: jest.Mocked<ILoggerComponent.ILogger>
  let mockFetch: { fetch: jest.Mock }
  let mockCachedFetch: ReturnType<typeof createCachedFetchMockedComponent>

  beforeEach(async () => {
    mockConfig = createConfigMockedComponent({
      getNumber: jest.fn().mockImplementation(async (key) => (key === 'WORLD_SCENE_CACHE_TTL_MS' ? 20 : undefined)),
      requireString: jest.fn().mockImplementation((key) => {
        switch (key) {
          case 'WORLD_CONTENT_URL':
            return Promise.resolve(worldContentUrl)
          case 'COMMS_GATEKEEPER_AUTH_TOKEN':
            return Promise.resolve('fixture')
          default:
            return Promise.reject(new Error(`Unknown key: ${key}`))
        }
      })
    })

    mockLogger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      log: jest.fn()
    }

    mockFetch = { fetch: jest.fn() }
    mockCachedFetch = createCachedFetchMockedComponent()
    const realCache = await cachedFetchComponent({
      fetch: mockFetch,
      logs: { getLogger: jest.fn().mockReturnValue(mockLogger) }
    })
    mockCachedFetch.cache.mockImplementation(realCache.cache)

    worldsComponent = await createWorldsComponent({
      config: mockConfig,
      logs: {
        getLogger: jest.fn().mockReturnValue(mockLogger)
      },
      fetch: mockFetch,
      cachedFetch: mockCachedFetch
    })
  })

  describe('when checking public Cast visibility', () => {
    it.each(['allow-list', 'nft-ownership', 'shared-secret', 'unknown'])(
      'should refuse %s after a public read',
      async (type) => {
        mockFetch.fetch
          .mockResolvedValueOnce(
            Response.json({ owner_included: false, permissions: { access: { type: 'unrestricted' } } })
          )
          .mockResolvedValueOnce(
            Response.json({ owner_included: false, permissions: { access: { type, wallets: ['member'] } } })
          )
        await expect(worldsComponent.isWorldPublic('name.eth')).resolves.toBe(true)
        await expect(worldsComponent.isWorldPublic('name.eth')).resolves.toBe(false)
        expect(mockFetch.fetch).toHaveBeenCalledTimes(2)
      }
    )
    it('should fail closed if visibility is unavailable', async () => {
      mockFetch.fetch.mockResolvedValueOnce(new Response('', { status: 503 }))
      await expect(worldsComponent.isWorldPublic('name.eth')).rejects.toThrow(ServiceUnavailableError)
    })
  })

  describe('when an ordinary permission read overlaps fresh ownership checks', () => {
    let release: (value: Response) => void
    let pending: Promise<boolean>
    let owner: string
    let fresh: boolean[]

    beforeEach(async () => {
      owner = '0x' + '1'.repeat(40)
      mockFetch.fetch
        .mockReturnValueOnce(
          new Promise<Response>((resolve) => {
            release = resolve
          })
        )
        .mockResolvedValueOnce(Response.json({ owner }))
        .mockResolvedValueOnce(Response.json({ owner }))
      pending = worldsComponent.hasWorldAccessPermission(owner, 'name.eth')
      fresh = await Promise.all([
        worldsComponent.hasWorldOwnerPermission(owner, 'Name.eth', { skipCache: true }),
        worldsComponent.hasWorldOwnerPermission('other', 'name.eth', { skipCache: true })
      ])
      release(Response.json({ permissions: { access: { type: 'unrestricted' } } }))
    })

    it('should finish the pending read without caching the detached response', async () => {
      await expect(pending).resolves.toBe(true)
      await expect(worldsComponent.hasWorldOwnerPermission(owner, 'name.eth')).resolves.toBe(true)
      expect(mockFetch.fetch).toHaveBeenCalledTimes(3)
    })

    it('should share only concurrent requests and compare caller addresses separately', async () => {
      await pending
      expect(fresh).toEqual([true, false])
      expect(mockFetch.fetch).toHaveBeenCalledTimes(2)
      await worldsComponent.hasWorldOwnerPermission(owner, 'name.eth', { skipCache: true })
      expect(mockFetch.fetch).toHaveBeenCalledTimes(3)
    })
  })

  describe('when the permissions read fails without an explicit HTTP 503', () => {
    it.each([500, 502, 504])('should not retry HTTP %i', async (status) => {
      mockFetch.fetch.mockResolvedValueOnce(new Response('', { status }))
      await expect(worldsComponent.hasWorldAccessPermission('member', 'name.eth')).rejects.toThrow(
        ServiceUnavailableError
      )
      expect(mockFetch.fetch).toHaveBeenCalledTimes(1)
    })

    it('should not start a second request after a timeout', async () => {
      mockFetch.fetch.mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'))
      await expect(worldsComponent.hasWorldAccessPermission('member', 'name.eth')).rejects.toThrow(
        ServiceUnavailableError
      )
      expect(mockFetch.fetch).toHaveBeenCalledTimes(1)
    })
  })

  describe('when the ownership provider is unavailable', () => {
    beforeEach(() => {
      mockFetch.fetch.mockImplementation(async (url: string) =>
        url.endsWith('?include_owner=false')
          ? Response.json({
              owner_included: false,
              permissions: {
                access: { type: 'allow-list', wallets: ['member'] },
                streaming: { type: 'allow-list', wallets: ['streamer'] },
                deployment: { type: 'allow-list', wallets: ['builder'] }
              }
            })
          : new Response('', { status: 503 })
      )
    })

    it('should reject a fallback without an explicit owner omission marker', async () => {
      mockFetch.fetch
        .mockResolvedValueOnce(new Response('', { status: 503 }))
        .mockResolvedValueOnce(Response.json({ permissions: { access: { type: 'unrestricted' } } }))
      await expect(worldsComponent.hasWorldAccessPermission('member', 'name.eth')).rejects.toMatchObject({
        upstreamStatus: 503
      })
    })

    it.each([404, 500])('should propagate unavailability if the fallback returns HTTP %i', async (status) => {
      mockFetch.fetch
        .mockResolvedValueOnce(new Response('', { status: 503 }))
        .mockResolvedValueOnce(new Response('', { status }))
      await expect(worldsComponent.hasWorldAccessPermission('member', 'name.eth')).rejects.toThrow(
        ServiceUnavailableError
      )
      await expect(worldsComponent.hasWorldAccessPermission('member', 'name.eth')).resolves.toBe(true)
    })

    it('should deny deployment and streaming to non-grantees', async () => {
      await expect(worldsComponent.hasWorldDeployPermission('other', 'name.eth')).resolves.toBe(false)
      await expect(worldsComponent.hasWorldStreamingPermission('other', 'name.eth')).resolves.toBe(false)
    })

    it('should retry a rejected fresh owner lookup', async () => {
      const owner = '0x' + '1'.repeat(40)
      mockFetch.fetch
        .mockResolvedValueOnce(new Response('', { status: 503 }))
        .mockResolvedValueOnce(Response.json({ owner }))
      await expect(worldsComponent.hasWorldOwnerPermission(owner, 'name.eth', { skipCache: true })).rejects.toThrow(
        ServiceUnavailableError
      )
      await expect(worldsComponent.hasWorldOwnerPermission(owner, 'name.eth', { skipCache: true })).resolves.toBe(true)
      expect(mockFetch.fetch).toHaveBeenCalledTimes(2)
    })

    it('should share only in-flight fallback reads for the same world', async () => {
      const checks = Array.from({ length: 10 }, (_, index) =>
        worldsComponent.hasWorldAccessPermission('member', index % 2 ? 'name.eth' : 'Name.eth')
      )
      await expect(Promise.all(checks)).resolves.toEqual(Array(10).fill(true))
      expect(mockFetch.fetch).toHaveBeenCalledTimes(2)
      await worldsComponent.hasWorldAccessPermission('member', 'name.eth')
      expect(mockFetch.fetch).toHaveBeenCalledTimes(4)
    })

    it('should honor independent grants without caching them as ownership', async () => {
      await expect(worldsComponent.hasWorldAccessPermission('member', 'name.eth')).resolves.toBe(true)
      await expect(worldsComponent.hasWorldDeployPermission('builder', 'name.eth')).resolves.toBe(true)
      await expect(worldsComponent.hasWorldStreamingPermission('streamer', 'name.eth')).resolves.toBe(true)
      await expect(worldsComponent.hasWorldOwnerPermission('member', 'name.eth')).rejects.toThrow(
        ServiceUnavailableError
      )
    })

    it('should preserve uncertainty for a restricted world without a matching grant', async () => {
      await expect(worldsComponent.hasWorldAccessPermission('other', 'name.eth')).rejects.toThrow(
        ServiceUnavailableError
      )
    })

    it('should allow unrestricted access independently of ownership', async () => {
      mockFetch.fetch.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(
        Response.json({
          owner_included: false,
          permissions: { access: { type: 'unrestricted' } }
        })
      )
      await expect(worldsComponent.hasWorldAccessPermission('other', 'name.eth')).resolves.toBe(true)
    })
  })

  describe.each([401, 404])('when fresh ownership returns HTTP %i', (status) => {
    beforeEach(() => {
      mockFetch.fetch.mockResolvedValueOnce(new Response('sensitive', { status }))
    })
    it('should log only the status and error class and fail closed', async () => {
      await expect(worldsComponent.hasWorldOwnerPermission('0xabc', 'name.eth', { skipCache: true })).rejects.toThrow(
        ServiceUnavailableError
      )
      expect(mockLogger.warn.mock.calls).toEqual([
        ['Fresh world ownership lookup failed', { status, errorClass: 'Error' }]
      ])
    })
  })

  describe('when the owner transport fails', () => {
    beforeEach(() => {
      mockFetch.fetch.mockRejectedValueOnce(new TypeError('Authorization: Bearer fixture'))
    })
    it('should omit the request and error message from the log', async () => {
      await expect(worldsComponent.hasWorldOwnerPermission('0xabc', 'name.eth', { skipCache: true })).rejects.toThrow(
        ServiceUnavailableError
      )
      expect(mockLogger.warn.mock.calls).toEqual([
        ['Fresh world ownership lookup failed', { status: 'no response', errorClass: 'TypeError' }]
      ])
    })
  })

  describe('when resolving a world scene ID', () => {
    describe('and a content ID belongs to the signed parcel', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValueOnce({ scenes: [{ entityId: 'bafkreiscene', parcels: ['1,2'] }] })
        })
      })

      it('should verify and lowercase the deployment ID', async () => {
        await expect(worldsComponent.resolveWorldSceneId('name.eth', 'BAFKREISCENE', '1,2')).resolves.toBe(
          'bafkreiscene'
        )
      })
    })

    describe('and a supplied content ID belongs to another deployment', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValueOnce({ scenes: [{ entityId: 'other-scene', parcels: ['1,2'] }] })
        })
      })

      it('should reject the mismatched room identity', async () => {
        await expect(worldsComponent.resolveWorldSceneId('name.eth', 'bafkreiscene', '1,2')).rejects.toThrow(
          InvalidRequestError
        )
      })
    })

    describe('and the caller supplies an uppercase legacy world name', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest
            .fn()
            .mockResolvedValueOnce({ configurations: { scenesUrn: ['urn:decentraland:entity:BAFKREISCENE'] } })
        })
      })

      it('should resolve and normalize the content ID', async () => {
        expect(await worldsComponent.resolveWorldSceneId('name.eth', 'NAME.ETH')).toBe('bafkreiscene')
      })
    })

    describe('and the world lookup fails', () => {
      beforeEach(() => {
        mockFetch.fetch.mockRejectedValueOnce(new Error('unavailable'))
      })

      it('should reject with the resolution error', async () => {
        await expect(worldsComponent.resolveWorldSceneId('name.eth', 'name.eth')).rejects.toThrow(
          ServiceUnavailableError
        )
      })
    })
  })

  describe('when verifying world deployment membership', () => {
    describe('and the exact world-scoped index contains the deployment', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValueOnce({
            scenes: [{ entityId: 'scene-id', parcels: ['1,2'] }]
          })
        })
      })

      it('should resolve legacy entities without requiring worldConfiguration', async () => {
        await expect(worldsComponent.fetchWorldSceneByEntityId('name.eth', 'scene-id')).resolves.toMatchObject({
          entityId: 'scene-id',
          baseParcel: '1,2'
        })
        expect(mockFetch.fetch).toHaveBeenCalledWith(
          `${worldContentUrl}/world/name.eth/scenes?entity_id=scene-id&limit=1`,
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
      })
    })

    describe('and an authoritative server checks again immediately after undeployment', () => {
      beforeEach(() => {
        mockFetch.fetch
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ scenes: [{ entityId: 'scene-id', parcels: ['1,2'] }] })
          })
          .mockResolvedValueOnce({ ok: true, json: async () => ({ scenes: [] }) })
      })

      it('should bypass the cached active deployment', async () => {
        await worldsComponent.fetchWorldSceneByEntityId('name.eth', 'scene-id')
        await expect(
          worldsComponent.fetchWorldSceneByEntityId('name.eth', 'scene-id', { skipCache: true })
        ).resolves.toBeUndefined()
      })
    })

    describe.each([
      { ok: false, status: 404 },
      { ok: true, json: async () => ({ scenes: [{ entityId: 'scene-id' }, { entityId: 'other' }] }) },
      { ok: true, json: async () => ({}) },
      { ok: true, json: async () => ({ scenes: [{ entityId: 'different', parcels: ['1,2'] }] }) }
    ])('and the exact index lookup is inconclusive (%#)', (response) => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce(response)
      })
      it('should report a verification outage', async () => {
        await expect(
          worldsComponent.fetchWorldSceneByEntityId('name.eth', 'scene-id', { skipCache: true })
        ).rejects.toThrow(ServiceUnavailableError)
      })
    })

    describe('and a player lookup receives multiple index rows', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            scenes: [
              { entityId: 'other', parcels: ['0,0'] },
              { entityId: 'scene-id', parcels: ['1,2'] }
            ]
          })
        })
      })
      it('should use the row matching the requested deployment', async () => {
        await expect(worldsComponent.fetchWorldSceneByEntityId('name.eth', 'scene-id')).resolves.toMatchObject({
          baseParcel: '1,2'
        })
      })
    })

    describe('and a player lookup receives no scenes field', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      })
      it('should return a lookup miss', async () => {
        await expect(worldsComponent.fetchWorldSceneByEntityId('name.eth', 'scene-id')).resolves.toBeUndefined()
      })
    })

    describe('and a fresh exact lookup misses the requested entity', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ scenes: [] }) }).mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            timestamp: 200,
            metadata: { worldConfiguration: { name: 'name.eth' }, scene: { base: '1,2', parcels: ['1,2'] } }
          })
        })
      })

      describe.each([
        ['newer occupant', 201, '1,2', StaleSceneDeploymentError],
        ['index still showing the older occupant', 199, '1,2', ServiceUnavailableError],
        ['equal timestamps', 200, '1,2', ServiceUnavailableError],
        ['unrelated parcel', 201, '5,6', ServiceUnavailableError]
      ] as const)('and there is a %s', (_label, timestamp, parcel, expectedError) => {
        beforeEach(() => {
          mockFetch.fetch.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              scenes: [
                {
                  worldName: 'name.eth',
                  entityId: 'bafkreihxhz7kn2fkptfnvj2wmrzxmchhnq4r3ahnhlpy7r7ds4azr4z4zu',
                  parcels: [parcel],
                  entity: { timestamp }
                }
              ]
            })
          })
        })
        it('should classify the deployment using the original base parcel and entity timestamps', async () => {
          await expect(worldsComponent.requireActiveServerScene('name.eth', 'requested')).rejects.toThrow(expectedError)
          expect(mockFetch.fetch).toHaveBeenLastCalledWith(
            `${worldContentUrl}/world/name.eth/scenes`,
            expect.objectContaining({
              method: 'POST',
              body: JSON.stringify({ coordinates: ['1,2'] })
            })
          )
        })
      })

      describe('and the index returns a malformed replacement ID', () => {
        beforeEach(() => {
          mockFetch.fetch.mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              scenes: [{ worldName: 'name.eth', entityId: 'invalid-id', parcels: ['1,2'], entity: { timestamp: 201 } }]
            })
          })
        })
        it('should keep the deployment retryable', async () => {
          await expect(worldsComponent.requireActiveServerScene('name.eth', 'requested')).rejects.toThrow(
            ServiceUnavailableError
          )
        })
      })

      describe('and the parcel index is empty', () => {
        beforeEach(() => {
          mockFetch.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ scenes: [] }) })
        })
        it('should keep the deployment retryable', async () => {
          await expect(worldsComponent.requireActiveServerScene('name.eth', 'requested')).rejects.toThrow(
            ServiceUnavailableError
          )
        })
      })
    })

    describe('and an unknown entity is requested in a large world', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValue({
          ok: true,
          json: jest.fn().mockResolvedValue({ scenes: [], total: 100000 })
        })
      })

      it('should reject after one exact lookup without scanning pages', async () => {
        await expect(worldsComponent.resolveWorldSceneId('name.eth', 'missing-id')).rejects.toThrow(InvalidRequestError)
        expect(mockFetch.fetch).toHaveBeenCalledTimes(1)
      })
    })
  })

  describe('when the worlds content server is unavailable', () => {
    describe.each([429, 500, 503])('and the upstream returns %s', (status) => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({ ok: false, status })
      })

      it('should report a retryable failure instead of a scene mismatch', async () => {
        await expect(worldsComponent.resolveWorldSceneId('name.eth', 'scene-id', '1,2')).rejects.toThrow(
          ServiceUnavailableError
        )
      })
    })

    describe('and the upstream does not respond', () => {
      beforeEach(() => {
        mockFetch.fetch.mockImplementationOnce(
          (_url, options) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
            })
        )
      })

      it('should time out the lookup and report a retryable failure', async () => {
        await expect(worldsComponent.resolveWorldSceneId('name.eth', 'scene-id', '1,2')).rejects.toThrow(
          ServiceUnavailableError
        )
      })
    })
  })

  describe('when resolving a scene for place authorization', () => {
    beforeEach(() => {
      mockFetch.fetch
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValueOnce({
            scenes: [{ entityId: 'scene-id', parcels: ['1,2'] }]
          })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValueOnce({
            scenes: [{ entityId: 'replacement-id', parcels: ['1,2'] }]
          })
        })
    })

    it('should reuse the verified scene briefly, then revalidate after expiration', async () => {
      await expect(worldsComponent.resolveWorldScene('name.eth', 'scene-id', '1,2')).resolves.toEqual({
        sceneId: 'scene-id',
        parcel: '1,2'
      })
      expect(mockFetch.fetch).toHaveBeenCalledTimes(1)
      await new Promise((resolve) => setTimeout(resolve, 30))
      await expect(worldsComponent.resolveWorldScene('name.eth', 'scene-id', '1,2')).rejects.toThrow(
        InvalidRequestError
      )
      expect(mockFetch.fetch).toHaveBeenCalledTimes(2)
    })
  })

  describe('when reconnecting after a world redeployment', () => {
    beforeEach(() => {
      mockFetch.fetch.mockResolvedValueOnce({
        ok: true,
        json: jest.fn().mockResolvedValueOnce({
          scenes: [{ entityId: 'new-id', parcels: ['1,2'] }]
        })
      })
    })

    describe('and the previous deployment has the same world and footprint', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValueOnce({
            metadata: {
              worldConfiguration: { name: 'NAME.ETH' },
              scene: { base: '1,2', parcels: ['1,2'] }
            }
          })
        })
      })

      it('should select the verified current room instead of creating a caller-chosen old room', async () => {
        await expect(
          worldsComponent.resolveWorldSceneId('name.eth', 'old-id', '1,2', { allowPreviousDeployment: true })
        ).resolves.toBe('new-id')
      })

      it('should still reject a mutation against the previous deployment', async () => {
        await expect(worldsComponent.resolveWorldSceneId('name.eth', 'old-id', '1,2')).rejects.toThrow(
          InvalidRequestError
        )
        expect(mockFetch.fetch).toHaveBeenCalledTimes(1)
      })
    })

    describe.each([
      ['another world', { worldConfiguration: { name: 'other.eth' }, scene: { base: '1,2', parcels: ['1,2'] } }],
      [
        'another footprint',
        { worldConfiguration: { name: 'name.eth' }, scene: { base: '1,2', parcels: ['1,2', '1,3'] } }
      ],
      ['no world attribution', { scene: { base: '1,2', parcels: ['1,2'] } }]
    ])('and the previous entity has %s', (_label, metadata) => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({ ok: true, json: jest.fn().mockResolvedValueOnce({ metadata }) })
      })

      it('should reject the unrelated or unverifiable deployment', async () => {
        await expect(
          worldsComponent.resolveWorldSceneId('name.eth', 'old-id', '1,2', { allowPreviousDeployment: true })
        ).rejects.toThrow(InvalidRequestError)
      })
    })
  })

  describe('when resolving a legacy ID in a multi-scene world', () => {
    beforeEach(() => {
      mockFetch.fetch.mockResolvedValueOnce({
        ok: true,
        json: jest.fn().mockResolvedValueOnce({
          scenes: [
            { entityId: 'first-scene', parcels: ['0,0'] },
            { entityId: 'SECOND-SCENE', parcels: ['10,20', '10,21'] }
          ]
        })
      })
    })

    it('should resolve the scene covering the requested parcel instead of the first scene', async () => {
      expect(await worldsComponent.resolveWorldSceneId('name.eth', 'NAME.ETH', '10,21')).toBe('second-scene')
      expect(mockFetch.fetch).toHaveBeenCalledWith(
        `${worldContentUrl}/world/name.eth/scenes`,
        expect.objectContaining({
          body: JSON.stringify({ coordinates: ['10,21'] })
        })
      )
    })
  })

  describe('when a multi-scene legacy request has no parcel', () => {
    beforeEach(() => {
      mockFetch.fetch.mockResolvedValueOnce({
        ok: true,
        json: jest.fn().mockResolvedValueOnce({
          configurations: { scenesUrn: ['urn:decentraland:entity:first', 'urn:decentraland:entity:second'] }
        })
      })
    })

    it('should reject ambiguity and log its underlying cause', async () => {
      await expect(worldsComponent.resolveWorldScene('name.eth', 'name.eth')).rejects.toThrow(InvalidRequestError)
      expect(mockLogger.warn).toHaveBeenCalledWith(
        'Failed to resolve world scene',
        expect.objectContaining({
          error: 'A parcel is required to resolve a scene in multi-scene world name.eth'
        })
      )
    })
  })

  describe('when the world response has no scene at the requested parcel', () => {
    beforeEach(() => {
      mockFetch.fetch.mockResolvedValueOnce({
        ok: true,
        json: jest.fn().mockResolvedValueOnce({
          scenes: [{ entityId: 'unrelated', parcels: ['0,0'] }]
        })
      })
    })

    it('should reject instead of choosing an unrelated scene', async () => {
      await expect(worldsComponent.resolveWorldSceneId('name.eth', 'name.eth', '10,20')).rejects.toThrow(
        InvalidRequestError
      )
    })
  })

  describe('when fetching a world scene by pointer', () => {
    const worldName = 'myworld.dcl.eth'
    const pointer = '0,0'

    describe('and the request is successful', () => {
      describe('and a scene is found for the pointer', () => {
        let result: WorldScene | undefined
        let mockScene: WorldScene

        beforeEach(async () => {
          mockScene = {
            worldName: worldName.toLowerCase(),
            deployer: '0x1234567890abcdef1234567890abcdef12345678',
            entityId: 'bafkreiabc123',
            parcels: ['0,0', '0,1', '1,0', '1,1']
          }

          mockFetch.fetch.mockResolvedValue({
            ok: true,
            json: jest.fn().mockResolvedValue({
              scenes: [mockScene],
              total: 1
            })
          })

          result = await worldsComponent.fetchWorldSceneByPointer(worldName, pointer)
        })

        it('should call the world content server with the correct URL and body and return the scene', () => {
          expect(mockFetch.fetch).toHaveBeenCalledWith(`${worldContentUrl}/world/${worldName.toLowerCase()}/scenes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ coordinates: [pointer] }),
            signal: expect.any(AbortSignal)
          })
          expect(result).toEqual(mockScene)
        })
      })

      describe('and no scenes are returned', () => {
        let result: WorldScene | undefined

        beforeEach(async () => {
          mockFetch.fetch.mockResolvedValue({
            ok: true,
            json: jest.fn().mockResolvedValue({
              scenes: [],
              total: 0
            })
          })

          result = await worldsComponent.fetchWorldSceneByPointer(worldName, pointer)
        })

        it('should return undefined', () => {
          expect(result).toBeUndefined()
        })
      })

      describe('and the scenes array is undefined', () => {
        let result: WorldScene | undefined

        beforeEach(async () => {
          mockFetch.fetch.mockResolvedValue({
            ok: true,
            json: jest.fn().mockResolvedValue({
              total: 0
            })
          })

          result = await worldsComponent.fetchWorldSceneByPointer(worldName, pointer)
        })

        it('should return undefined', () => {
          expect(result).toBeUndefined()
        })
      })
    })

    describe('and the request fails', () => {
      let cancelMock: jest.Mock

      beforeEach(async () => {
        cancelMock = jest.fn().mockResolvedValue(undefined)
        mockFetch.fetch.mockResolvedValue({
          ok: false,
          status: 500,
          body: { cancel: cancelMock }
        })

        await expect(worldsComponent.fetchWorldSceneByPointer(worldName, pointer)).rejects.toThrow(
          ServiceUnavailableError
        )
      })

      it('should release the undici response body', () => {
        expect(cancelMock).toHaveBeenCalledTimes(1)
      })
    })

    describe('and the world name has uppercase letters', () => {
      const uppercaseWorldName = 'MyWorld.DCL.ETH'

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValue({
          ok: true,
          json: jest.fn().mockResolvedValue({
            scenes: [],
            total: 0
          })
        })

        await worldsComponent.fetchWorldSceneByPointer(uppercaseWorldName, pointer)
      })

      it('should lowercase the world name in the URL', () => {
        expect(mockFetch.fetch).toHaveBeenCalledWith(
          `${worldContentUrl}/world/${uppercaseWorldName.toLowerCase()}/scenes`,
          expect.any(Object)
        )
      })
    })
  })

  describe('when fetching world parcel permissions for an address', () => {
    const worldName = 'myworld.dcl.eth'
    const address = '0xabc123'
    const permissionName = 'streaming'

    describe('and a grant spans several pages', () => {
      let first: string[]
      beforeEach(() => {
        first = Array.from({ length: 100 }, (_, i) => i + ',0')
        mockFetch.fetch.mockResolvedValueOnce(Response.json({ total: 101, parcels: first }))
      })

      it('should return and cache all pages, including the last parcel', async () => {
        mockFetch.fetch.mockResolvedValueOnce(Response.json({ total: 101, parcels: ['100,0'] }))
        await expect(worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)).resolves.toEqual([
          ...first,
          '100,0'
        ])
        await expect(
          worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)
        ).resolves.toHaveLength(101)
        expect(mockFetch.fetch).toHaveBeenCalledTimes(2)
        expect(mockFetch.fetch).toHaveBeenLastCalledWith(expect.stringContaining('?offset=100'), expect.any(Object))
      })

      describe.each([
        { total: 101, parcels: [] },
        { total: 101, parcels: ['0,0'] },
        { total: 102, parcels: ['100,0'] }
      ])('and the next page is inconsistent (%j)', (page) => {
        beforeEach(() => {
          mockFetch.fetch
            .mockResolvedValueOnce(Response.json(page))
            .mockResolvedValueOnce(Response.json({ total: 0, parcels: [] }))
        })

        it('should reject the incomplete list and retry on the next request', async () => {
          await expect(worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)).rejects.toThrow(
            ServiceUnavailableError
          )
          await expect(worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)).resolves.toEqual(
            []
          )
        })
      })
    })

    describe('and the request is successful', () => {
      describe('and the response includes parcels', () => {
        let result: string[] | undefined

        beforeEach(async () => {
          mockFetch.fetch.mockResolvedValueOnce({
            ok: true,
            json: jest.fn().mockResolvedValue({
              total: 2,
              parcels: ['0,0', '0,1']
            })
          })
          result = await worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)
        })

        it('should return the parcels from the response', () => {
          expect(mockFetch.fetch).toHaveBeenCalledWith(
            `${worldContentUrl}/world/${worldName}/permissions/${permissionName}/address/${address.toLowerCase()}/parcels`,
            expect.objectContaining({ signal: expect.any(AbortSignal) })
          )
          expect(result).toEqual(['0,0', '0,1'])
        })
      })

      describe('and the response has no parcels', () => {
        let result: string[] | undefined

        beforeEach(async () => {
          mockFetch.fetch.mockResolvedValueOnce({
            ok: true,
            json: jest.fn().mockResolvedValue({ total: 0, parcels: [] })
          })
          result = await worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)
        })

        it('should return an empty array', () => {
          expect(result).toEqual([])
        })
      })

      describe('and the response parcels is undefined', () => {
        let result: string[] | undefined

        beforeEach(async () => {
          mockFetch.fetch.mockResolvedValueOnce({
            ok: true,
            json: jest.fn().mockResolvedValue({ total: 0 })
          })
          result = await worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)
        })

        it('should return an empty array', () => {
          expect(result).toEqual([])
        })
      })
    })

    describe('and the request returns 404 (no permissions set for user)', () => {
      let result: string[] | undefined

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: false,
          status: 404
        })
        result = await worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)
      })

      it('should return undefined', () => {
        expect(result).toBeUndefined()
      })
    })

    describe('and the request fails with a non-404 status', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: false,
          status: 500
        })
      })

      it('should throw an error with the HTTP status', async () => {
        await expect(worldsComponent.getWorldParcelPermissions(address, worldName, permissionName)).rejects.toThrow(
          'Failed to fetch permission parcels: HTTP 500'
        )
      })
    })

    describe('and the world name and address have uppercase letters', () => {
      const uppercaseWorldName = 'MyWorld.DCL.ETH'
      const uppercaseAddress = '0xABC123'

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ total: 0, parcels: [] })
        })

        await worldsComponent.getWorldParcelPermissions(uppercaseAddress, uppercaseWorldName, permissionName)
      })

      it('should lowercase world name and address in the URL', () => {
        expect(mockFetch.fetch).toHaveBeenCalledWith(
          `${worldContentUrl}/world/${uppercaseWorldName.toLowerCase()}/permissions/${permissionName}/address/${uppercaseAddress.toLowerCase()}/parcels`,
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        )
      })
    })
  })

  describe('when fetching parcel permission addresses', () => {
    const worldName = 'myworld.dcl.eth'
    const permissionName = 'deployment'
    const parcels = ['0,0', '0,1']

    describe('and no parcels are provided', () => {
      let result: string[]

      beforeEach(async () => {
        result = await worldsComponent.getWorldParcelPermissionAddresses(worldName, permissionName, [])
      })

      it('should return an empty array without making a request', () => {
        expect(result).toEqual([])
        expect(mockFetch.fetch).not.toHaveBeenCalled()
      })
    })

    describe('and the request is successful', () => {
      let result: string[]

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({
            total: 2,
            addresses: ['0xaddr1', '0xaddr2']
          })
        })

        result = await worldsComponent.getWorldParcelPermissionAddresses(worldName, permissionName, parcels)
      })

      it('should call the correct URL with a POST request and the parcels in the body', () => {
        expect(mockFetch.fetch).toHaveBeenCalledWith(
          `${worldContentUrl}/world/${worldName}/permissions/${permissionName}/parcels`,
          {
            method: 'POST',
            signal: expect.any(AbortSignal),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parcels })
          }
        )
      })

      it('should return the addresses from the response', () => {
        expect(result).toEqual(['0xaddr1', '0xaddr2'])
      })
    })

    describe('and addresses span two pages', () => {
      beforeEach(() => {
        mockFetch.fetch
          .mockResolvedValueOnce(Response.json({ total: 2, addresses: ['first'] }))
          .mockResolvedValueOnce(Response.json({ total: 2, addresses: ['second'] }))
      })

      it('should retain the POST filter on subsequent pages', async () => {
        await expect(
          worldsComponent.getWorldParcelPermissionAddresses(worldName, permissionName, parcels)
        ).resolves.toEqual(['first', 'second'])
        expect(mockFetch.fetch).toHaveBeenLastCalledWith(
          expect.stringContaining('?offset=1'),
          expect.objectContaining({ method: 'POST', body: JSON.stringify({ parcels }) })
        )
      })
    })

    describe('and the response has no addresses field', () => {
      let result: string[]

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ total: 0 })
        })

        result = await worldsComponent.getWorldParcelPermissionAddresses(worldName, permissionName, parcels)
      })

      it('should return an empty array', () => {
        expect(result).toEqual([])
      })
    })

    describe('and the request fails', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: false,
          status: 500
        })
      })

      it('should throw an error with the HTTP status', async () => {
        await expect(
          worldsComponent.getWorldParcelPermissionAddresses(worldName, permissionName, parcels)
        ).rejects.toThrow('Failed to fetch permission addresses: HTTP 500')
      })
    })

    describe('and the world name has uppercase letters', () => {
      const uppercaseWorldName = 'MyWorld.DCL.ETH'

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ total: 0, addresses: [] })
        })

        await worldsComponent.getWorldParcelPermissionAddresses(uppercaseWorldName, permissionName, parcels)
      })

      it('should lowercase the world name in the URL', () => {
        expect(mockFetch.fetch).toHaveBeenCalledWith(
          `${worldContentUrl}/world/${uppercaseWorldName.toLowerCase()}/permissions/${permissionName}/parcels`,
          expect.any(Object)
        )
      })
    })
  })

  describe('when fetching the scene ID for a world', () => {
    const worldName = 'myworld.dcl.eth'
    const sceneHash = 'bafkreihxhz7kn2fkptfnvj2wmrzxmchhnq4r3ahnhlpy7r7ds4azr4z4zu'

    describe('and the about endpoint returns a valid response with scenesUrn', () => {
      let result: string

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValue({
          ok: true,
          json: jest.fn().mockResolvedValue({
            configurations: {
              scenesUrn: [
                `urn:decentraland:entity:${sceneHash}?=&baseUrl=https://worlds-content-server.decentraland.org/contents/`
              ]
            }
          })
        })

        result = await worldsComponent.fetchWorldSceneId(worldName)
      })

      it('should call the about endpoint with the lowercased world name', () => {
        expect(mockFetch.fetch).toHaveBeenCalledWith(`${worldContentUrl}/world/${worldName.toLowerCase()}/about`, {
          signal: expect.any(AbortSignal)
        })
      })

      it('should return the extracted scene entity ID', () => {
        expect(result).toBe(sceneHash)
      })
    })

    describe('and the about endpoint returns a non-200 status', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValue({
          ok: false,
          status: 404
        })
      })

      it('should throw an InvalidRequestError', async () => {
        await expect(worldsComponent.fetchWorldSceneId(worldName)).rejects.toThrow(
          `No scenes found for world ${worldName}`
        )
      })
    })

    describe('and the response has no scenesUrn', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValue({
          ok: true,
          json: jest.fn().mockResolvedValue({
            configurations: {}
          })
        })
      })

      it('should throw an InvalidRequestError', async () => {
        await expect(worldsComponent.fetchWorldSceneId(worldName)).rejects.toThrow(
          `No scenes found for world ${worldName}`
        )
      })
    })

    describe('and the scenesUrn array is empty', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValue({
          ok: true,
          json: jest.fn().mockResolvedValue({
            configurations: {
              scenesUrn: []
            }
          })
        })
      })

      it('should throw an InvalidRequestError', async () => {
        await expect(worldsComponent.fetchWorldSceneId(worldName)).rejects.toThrow(
          `No scenes found for world ${worldName}`
        )
      })
    })

    describe('and the scenesUrn has an invalid format', () => {
      beforeEach(() => {
        mockFetch.fetch.mockResolvedValue({
          ok: true,
          json: jest.fn().mockResolvedValue({
            configurations: {
              scenesUrn: ['not-a-valid-urn']
            }
          })
        })
      })

      it('should throw an InvalidRequestError', async () => {
        await expect(worldsComponent.fetchWorldSceneId(worldName)).rejects.toThrow(
          `Invalid scene URN format for world ${worldName}: not-a-valid-urn`
        )
      })
    })

    describe('and the world name has uppercase letters', () => {
      const uppercaseWorldName = 'MyWorld.DCL.ETH'

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValue({
          ok: true,
          json: jest.fn().mockResolvedValue({
            configurations: {
              scenesUrn: [
                `urn:decentraland:entity:${sceneHash}?=&baseUrl=https://worlds-content-server.decentraland.org/contents/`
              ]
            }
          })
        })

        await worldsComponent.fetchWorldSceneId(uppercaseWorldName)
      })

      it('should lowercase the world name in the URL', () => {
        expect(mockFetch.fetch).toHaveBeenCalledWith(
          `${worldContentUrl}/world/${uppercaseWorldName.toLowerCase()}/about`,
          { signal: expect.any(AbortSignal) }
        )
      })
    })
  })

  describe('when the cache is wired up with the real cachedFetch component', () => {
    let cachedFetchFetch: jest.Mock
    let cachedWorldsComponent: IWorldComponent

    beforeEach(async () => {
      cachedFetchFetch = jest.fn()
      const realCachedFetch = await cachedFetchComponent({
        fetch: { fetch: cachedFetchFetch },
        logs: createLoggerMockedComponent()
      })

      cachedWorldsComponent = await createWorldsComponent({
        config: mockConfig,
        logs: { getLogger: jest.fn().mockReturnValue(mockLogger) },
        fetch: mockFetch,
        cachedFetch: realCachedFetch
      })
    })

    describe('and fetchWorldActionPermissions is called twice for the same world', () => {
      const worldName = 'myworld.dcl.eth'

      beforeEach(async () => {
        cachedFetchFetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ owner: '0xabc', permissions: {} })
        })

        await cachedWorldsComponent.fetchWorldActionPermissions(worldName)
        await cachedWorldsComponent.fetchWorldActionPermissions(worldName)
      })

      it('should call the upstream only once', () => {
        expect(cachedFetchFetch).toHaveBeenCalledTimes(1)
      })
    })

    describe('and fetchWorldSceneEntityMetadataById is called twice for the same entity', () => {
      const entityId = 'bafkreiabc123'

      beforeEach(async () => {
        mockFetch.fetch.mockResolvedValueOnce({
          ok: true,
          json: jest.fn().mockResolvedValue({ metadata: { scene: { base: '0,0' } } })
        })

        await cachedWorldsComponent.fetchWorldSceneEntityMetadataById(entityId)
        await cachedWorldsComponent.fetchWorldSceneEntityMetadataById(entityId)
      })

      it('should call the upstream only once', () => {
        expect(mockFetch.fetch).toHaveBeenCalledTimes(1)
      })
    })
  })
  describe('when an old world client reconnects without a parcel', () => {
    beforeEach(() => {
      mockFetch.fetch
        .mockResolvedValueOnce({ ok: true, json: async () => ({ scenes: [] }) })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            metadata: {
              worldConfiguration: { name: 'name.eth' },
              scene: { base: '1,2', parcels: ['1,2'] }
            }
          })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ scenes: [{ entityId: 'current', parcels: ['1,2'] }] })
        })
    })
    it('should derive the parcel from metadata but select only the current indexed room', async () => {
      await expect(
        worldsComponent.resolveWorldScene('name.eth', 'old', undefined, { allowPreviousDeployment: true })
      ).resolves.toEqual({ sceneId: 'current', parcel: '1,2' })
    })
  })
})
