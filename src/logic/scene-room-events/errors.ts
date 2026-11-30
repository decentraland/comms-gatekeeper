export class SceneRoomEventsDisabledError extends Error {
  constructor() {
    super('Scene room events are not enabled')
    this.name = 'SceneRoomEventsDisabledError'
  }
}

export class SceneHostNotAllowedError extends Error {
  constructor(address: string) {
    super(`Address ${address} is not the scene host`)
    this.name = 'SceneHostNotAllowedError'
  }
}

export class TooManySceneRoomStreamsError extends Error {
  constructor(max: number) {
    super(`At most ${max} scene room event streams may be open at once`)
    this.name = 'TooManySceneRoomStreamsError'
  }
}

export class SceneRoomStreamOverflowError extends Error {
  constructor(queuedBytes: number) {
    super(`Scene room event stream closed: ${queuedBytes} bytes queued for a slow reader`)
    this.name = 'SceneRoomStreamOverflowError'
  }
}
