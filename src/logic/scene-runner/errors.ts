export class SceneRunnerLookupError extends Error {
  constructor(sceneId: string, reason: string) {
    super(`Could not read the runner of scene ${sceneId}: ${reason}`)
    this.name = 'SceneRunnerLookupError'
  }
}
