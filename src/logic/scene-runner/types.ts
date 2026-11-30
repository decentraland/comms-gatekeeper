import { IBaseComponent } from '@well-known-components/interfaces'

/** The value of the scene.json `multiplayerServerRunner` field that hands a scene to the dcl-one host. */
export const DCL_ONE_RUNNER = 'dcl-one'

/**
 * Which host serves a scene's authoritative server:
 * - `dcl-one`: the dcl-one scene host.
 * - `default`: this platform's authoritative server.
 * - `none`: the scene is not authoritative.
 */
export type SceneRunner = 'dcl-one' | 'default' | 'none'

/** A scene deployment, addressed by its content hash and where it is deployed. */
export type SceneRunnerRef = {
  sceneId: string
  isWorld: boolean
}

export type ISceneRunnerComponent = IBaseComponent & {
  /**
   * Resolves the runner declared by a scene deployment. A verdict is cached per hash; a failed
   * lookup is not cached and is retried by the next call.
   * @param ref - The deployment to resolve.
   * @returns The runner declared by its scene.json.
   * @throws SceneRunnerLookupError when the deployment metadata cannot be read.
   */
  getRunner(ref: SceneRunnerRef): Promise<SceneRunner>
}
