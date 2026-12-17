import { START_COMPONENT, STOP_COMPONENT } from '@well-known-components/interfaces'
import { EventEmitter } from 'node:events'
import { createMetricsMockedComponent } from '../../mocks/metrics-mock'
import { spawn } from 'node:child_process'
import { RoomType } from '@dcl/schemas'
import { ParticipantInfo } from 'livekit-server-sdk'
import { createCastRelay } from '../../../src/logic/cast/relay'
import { createAccessGateMockedComponent } from '../../mocks/access-gate-mock'
import { createConfigMockedComponent } from '../../mocks/config-mock'
import { createLivekitMockedComponent } from '../../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../../mocks/logger-mock'
import { createMockedPlace, createPlacesMockedComponent, createMockedWorldPlace } from '../../mocks/places-mock'
import { createSceneBanManagerMockedComponent } from '../../mocks/scene-ban-manager-mock'
import { createSceneStreamAccessManagerMockedComponent } from '../../mocks/scene-stream-access-manager-mock'
import { createWorldsMockedComponent } from '../../mocks/worlds-mock'

jest.mock('node:child_process', () => ({ spawn: jest.fn() }))

describe('when reconciling a Cast audience', () => {
  const room = 'cast-view:place:access'
  const wallet = '0x' + '1'.repeat(40)
  let relay: ReturnType<typeof createCastRelay>
  let livekit: ReturnType<typeof createLivekitMockedComponent>
  let worlds: ReturnType<typeof createWorldsMockedComponent>
  let sceneBanManager: ReturnType<typeof createSceneBanManagerMockedComponent>
  let places: ReturnType<typeof createPlacesMockedComponent>
  let stdin: EventEmitter
  let child: EventEmitter
  let accessGate: ReturnType<typeof createAccessGateMockedComponent>
  let config: ReturnType<typeof createConfigMockedComponent>
  let manager: ReturnType<typeof createSceneStreamAccessManagerMockedComponent>
  let kill: jest.Mock
  let write: jest.Mock
  beforeEach(async () => {
    jest.useFakeTimers()
    stdin = new EventEmitter()
    child = new EventEmitter()
    kill = jest.fn(() => child.emit('exit', 0))
    write = jest.fn()
    ;(spawn as jest.Mock).mockReturnValue(Object.assign(child, { kill, stdin: Object.assign(stdin, { write }) }))
    accessGate = createAccessGateMockedComponent()
    config = createConfigMockedComponent({ getString: jest.fn().mockResolvedValue('/test/relay') })
    worlds = createWorldsMockedComponent()
    sceneBanManager = createSceneBanManagerMockedComponent({ listBannedAddresses: jest.fn().mockResolvedValue([]) })
    livekit = createLivekitMockedComponent({
      listBroadcastRooms: jest.fn().mockResolvedValue([room]),
      listRoomParticipants: jest
        .fn()
        .mockImplementation(async (name: string) => [
          new ParticipantInfo({ identity: name.startsWith('cast-view:') ? wallet : 'stream:access:publisher' })
        ]),
      getRoomMetadataFromRoomName: jest.fn().mockReturnValue({ roomType: RoomType.WORLD, worldName: 'name.eth' }),
      generateCredentials: jest.fn().mockResolvedValue({ url: 'wss://local', token: 'token' })
    })
    manager = createSceneStreamAccessManagerMockedComponent({
      getLatestAccessByPlaceId: jest.fn().mockImplementation(async (place_id: string) => ({
        active: true,
        id: 'access',
        room_id: 'source',
        place_id,
        created_at: Date.now()
      }))
    })
    places = createPlacesMockedComponent({
      getPlaceById: jest
        .fn()
        .mockImplementation(async (id: string) => createMockedWorldPlace({ id, world_name: 'name.eth' }))
    })
    relay = createCastRelay({
      config,
      metrics: createMetricsMockedComponent(),
      logs: createLoggerMockedComponent(),
      livekit,
      worlds,
      sceneBanManager,
      accessGate,
      places,
      sceneStreamAccessManager: manager
    })
    await relay[START_COMPONENT]()
  })
  afterEach(async () => {
    await relay[STOP_COMPONENT]()
    jest.useRealTimers()
    jest.resetAllMocks()
  })
  it('should issue distinct relay grants and stop when a world becomes private', async () => {
    await jest.advanceTimersByTimeAsync(5000)
    expect(livekit.generateCredentials).toHaveBeenCalledWith(
      'cast-reader:access',
      'source',
      expect.objectContaining({ canPublish: false, canPublishData: false, hidden: true }),
      false
    )
    expect(livekit.generateCredentials).toHaveBeenCalledWith(
      'stream:cast-relay',
      room,
      expect.objectContaining({ canPublish: true, canPublishData: false, canSubscribe: false }),
      false,
      expect.anything()
    )
    await jest.advanceTimersByTimeAsync(5000)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenLastCalledWith('renew\n')
    worlds.isWorldPublic.mockResolvedValueOnce(false)
    await jest.advanceTimersByTimeAsync(5000)
    expect(kill).toHaveBeenCalledTimes(1)
    expect(livekit.deleteRoom).toHaveBeenCalledWith(room)
  })
  it('should remove a newly banned wallet', async () => {
    sceneBanManager.listBannedAddresses.mockResolvedValueOnce([wallet])
    await jest.advanceTimersByTimeAsync(5000)
    expect(livekit.removeParticipant).toHaveBeenCalledWith(room, wallet, expect.any(Date))
    expect(spawn).not.toHaveBeenCalled()
  })
  it('should leave an idle source alone when only a player is connected', async () => {
    livekit.listRoomParticipants.mockResolvedValue([new ParticipantInfo({ identity: wallet })])
    await jest.advanceTimersByTimeAsync(5000)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('should never start on a failed policy lookup', async () => {
    worlds.isWorldPublic.mockRejectedValueOnce(new Error('unavailable'))
    await jest.advanceTimersByTimeAsync(5000)
    expect(livekit.generateCredentials).not.toHaveBeenCalled()
  })

  it('should enforce the task limit across concurrent room checks', async () => {
    await relay[STOP_COMPONENT]()
    config.getNumber.mockResolvedValueOnce(1)
    await relay[START_COMPONENT]()
    livekit.listBroadcastRooms.mockResolvedValue([room, 'cast-view:other:access'])
    await jest.advanceTimersByTimeAsync(5000)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(livekit.generateCredentials).toHaveBeenCalledTimes(4)
  })
  it('should disable discovery without a configured executable', async () => {
    await relay[STOP_COMPONENT]()
    config.getString.mockResolvedValueOnce(undefined)
    await relay[START_COMPONENT]()
    await jest.advanceTimersByTimeAsync(5000)
    expect(livekit.listBroadcastRooms).not.toHaveBeenCalled()
  })
  it.each(['error', 'exit'])('should back off after a child %s', async (event) => {
    await jest.advanceTimersByTimeAsync(5000)
    child.emit(event, 5)
    await jest.advanceTimersByTimeAsync(10000)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledTimes(1)
  })
  it.each([
    [5000, 0],
    [16000, 1]
  ])('should handle a publisher heartbeat aged %i ms', async (age, count) => {
    livekit.listRoomParticipants.mockResolvedValueOnce([
      new ParticipantInfo({ identity: wallet }),
      new ParticipantInfo({
        identity: 'stream:cast-relay',
        attributes: { relayHeartbeat: String(Date.now() + 5000 - age) }
      })
    ])
    await jest.advanceTimersByTimeAsync(5000)
    expect(spawn).toHaveBeenCalledTimes(count)
  })
  it('should wait 15 seconds before replacing a publisher without timestamps', async () => {
    const participants = [
      new ParticipantInfo({ identity: wallet }),
      new ParticipantInfo({ identity: 'stream:cast-relay', sid: 'previous' })
    ]
    for (let tick = 0; tick < 4; tick++) {
      livekit.listRoomParticipants.mockResolvedValueOnce(participants)
    }
    await jest.advanceTimersByTimeAsync(19999)
    expect(spawn).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  describe('when the broadcast is on a Genesis City parcel', () => {
    beforeEach(() => {
      places.getPlaceById.mockResolvedValue(createMockedPlace({ id: 'place' }))
    })
    it('should relay a scene without querying World permissions', async () => {
      livekit.getRoomMetadataFromRoomName.mockReturnValue({
        roomType: RoomType.SCENE,
        sceneId: 'scene',
        realmName: 'main'
      })
      await jest.advanceTimersByTimeAsync(5000)
      expect(worlds.isWorldPublic).not.toHaveBeenCalled()
      expect(spawn).toHaveBeenCalledTimes(1)
    })
    it('should retire an audience with an unrecognized source room', async () => {
      livekit.getRoomMetadataFromRoomName.mockReturnValue({ roomType: RoomType.UNKNOWN })
      await jest.advanceTimersByTimeAsync(5000)
      expect(livekit.deleteRoom).toHaveBeenCalledWith(room)
      expect(livekit.generateCredentials).not.toHaveBeenCalled()
    })
  })

  it('should stop a relay with a broken renewal pipe and allow a replacement', async () => {
    await jest.advanceTimersByTimeAsync(5000)
    stdin.emit('error', new Error('broken pipe'))
    expect(kill).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(5000)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(write).not.toHaveBeenCalledWith('renew\n')
  })

  it('should resume after discovery fails without restarting the relay', async () => {
    await jest.advanceTimersByTimeAsync(5000)
    livekit.listBroadcastRooms.mockRejectedValueOnce(new Error('timeout'))
    await jest.advanceTimersByTimeAsync(5000)
    expect(write).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(5000)
    expect(write).toHaveBeenLastCalledWith('renew\n')
    expect(kill).not.toHaveBeenCalled()
  })
  it('should withhold renewal during a lookup outage and recover without revoking the viewer', async () => {
    await jest.advanceTimersByTimeAsync(5000)
    accessGate.getAccessState.mockRejectedValueOnce(new Error('timeout'))
    await jest.advanceTimersByTimeAsync(5000)
    expect(write).toHaveBeenCalledTimes(1)
    expect(livekit.removeParticipant).not.toHaveBeenCalled()
    expect(kill).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(5000)
    expect(write).toHaveBeenLastCalledWith('renew\n')
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('should not start a relay when no viewer could be verified', async () => {
    accessGate.getAccessState.mockRejectedValueOnce(new Error('timeout'))
    await jest.advanceTimersByTimeAsync(5000)
    expect(livekit.removeParticipant).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it.each([
    { isBanned: true, isDenylisted: false },
    { isBanned: false, isDenylisted: true }
  ])('should revoke the only viewer and stop immediately on confirmed denial %j', async (state) => {
    await jest.advanceTimersByTimeAsync(5000)
    accessGate.getAccessState.mockResolvedValueOnce(state)
    await jest.advanceTimersByTimeAsync(5000)
    expect(livekit.removeParticipant).toHaveBeenCalledWith(room, wallet, expect.any(Date))
    expect(kill).toHaveBeenCalledTimes(1)
  })

  it('should keep approved viewers connected when another lookup and a denied viewer removal fail', async () => {
    livekit.listRoomParticipants.mockResolvedValueOnce([
      new ParticipantInfo({ identity: wallet }),
      new ParticipantInfo({ identity: '0x' + '2'.repeat(40) }),
      new ParticipantInfo({ identity: '0x' + '3'.repeat(40) })
    ])
    sceneBanManager.listBannedAddresses.mockResolvedValueOnce([wallet])
    accessGate.getAccessState.mockRejectedValueOnce(new Error('timeout'))
    livekit.removeParticipant.mockRejectedValueOnce(new Error('not_found'))
    await jest.advanceTimersByTimeAsync(5000)
    expect(livekit.removeParticipant).toHaveBeenCalledTimes(1)
    expect(livekit.removeParticipant).toHaveBeenCalledWith(room, wallet, expect.any(Date))
    expect(spawn).toHaveBeenCalledTimes(1)
  })
  it('should close the audience room when access is removed', async () => {
    await jest.advanceTimersByTimeAsync(5000)
    manager.getLatestAccessByPlaceId.mockResolvedValueOnce(null)
    await jest.advanceTimersByTimeAsync(5000)
    expect(kill).toHaveBeenCalled()
    expect(livekit.deleteRoom).toHaveBeenCalledWith(room)
  })
  it('should skip a slow renewal without killing the relay', async () => {
    await jest.advanceTimersByTimeAsync(5000)
    worlds.isWorldPublic.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(true), 5100)))
    await jest.advanceTimersByTimeAsync(10100)
    expect(write).toHaveBeenCalledTimes(1)
    expect(kill).not.toHaveBeenCalled()
  })
  it('should drain ongoing checks without deleting rooms during shutdown', async () => {
    let resolveCheck: (allowed: boolean) => void
    worlds.isWorldPublic.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve
        })
    )
    await jest.advanceTimersByTimeAsync(5000)
    const stopping = relay[STOP_COMPONENT]()
    resolveCheck(false)
    await stopping
    expect(livekit.deleteRoom).not.toHaveBeenCalled()
  })
})
