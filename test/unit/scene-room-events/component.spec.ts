import { Readable } from 'stream'
import { RoomType } from '@dcl/schemas'
import { IConfigComponent, IMetricsComponent, STOP_COMPONENT } from '@well-known-components/interfaces'
import { createKeyedQueueComponent } from '../../../src/adapters/keyed-queue'
import {
  createSceneRoomEventsComponent,
  ISceneRoomEventsComponent,
  ParticipantChange,
  SceneHostNotAllowedError,
  SceneRoomEventsDisabledError,
  SceneRoomStreamOverflowError,
  TooManySceneRoomStreamsError
} from '../../../src/logic/scene-room-events'
import { ISceneRunnerComponent, SceneRunnerLookupError } from '../../../src/logic/scene-runner'
import { metricDeclarations } from '../../../src/metrics'
import { ServiceUnavailableError } from '../../../src/types/errors'
import { ILivekitComponent, RoomMetadata } from '../../../src/types/livekit.type'
import { createConfigMockedComponent } from '../../mocks/config-mock'
import { createLivekitMockedComponent } from '../../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../../mocks/logger-mock'
import { createMetricsMockedComponent } from '../../mocks/metrics-mock'

const HOST_ADDRESS = '0x0000000000000000000000000000000000000001'
const OTHER_ADDRESS = '0x0000000000000000000000000000000000000002'
const WALLET = '0x00000000000000000000000000000000000000Ab'
const SCENE_ROOM = 'genesis-city-env-scene-room-main:bafkreiscene'

type Collected = { chunks: string[]; ended: boolean; error?: Error }

function collect(stream: Readable): Collected {
  const collected: Collected = { chunks: [], ended: false }
  stream.on('data', (chunk: Buffer) => collected.chunks.push(chunk.toString()))
  stream.on('end', () => (collected.ended = true))
  stream.on('error', (error) => (collected.error = error))
  return collected
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
}

describe('when relaying scene room events', () => {
  let config: jest.Mocked<IConfigComponent>
  let livekit: jest.Mocked<ILivekitComponent>
  let metrics: jest.Mocked<IMetricsComponent<keyof typeof metricDeclarations>>
  let sceneRunner: jest.Mocked<ISceneRunnerComponent>
  let sceneRoomEvents: ISceneRoomEventsComponent
  let numbers: Record<string, number>
  let hostAddress: string | undefined
  let roomMetadata: RoomMetadata

  beforeEach(async () => {
    numbers = {}
    hostAddress = HOST_ADDRESS
    roomMetadata = { roomType: RoomType.SCENE, realmName: 'main', sceneId: 'bafkreiscene' }
    config = createConfigMockedComponent({
      getString: jest.fn(async (name: string) => (name === 'DCL_ONE_SCENE_HOST_ADDRESS' ? hostAddress : undefined)),
      getNumber: jest.fn(async (name: string) => numbers[name])
    })
    livekit = createLivekitMockedComponent({
      getRoomMetadataFromRoomName: jest.fn((_roomName: string) => roomMetadata)
    })
    metrics = createMetricsMockedComponent()
    sceneRunner = { getRunner: jest.fn().mockResolvedValue('dcl-one') }
  })

  afterEach(async () => {
    await sceneRoomEvents?.[STOP_COMPONENT]?.()
    jest.useRealTimers()
    jest.resetAllMocks()
  })

  async function create(): Promise<void> {
    const logs = createLoggerMockedComponent()
    const sceneRoomEventsQueue = await createKeyedQueueComponent({ config, logs })
    sceneRoomEvents = await createSceneRoomEventsComponent({
      config,
      logs,
      metrics,
      livekit,
      sceneRunner,
      sceneRoomEventsQueue
    })
  }

  function change(overrides: Partial<ParticipantChange> = {}): ParticipantChange {
    return { kind: 'joined', room: SCENE_ROOM, identity: WALLET, at: 1_700_000_000_000, ...overrides }
  }

  describe('and a stream is opened', () => {
    describe('and no scene host address is configured', () => {
      beforeEach(async () => {
        hostAddress = '  '
        await create()
      })

      it('should reject with the disabled error', async () => {
        await expect(sceneRoomEvents.openStream(HOST_ADDRESS)).rejects.toThrow(SceneRoomEventsDisabledError)
      })
    })

    describe('and the signer is not the scene host', () => {
      beforeEach(async () => {
        await create()
      })

      it('should reject with the not allowed error', async () => {
        await expect(sceneRoomEvents.openStream(OTHER_ADDRESS)).rejects.toThrow(SceneHostNotAllowedError)
      })
    })

    describe('and the signer is the scene host in another case', () => {
      let collected: Collected

      beforeEach(async () => {
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS.toUpperCase().replace('0X', '0x')))
        await flush()
      })

      it('should start the stream with the ready event', () => {
        expect(collected.chunks).toEqual(['event: ready\ndata: {}\n\n'])
      })
    })

    describe('and the scene host already holds the maximum streams', () => {
      let first: Readable

      beforeEach(async () => {
        numbers.SCENE_ROOM_EVENTS_MAX_STREAMS = 2
        await create()
        first = await sceneRoomEvents.openStream(HOST_ADDRESS)
        collect(first)
        collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
      })

      it('should reject with the too many streams error', async () => {
        await expect(sceneRoomEvents.openStream(HOST_ADDRESS)).rejects.toThrow(TooManySceneRoomStreamsError)
      })

      describe('and one of them closes', () => {
        beforeEach(async () => {
          first.destroy()
          await flush()
        })

        it('should accept a new stream', async () => {
          await expect(sceneRoomEvents.openStream(HOST_ADDRESS)).resolves.toBeInstanceOf(Readable)
        })
      })
    })

    describe('and the component has stopped', () => {
      beforeEach(async () => {
        await create()
        await sceneRoomEvents[STOP_COMPONENT]!()
      })

      it('should reject with the service unavailable error', async () => {
        await expect(sceneRoomEvents.openStream(HOST_ADDRESS)).rejects.toThrow(ServiceUnavailableError)
      })
    })
  })

  describe('and a stream is open', () => {
    let collected: Collected

    describe('and the ping interval passes', () => {
      beforeEach(async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
        numbers.SCENE_ROOM_EVENTS_PING_INTERVAL_MS = 1000
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        jest.advanceTimersByTime(1000)
        await flush()
      })

      it('should send a ping comment', () => {
        expect(collected.chunks).toContain(': ping\n\n')
      })
    })

    describe('and its maximum lifetime passes', () => {
      beforeEach(async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
        numbers.SCENE_ROOM_EVENTS_MAX_LIFETIME_MS = 10_000
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        jest.advanceTimersByTime(10_000)
        await flush()
      })

      it('should end the stream', () => {
        expect(collected.ended).toBe(true)
      })
    })

    describe('and its lifetime has not reached the jittered minimum', () => {
      beforeEach(async () => {
        jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
        numbers.SCENE_ROOM_EVENTS_MAX_LIFETIME_MS = 10_000
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        jest.advanceTimersByTime(7_999)
        await flush()
      })

      it('should keep the stream open', () => {
        expect(collected.ended).toBe(false)
      })
    })

    describe('and the component stops', () => {
      beforeEach(async () => {
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        await sceneRoomEvents[STOP_COMPONENT]!()
        await flush()
      })

      it('should end the stream', () => {
        expect(collected.ended).toBe(true)
      })
    })

    describe('and a wallet joins the room of a scene the dcl-one host runs', () => {
      beforeEach(async () => {
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change())
        await flush()
      })

      it('should send the event with an id', () => {
        expect(collected.chunks[1]).toBe(
          `id: 1\ndata: ${JSON.stringify({
            kind: 'joined',
            room: SCENE_ROOM,
            realmName: 'main',
            sceneId: 'bafkreiscene',
            isWorld: false,
            identity: WALLET.toLowerCase(),
            at: 1_700_000_000_000
          })}\n\n`
        )
      })

      it('should look the runner up by the scene hash', () => {
        expect(sceneRunner.getRunner).toHaveBeenCalledWith({ sceneId: 'bafkreiscene', isWorld: false })
      })
    })

    describe('and a wallet leaves a world scene room of a scene the dcl-one host runs', () => {
      beforeEach(async () => {
        roomMetadata = { roomType: RoomType.WORLD, worldName: 'name.dcl.eth', sceneId: 'bafkreiworld' }
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change({ kind: 'left', room: 'world-env-scene-room-name.dcl.eth-x' }))
        await flush()
      })

      it('should send the event with the world name as its realm', () => {
        expect(JSON.parse(collected.chunks[1].split('data: ')[1])).toMatchObject({
          kind: 'left',
          realmName: 'name.dcl.eth',
          sceneId: 'bafkreiworld',
          isWorld: true
        })
      })
    })

    describe('and the scene is not run by the dcl-one host', () => {
      beforeEach(async () => {
        sceneRunner.getRunner.mockResolvedValueOnce('default')
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change())
        await flush()
      })

      it('should not send the event', () => {
        expect(collected.chunks).toEqual(['event: ready\ndata: {}\n\n'])
      })
    })

    describe('and the participant is the authoritative server', () => {
      beforeEach(async () => {
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change({ identity: 'authoritative-server' }))
        await flush()
      })

      it('should not look the scene up', () => {
        expect(sceneRunner.getRunner).not.toHaveBeenCalled()
      })
    })

    describe('and the participant identity is a wallet with a suffix', () => {
      beforeEach(async () => {
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change({ identity: `${WALLET}-bot` }))
        await flush()
      })

      it('should not look the scene up', () => {
        expect(sceneRunner.getRunner).not.toHaveBeenCalled()
      })
    })

    describe('and the room is not a scene room', () => {
      beforeEach(async () => {
        roomMetadata = { roomType: RoomType.ISLAND, islandName: 'I1' }
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change({ room: 'island-I1' }))
        await flush()
      })

      it('should not look the scene up', () => {
        expect(sceneRunner.getRunner).not.toHaveBeenCalled()
      })
    })

    describe('and the room is a world room with no scene', () => {
      beforeEach(async () => {
        roomMetadata = { roomType: RoomType.WORLD, worldName: 'name.dcl.eth' }
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change({ room: 'world-env-name.dcl.eth' }))
        await flush()
      })

      it('should not look the scene up', () => {
        expect(sceneRunner.getRunner).not.toHaveBeenCalled()
      })
    })

    describe('and the room belongs to a preview realm', () => {
      beforeEach(async () => {
        roomMetadata = { roomType: RoomType.SCENE, realmName: 'LocalPreview', sceneId: 'bafkreiscene' }
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change())
        await flush()
      })

      it('should not look the scene up', () => {
        expect(sceneRunner.getRunner).not.toHaveBeenCalled()
      })
    })

    describe('and the runner lookup fails', () => {
      beforeEach(async () => {
        sceneRunner.getRunner.mockRejectedValueOnce(new SceneRunnerLookupError('bafkreiscene', 'content is down'))
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change())
        await flush()
      })

      it('should drop the event and count it', () => {
        expect({ chunks: collected.chunks.length, increment: metrics.increment.mock.calls }).toEqual({
          chunks: 1,
          increment: [['dcl_gatekeeper_scene_room_event_streams'], ['dcl_gatekeeper_scene_room_events_dropped_total']]
        })
      })
    })

    describe('and a join lookup is slower than the leave that follows it', () => {
      beforeEach(async () => {
        let resolveJoin: (runner: 'dcl-one') => void = () => undefined
        sceneRunner.getRunner
          .mockReturnValueOnce(new Promise((resolve) => (resolveJoin = resolve)))
          .mockResolvedValueOnce('dcl-one')
        await create()
        collected = collect(await sceneRoomEvents.openStream(HOST_ADDRESS))
        sceneRoomEvents.handleParticipantChange(change({ kind: 'joined' }))
        sceneRoomEvents.handleParticipantChange(change({ kind: 'left' }))
        await flush()
        resolveJoin('dcl-one')
        await flush()
      })

      it('should send the join before the leave', () => {
        expect(collected.chunks.slice(1).map((chunk) => JSON.parse(chunk.split('data: ')[1]).kind)).toEqual([
          'joined',
          'left'
        ])
      })
    })

    describe('and the reader falls behind past the queue bound', () => {
      let stream: Readable
      let error: Error | undefined

      beforeEach(async () => {
        numbers.SCENE_ROOM_EVENTS_MAX_QUEUE_BYTES = 64
        await create()
        stream = await sceneRoomEvents.openStream(HOST_ADDRESS)
        stream.on('error', (streamError) => (error = streamError))
        sceneRoomEvents.handleParticipantChange(change())
        await flush()
      })

      it('should close the stream with the overflow error', () => {
        expect(error).toBeInstanceOf(SceneRoomStreamOverflowError)
      })
    })
  })

  describe('and no stream is open', () => {
    beforeEach(async () => {
      await create()
      sceneRoomEvents.handleParticipantChange(change())
      await flush()
    })

    it('should not look the scene up', () => {
      expect(sceneRunner.getRunner).not.toHaveBeenCalled()
    })
  })
})
