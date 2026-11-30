import { Readable } from 'stream'
import { RoomType } from '@dcl/schemas'
import { STOP_COMPONENT } from '@well-known-components/interfaces'
import { AppComponents } from '../../types'
import { ServiceUnavailableError } from '../../types/errors'
import { positiveIntegerOr } from '../../utils/config'
import { getErrorMessage } from '../errors'
import {
  SceneHostNotAllowedError,
  SceneRoomEventsDisabledError,
  SceneRoomStreamOverflowError,
  TooManySceneRoomStreamsError
} from './errors'
import { ISceneRoomEventsComponent, ParticipantChange, SceneRoomEvent } from './types'

const DEFAULT_MAX_STREAMS = 4
const DEFAULT_MAX_QUEUE_BYTES = 1024 * 1024
const DEFAULT_PING_INTERVAL_MS = 15_000
const DEFAULT_MAX_LIFETIME_MS = 10 * 60_000
// A stream lives between 80% and 100% of the maximum lifetime, so reconnects spread out.
const LIFETIME_JITTER = 0.2
const WALLET_IDENTITY = /^0x[0-9a-fA-F]{40}$/

type Subscriber = {
  address: string
  stream: Readable
  send(chunk: string): void
  close(): void
}

/**
 * Creates the relay of scene room joins and leaves to the dcl-one scene host.
 *
 * Changes come from the LiveKit webhook handlers. Only wallets in Genesis City scene rooms and world
 * scene rooms whose deployment declares the dcl-one runner are relayed. Lookups run per room in
 * order, so a join and the following leave reach the streams in that order. Events are relayed
 * in-process: a client only sees the webhooks that reach the replica it is connected to.
 *
 * @param components - Config, logs, metrics, the LiveKit room name parser, the runner lookup and a
 * per-room queue.
 * @returns The scene room events component.
 */
export async function createSceneRoomEventsComponent(
  components: Pick<AppComponents, 'config' | 'logs' | 'metrics' | 'livekit' | 'sceneRunner' | 'sceneRoomEventsQueue'>
): Promise<ISceneRoomEventsComponent> {
  const { config, logs, metrics, livekit, sceneRunner, sceneRoomEventsQueue } = components
  const logger = logs.getLogger('scene-room-events')

  const [maxStreams, maxQueueBytes, pingIntervalMs, maxLifetimeMs] = await Promise.all([
    config.getNumber('SCENE_ROOM_EVENTS_MAX_STREAMS').then((v) => positiveIntegerOr(v, DEFAULT_MAX_STREAMS)),
    config.getNumber('SCENE_ROOM_EVENTS_MAX_QUEUE_BYTES').then((v) => positiveIntegerOr(v, DEFAULT_MAX_QUEUE_BYTES)),
    config.getNumber('SCENE_ROOM_EVENTS_PING_INTERVAL_MS').then((v) => positiveIntegerOr(v, DEFAULT_PING_INTERVAL_MS)),
    config.getNumber('SCENE_ROOM_EVENTS_MAX_LIFETIME_MS').then((v) => positiveIntegerOr(v, DEFAULT_MAX_LIFETIME_MS))
  ])

  const subscribers = new Set<Subscriber>()
  let nextEventId = 1
  let stopped = false

  function toSceneRoomEvent(change: ParticipantChange): SceneRoomEvent | undefined {
    if (!WALLET_IDENTITY.test(change.identity)) return undefined
    const { roomType, sceneId, realmName, worldName } = livekit.getRoomMetadataFromRoomName(change.room)
    if (!sceneId || (roomType !== RoomType.SCENE && roomType !== RoomType.WORLD)) return undefined
    const realm = roomType === RoomType.WORLD ? worldName : realmName
    if (!realm || livekit.isPreviewRealmName(realm)) return undefined
    return {
      kind: change.kind,
      room: change.room,
      realmName: realm,
      sceneId,
      isWorld: roomType === RoomType.WORLD,
      identity: change.identity.toLowerCase(),
      at: change.at
    }
  }

  function broadcast(event: SceneRoomEvent): void {
    const chunk = `id: ${nextEventId++}\ndata: ${JSON.stringify(event)}\n\n`
    for (const subscriber of subscribers) subscriber.send(chunk)
  }

  async function relay(event: SceneRoomEvent): Promise<void> {
    const runner = await sceneRunner.getRunner({ sceneId: event.sceneId, isWorld: event.isWorld })
    if (runner === 'dcl-one') broadcast(event)
  }

  function handleParticipantChange(change: ParticipantChange): void {
    try {
      if (subscribers.size === 0) return
      const event = toSceneRoomEvent(change)
      if (!event) return
      // Fire-and-forget: the runner lookup must never hold or fail the webhook reply.
      sceneRoomEventsQueue
        .enqueue(event.room, () => relay(event))
        .catch((error) => {
          metrics.increment('dcl_gatekeeper_scene_room_events_dropped_total')
          logger.warn('Dropped a scene room event', {
            room: event.room,
            kind: event.kind,
            error: getErrorMessage(error)
          })
        })
    } catch (error) {
      logger.warn('Failed to relay a participant change', { room: change.room, error: getErrorMessage(error) })
    }
  }

  function createSubscriber(address: string): Subscriber {
    const stream = new Readable({ read() {} })
    const lifetimeMs = Math.round(maxLifetimeMs * (1 - Math.random() * LIFETIME_JITTER))

    const ping = setInterval(() => subscriber.send(': ping\n\n'), pingIntervalMs)
    ping.unref()
    const lifetime = setTimeout(() => subscriber.close(), lifetimeMs)
    lifetime.unref()

    function release(): void {
      clearInterval(ping)
      clearTimeout(lifetime)
      if (subscribers.delete(subscriber)) metrics.decrement('dcl_gatekeeper_scene_room_event_streams')
    }

    const subscriber: Subscriber = {
      address,
      stream,
      send(chunk: string): void {
        if (stream.destroyed || stream.readableEnded) return
        stream.push(chunk)
        if (stream.readableLength > maxQueueBytes) {
          logger.warn('Closing a scene room event stream that is not being read', {
            address,
            queuedBytes: stream.readableLength
          })
          release()
          stream.destroy(new SceneRoomStreamOverflowError(stream.readableLength))
        }
      },
      close(): void {
        release()
        if (!stream.destroyed) stream.push(null)
      }
    }

    stream.on('close', release)
    return subscriber
  }

  async function openStream(address: string): Promise<Readable> {
    const hostAddress = (await config.getString('DCL_ONE_SCENE_HOST_ADDRESS'))?.trim().toLowerCase()
    if (!hostAddress) throw new SceneRoomEventsDisabledError()
    const signer = address.toLowerCase()
    if (signer !== hostAddress) throw new SceneHostNotAllowedError(signer)
    if (stopped) throw new ServiceUnavailableError('Scene room events are shutting down')

    const open = [...subscribers].filter((subscriber) => subscriber.address === signer).length
    if (open >= maxStreams) throw new TooManySceneRoomStreamsError(maxStreams)

    const subscriber = createSubscriber(signer)
    subscribers.add(subscriber)
    metrics.increment('dcl_gatekeeper_scene_room_event_streams')
    subscriber.send('event: ready\ndata: {}\n\n')
    logger.info('Scene room event stream opened', { address: signer, streams: subscribers.size })
    return subscriber.stream
  }

  return {
    handleParticipantChange,
    openStream,
    [STOP_COMPONENT]: async () => {
      stopped = true
      for (const subscriber of [...subscribers]) subscriber.close()
    }
  }
}
