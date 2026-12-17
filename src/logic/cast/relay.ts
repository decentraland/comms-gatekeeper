import { START_COMPONENT, STOP_COMPONENT } from '@well-known-components/interfaces'
import { spawn } from 'node:child_process'
import { EthAddress, RoomType } from '@dcl/schemas'
import { AppComponents } from '../../types'
import { getStreamAccessExpirationTime } from '../time'

const publisher = 'stream:cast-relay'
const interval = 5000

type Dependencies = Pick<
  AppComponents,
  'config' | 'logs' | 'livekit' | 'places' | 'worlds' | 'sceneStreamAccessManager' | 'accessGate' | 'sceneBanManager'
>

/** Reconcile isolated rooms across restarts. The child stops after 15 seconds without renewed authorization. */
export function createCastRelay({
  config,
  logs,
  livekit,
  places,
  worlds,
  sceneStreamAccessManager,
  accessGate,
  sceneBanManager
}: Dependencies) {
  const logger = logs.getLogger('cast-relay')
  const workers = new Map<string, ReturnType<typeof spawn>>()
  let timer: NodeJS.Timeout | undefined
  let busy = false

  function close(room: string) {
    const child = workers.get(room)
    workers.delete(room)
    child?.kill()
  }

  async function reconcile(room: string, binary: string) {
    const match = /^cast-view:([\w.-]+):([\w.-]+)$/.exec(room)
    if (!match) return
    const [, placeId, accessId] = match
    const started = Date.now()
    const worker = workers.get(room)
    const participants = await livekit.listRoomParticipants(room)
    // LiveKit enforces a single publisher identity if replicas race at startup.
    if (!worker && participants.some((p) => p.identity === publisher)) return
    const viewers = participants.filter((p) => EthAddress.validate(p.identity))
    if (!viewers.length) return close(room)
    const access = await sceneStreamAccessManager.getLatestAccessByPlaceId(placeId)
    if (
      !access?.room_id ||
      !access.active ||
      access.id !== accessId ||
      access.place_id !== placeId ||
      !(Date.now() < getStreamAccessExpirationTime(access))
    )
      return close(room)

    const source = access.room_id
    const metadata = livekit.getRoomMetadataFromRoomName(source)
    const place = await places.getPlaceById(placeId)
    if (place.id !== placeId) return close(room)
    if (place.world || place.world_name || metadata.roomType === RoomType.WORLD) {
      if (
        !place.world_name ||
        metadata.roomType !== RoomType.WORLD ||
        metadata.worldName?.toLowerCase() !== place.world_name.toLowerCase() ||
        !(await worlds.isWorldPublic(place.world_name))
      ) {
        close(room)
        await livekit.deleteRoom(room)
        return
      }
    } else if (metadata.roomType !== RoomType.SCENE) return close(room)

    const banned = new Set(await sceneBanManager.listBannedAddresses(placeId))
    // Recheck existing connections, including clients reconnecting with an unexpired JWT.
    const approved = await Promise.all(
      viewers.map(async ({ identity }) => {
        const { isBanned, isDenylisted } = await accessGate.getAccessState({ address: identity })
        if (!isBanned && !isDenylisted && !banned.has(identity.toLowerCase())) return true
        await livekit.removeParticipant(room, identity, new Date())
        return false
      })
    )
    // Never renew with a policy decision older than a complete reconciliation period.
    if (!approved.some(Boolean) || !timer || Date.now() - started >= interval) return close(room)
    if (worker) {
      worker.stdin?.write('renew\n')
      return
    }
    // An unexpired link alone should never create an empty scene or a media process.
    const sources = await livekit.listRoomParticipants(source)
    const hasCastSource = sources.some(
      (p) => p.identity.startsWith(`stream:${accessId}:`) || p.identity.startsWith(`presentation-bot:${accessId}:`)
    )
    if (!hasCastSource && !sources.some((p) => p.identity.endsWith('-streamer'))) return
    // Resolve the exact OBS identity even when it will join after a browser streamer.
    const ingress = await livekit.getBroadcastIngress(access.ingress_id, source)
    if (!hasCastSource && !sources.some((p) => p.identity === ingress)) return
    const [reader, writer] = await Promise.all([
      livekit.generateCredentials(
        `cast-reader:${accessId}`,
        source,
        {
          hidden: true,
          canPublish: false,
          canPublishData: false,
          canSubscribe: true,
          canUpdateOwnMetadata: false,
          cast: []
        },
        false
      ),
      livekit.generateCredentials(
        publisher,
        room,
        {
          canPublish: true,
          canSubscribe: false,
          canPublishData: false,
          canUpdateOwnMetadata: false,
          cast: [publisher]
        },
        false,
        { role: 'streamer', displayName: 'Cast' }
      )
    ])
    if (!timer || Date.now() - started >= interval || !(Date.now() < getStreamAccessExpirationTime(access))) return
    // Pass only per-room tokens via stdin. Never inherit service secrets or put JWTs in argv.
    const child = spawn(binary, [], { env: {}, stdio: ['pipe', 'ignore', 'ignore'] })
    workers.set(room, child)
    function cleanup() {
      if (workers.get(room) === child) close(room)
    }
    child.once('exit', cleanup)
    child.once('error', () => {
      logger.warn('Unable to start Cast relay', { room })
      cleanup()
    })
    child.stdin.on('error', cleanup)
    child.stdin.write(
      JSON.stringify({
        URL: reader.url,
        Reader: reader.token,
        Publisher: writer.token,
        AccessID: accessId,
        Ingress: ingress
      }) + '\n'
    )
  }

  async function tick(binary: string) {
    if (busy) return
    busy = true
    try {
      const rooms = new Set(await livekit.listBroadcastRooms())
      for (const room of workers.keys()) if (!rooms.has(room)) close(room)
      await Promise.all(
        [...rooms].map(async (room) => {
          try {
            await reconcile(room, binary)
          } catch {
            close(room)
            logger.warn('Could not verify broadcast, stopping relay', { room })
          }
        })
      )
    } catch {
      for (const room of workers.keys()) close(room)
      logger.warn('Could not list broadcast rooms')
    } finally {
      busy = false
    }
  }

  return {
    async [START_COMPONENT]() {
      const binary = await config.getString('CAST_RELAY_BIN')
      if (binary) timer = setInterval(() => void tick(binary), interval)
    },
    async [STOP_COMPONENT]() {
      clearInterval(timer)
      timer = undefined
      for (const room of workers.keys()) close(room)
    }
  }
}
