import { START_COMPONENT, STOP_COMPONENT } from '@well-known-components/interfaces'
import { spawn } from 'node:child_process'
import { RoomType } from '@dcl/schemas'
import { ParticipantInfo } from 'livekit-server-sdk'
import { createCastRelay } from '../../../src/logic/cast/relay'
import { createAccessGateMockedComponent } from '../../mocks/access-gate-mock'
import { createConfigMockedComponent } from '../../mocks/config-mock'
import { createLivekitMockedComponent } from '../../mocks/livekit-mock'
import { createLoggerMockedComponent } from '../../mocks/logger-mock'
import { createPlacesMockedComponent, createMockedWorldPlace } from '../../mocks/places-mock'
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
  let kill: jest.Mock
  let write: jest.Mock
  beforeEach(async () => {
    jest.useFakeTimers()
    kill = jest.fn()
    write = jest.fn()
    ;(spawn as jest.Mock).mockReturnValue({ kill, once: jest.fn(), stdin: { write, on: jest.fn() } })
    worlds = createWorldsMockedComponent()
    sceneBanManager = createSceneBanManagerMockedComponent({ listBannedAddresses: jest.fn().mockResolvedValue([]) })
    livekit = createLivekitMockedComponent({
      listBroadcastRooms: jest.fn().mockResolvedValue([room]),
      listRoomParticipants: jest
        .fn()
        .mockImplementation(async (name: string) => [
          new ParticipantInfo({ identity: name === room ? wallet : 'stream:access:publisher' })
        ]),
      getRoomMetadataFromRoomName: jest.fn().mockReturnValue({ roomType: RoomType.WORLD, worldName: 'name.eth' }),
      generateCredentials: jest.fn().mockResolvedValue({ url: 'wss://local', token: 'token' })
    })
    relay = createCastRelay({
      config: createConfigMockedComponent({ getString: jest.fn().mockResolvedValue('/test/relay') }),
      logs: createLoggerMockedComponent(),
      livekit,
      worlds,
      sceneBanManager,
      accessGate: createAccessGateMockedComponent(),
      places: createPlacesMockedComponent({
        getPlaceById: jest.fn().mockResolvedValue(createMockedWorldPlace({ id: 'place', world_name: 'name.eth' }))
      }),
      sceneStreamAccessManager: createSceneStreamAccessManagerMockedComponent({
        getLatestAccessByPlaceId: jest.fn().mockResolvedValue({
          active: true,
          id: 'access',
          room_id: 'source',
          place_id: 'place',
          created_at: Date.now()
        })
      })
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
})
