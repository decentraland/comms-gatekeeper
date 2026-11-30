import { AppComponents } from '../../types'
import { getErrorMessage } from '../errors'
import { positiveIntegerOr } from '../../utils/config'
import { SceneRunnerLookupError } from './errors'
import { DCL_ONE_RUNNER, ISceneRunnerComponent, SceneRunner, SceneRunnerRef } from './types'

const DEFAULT_CACHE_MAX = 5000

/**
 * Reads the runner a scene.json declares: truthy `authoritativeMultiplayer` makes the scene
 * authoritative, and an exact `multiplayerServerRunner === 'dcl-one'` hands it to the dcl-one host.
 * @param metadata - The scene entity metadata.
 * @returns The declared runner.
 */
export function getSceneRunner(
  metadata: { authoritativeMultiplayer?: unknown; multiplayerServerRunner?: unknown } | undefined
): SceneRunner {
  if (!metadata?.authoritativeMultiplayer) return 'none'
  return metadata.multiplayerServerRunner === DCL_ONE_RUNNER ? 'dcl-one' : 'default'
}

/**
 * Creates the scene runner lookup. Genesis City scenes are read from the catalyst, world scenes from
 * the worlds content server. A deployment's metadata never changes, so the verdict is kept per hash
 * in a bounded cache with no expiry; failures are never cached.
 * @param components - Content and worlds clients, the verdict cache, config and logs.
 * @returns The scene runner component.
 */
export async function createSceneRunnerComponent(
  components: Pick<AppComponents, 'config' | 'contentClient' | 'worlds' | 'logs' | 'sceneRunnerCache'>
): Promise<ISceneRunnerComponent> {
  const { contentClient, worlds, logs, sceneRunnerCache } = components
  const logger = logs.getLogger('scene-runner')
  const inFlight = new Map<string, Promise<SceneRunner>>()

  async function readMetadata(ref: SceneRunnerRef) {
    try {
      if (ref.isWorld) {
        const metadata = await worlds.fetchWorldSceneEntityMetadataById(ref.sceneId)
        if (!metadata) throw new SceneRunnerLookupError(ref.sceneId, 'not found on the worlds content server')
        return metadata
      }
      const entity = await contentClient.fetchEntityById(ref.sceneId)
      if (!entity?.metadata) throw new SceneRunnerLookupError(ref.sceneId, 'not found on the content server')
      return entity.metadata
    } catch (error) {
      if (error instanceof SceneRunnerLookupError) throw error
      throw new SceneRunnerLookupError(ref.sceneId, getErrorMessage(error))
    }
  }

  async function lookup(key: string, ref: SceneRunnerRef): Promise<SceneRunner> {
    const cached = await sceneRunnerCache.get<SceneRunner>(key)
    if (cached) return cached
    const runner = getSceneRunner(await readMetadata(ref))
    await sceneRunnerCache.set(key, runner)
    logger.debug('Resolved scene runner', { sceneId: ref.sceneId, isWorld: String(ref.isWorld), runner })
    return runner
  }

  return {
    getRunner(ref: SceneRunnerRef): Promise<SceneRunner> {
      const key = `${ref.isWorld ? 'world' : 'scene'}:${ref.sceneId}`
      const pending = inFlight.get(key)
      if (pending) return pending
      const result = lookup(key, ref).finally(() => inFlight.delete(key))
      inFlight.set(key, result)
      return result
    }
  }
}

/**
 * Reads the configured bound of the scene runner verdict cache.
 * @param config - The config component.
 * @returns The maximum number of cached verdicts.
 */
export async function getSceneRunnerCacheMax(config: AppComponents['config']): Promise<number> {
  return positiveIntegerOr(await config.getNumber('SCENE_RUNNER_CACHE_MAX'), DEFAULT_CACHE_MAX)
}
