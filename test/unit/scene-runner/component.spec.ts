import { Entity, EntityType } from '@dcl/schemas'
import { ICacheStorageComponent } from '@dcl/core-commons'
import { createInMemoryCacheComponent } from '@dcl/memory-cache-component'
import {
  createSceneRunnerComponent,
  getSceneRunner,
  ISceneRunnerComponent,
  SceneRunner,
  SceneRunnerLookupError
} from '../../../src/logic/scene-runner'
import { IContentClientComponent } from '../../../src/types/content-client.type'
import { IWorldComponent, WorldSceneEntityMetadata } from '../../../src/types/worlds.type'
import { ServiceUnavailableError } from '../../../src/types/errors'
import { createConfigMockedComponent } from '../../mocks/config-mock'
import { createContentClientMockedComponent } from '../../mocks/content-client-mock'
import { createLoggerMockedComponent } from '../../mocks/logger-mock'
import { createWorldsMockedComponent } from '../../mocks/worlds-mock'

function sceneEntity(id: string, metadata: Record<string, unknown>): Entity {
  return {
    version: 'v3',
    id,
    type: EntityType.SCENE,
    pointers: ['0,0'],
    timestamp: 1,
    content: [],
    metadata
  }
}

describe('when reading the runner a scene declares', () => {
  let metadata: { authoritativeMultiplayer?: unknown; multiplayerServerRunner?: unknown } | undefined

  describe('and the scene is not authoritative', () => {
    beforeEach(() => {
      metadata = { multiplayerServerRunner: 'dcl-one' }
    })

    it('should resolve to none', () => {
      expect(getSceneRunner(metadata)).toBe('none')
    })
  })

  describe('and the scene is authoritative with the dcl-one runner', () => {
    beforeEach(() => {
      metadata = { authoritativeMultiplayer: true, multiplayerServerRunner: 'dcl-one' }
    })

    it('should resolve to dcl-one', () => {
      expect(getSceneRunner(metadata)).toBe('dcl-one')
    })
  })

  describe('and the authoritative flag is truthy but not a boolean', () => {
    beforeEach(() => {
      metadata = { authoritativeMultiplayer: 'yes', multiplayerServerRunner: 'dcl-one' }
    })

    it('should resolve to dcl-one', () => {
      expect(getSceneRunner(metadata)).toBe('dcl-one')
    })
  })

  describe('and the runner differs from dcl-one only by case or spaces', () => {
    beforeEach(() => {
      metadata = { authoritativeMultiplayer: true, multiplayerServerRunner: ' DCL-One' }
    })

    it('should resolve to the default runner', () => {
      expect(getSceneRunner(metadata)).toBe('default')
    })
  })

  describe('and the scene is authoritative with no runner', () => {
    beforeEach(() => {
      metadata = { authoritativeMultiplayer: true }
    })

    it('should resolve to the default runner', () => {
      expect(getSceneRunner(metadata)).toBe('default')
    })
  })
})

describe('when resolving the runner of a deployment', () => {
  let contentClient: jest.Mocked<IContentClientComponent>
  let worlds: jest.Mocked<IWorldComponent>
  let sceneRunnerCache: ICacheStorageComponent
  let sceneRunner: ISceneRunnerComponent
  let sceneId: string

  beforeEach(async () => {
    sceneId = 'bafkreiexamplescenehash'
    contentClient = createContentClientMockedComponent()
    worlds = createWorldsMockedComponent()
    sceneRunnerCache = createInMemoryCacheComponent({ max: 10, ttl: 0 })
    sceneRunner = await createSceneRunnerComponent({
      config: createConfigMockedComponent(),
      contentClient,
      worlds,
      logs: createLoggerMockedComponent(),
      sceneRunnerCache
    })
  })

  afterEach(() => {
    jest.resetAllMocks()
  })

  describe('and it is a Genesis City scene declaring the dcl-one runner', () => {
    beforeEach(() => {
      contentClient.fetchEntityById.mockResolvedValueOnce(
        sceneEntity(sceneId, { authoritativeMultiplayer: true, multiplayerServerRunner: 'dcl-one' })
      )
    })

    it('should resolve to dcl-one', async () => {
      await expect(sceneRunner.getRunner({ sceneId, isWorld: false })).resolves.toBe('dcl-one')
    })

    it('should read the entity from the content server', async () => {
      await sceneRunner.getRunner({ sceneId, isWorld: false })
      expect(contentClient.fetchEntityById).toHaveBeenCalledWith(sceneId)
    })
  })

  describe('and it is a world scene declaring the dcl-one runner', () => {
    let worldMetadata: WorldSceneEntityMetadata

    beforeEach(() => {
      worldMetadata = {
        authoritativeMultiplayer: true,
        multiplayerServerRunner: 'dcl-one',
        scene: { base: '0,0', parcels: ['0,0'] }
      }
      worlds.fetchWorldSceneEntityMetadataById.mockResolvedValueOnce(worldMetadata)
    })

    it('should resolve to dcl-one from the worlds content server', async () => {
      await expect(sceneRunner.getRunner({ sceneId, isWorld: true })).resolves.toBe('dcl-one')
    })

    it('should not read the Genesis City content server', async () => {
      await sceneRunner.getRunner({ sceneId, isWorld: true })
      expect(contentClient.fetchEntityById).not.toHaveBeenCalled()
    })
  })

  describe('and the verdict was already resolved', () => {
    beforeEach(async () => {
      contentClient.fetchEntityById.mockResolvedValueOnce(sceneEntity(sceneId, {}))
      await sceneRunner.getRunner({ sceneId, isWorld: false })
    })

    it('should answer from the cache without another content read', async () => {
      const runner = await sceneRunner.getRunner({ sceneId, isWorld: false })
      expect({ runner, reads: contentClient.fetchEntityById.mock.calls.length }).toEqual({ runner: 'none', reads: 1 })
    })
  })

  describe('and two lookups for the same deployment overlap', () => {
    let results: SceneRunner[]

    beforeEach(async () => {
      contentClient.fetchEntityById.mockResolvedValueOnce(sceneEntity(sceneId, { authoritativeMultiplayer: true }))
      results = await Promise.all([
        sceneRunner.getRunner({ sceneId, isWorld: false }),
        sceneRunner.getRunner({ sceneId, isWorld: false })
      ])
    })

    it('should read the content server once and give both the same verdict', () => {
      expect({ calls: contentClient.fetchEntityById.mock.calls.length, results }).toEqual({
        calls: 1,
        results: ['default', 'default']
      })
    })
  })

  describe('and the content server fails', () => {
    beforeEach(() => {
      contentClient.fetchEntityById.mockRejectedValueOnce(new ServiceUnavailableError('content is down'))
    })

    it('should reject with a lookup error', async () => {
      await expect(sceneRunner.getRunner({ sceneId, isWorld: false })).rejects.toThrow(SceneRunnerLookupError)
    })

    describe('and the next lookup succeeds', () => {
      beforeEach(async () => {
        await sceneRunner.getRunner({ sceneId, isWorld: false }).catch(() => undefined)
        contentClient.fetchEntityById.mockResolvedValueOnce(
          sceneEntity(sceneId, { authoritativeMultiplayer: true, multiplayerServerRunner: 'dcl-one' })
        )
      })

      it('should not have cached the failure as a verdict', async () => {
        await expect(sceneRunner.getRunner({ sceneId, isWorld: false })).resolves.toBe('dcl-one')
      })
    })
  })

  describe('and the worlds content server does not know the deployment', () => {
    beforeEach(() => {
      worlds.fetchWorldSceneEntityMetadataById.mockResolvedValueOnce(undefined)
    })

    it('should reject with a lookup error instead of a negative verdict', async () => {
      await expect(sceneRunner.getRunner({ sceneId, isWorld: true })).rejects.toThrow(SceneRunnerLookupError)
    })
  })
})
