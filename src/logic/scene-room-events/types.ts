import { Readable } from 'stream'
import { IBaseComponent } from '@well-known-components/interfaces'

export type SceneRoomEventKind = 'joined' | 'left'

/** A participant change as LiveKit reports it, before any filtering. */
export type ParticipantChange = {
  kind: SceneRoomEventKind
  /** LiveKit room name. */
  room: string
  /** Raw participant identity, as LiveKit reports it. */
  identity: string
  /** When the change happened, in milliseconds since the epoch. */
  at: number
}

/** The event sent to the dcl-one scene host, one per SSE message. */
export type SceneRoomEvent = {
  kind: SceneRoomEventKind
  room: string
  /** Genesis City realm name, or the world name for a world scene room. */
  realmName: string
  sceneId: string
  isWorld: boolean
  /** Lowercase wallet address. */
  identity: string
  at: number
}

export type ISceneRoomEventsComponent = IBaseComponent & {
  /**
   * Relays a participant change to the open streams when it is a wallet in the room of a scene the
   * dcl-one host runs. Returns at once and never throws: the runner lookup runs in the background.
   * @param change - The participant change from the LiveKit webhook.
   */
  handleParticipantChange(change: ParticipantChange): void
  /**
   * Opens an event stream for the dcl-one scene host. The stream starts with a `ready` event,
   * carries a `: ping` comment on an interval and ends after its jittered maximum lifetime.
   * @param address - The verified signer address.
   * @returns The SSE body.
   * @throws SceneRoomEventsDisabledError when no scene host address is configured.
   * @throws SceneHostNotAllowedError when the signer is not the configured scene host.
   * @throws TooManySceneRoomStreamsError when the signer already holds the maximum streams.
   * @throws ServiceUnavailableError when the component is stopping.
   */
  openStream(address: string): Promise<Readable>
}
