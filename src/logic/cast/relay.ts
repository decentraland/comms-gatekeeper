import { START_COMPONENT, STOP_COMPONENT } from '@well-known-components/interfaces'
import { LRUCache } from 'lru-cache'
import { spawn } from 'node:child_process'
import { EthAddress, RoomType } from '@dcl/schemas'
import { AppComponents } from '../../types'
import { getStreamAccessExpirationTime } from '../time'

const publisher = 'stream:cast-relay'
const interval = 5000

type Dependencies = Pick<
  AppComponents,
  | 'metrics'
  | 'config'
  | 'logs'
  | 'livekit'
  | 'places'
  | 'worlds'
  | 'sceneStreamAccessManager'
  | 'accessGate'
  | 'sceneBanManager'
>

/** Reconcile isolated rooms across restarts. The child stops after 15 seconds without renewed authorization. */
export function createCastRelay({
  metrics,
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
  const pending = new Map<string, Promise<void>>()
  const retries = new LRUCache<string, number>({ max: 1000, ttl: 30000 })
  const firstSeen = new LRUCache<string, number>({ max: 1000 })
  const checked = new LRUCache<string, boolean>({ max: 5000, ttl: 6500 })
  const processes = new Set<Promise<void>>()
  let listing: Promise<void> | undefined
  let maxRelays = 8
  let binaryRetryAt = 0

  async function retire(room: string) {
    close(room)
    if (timer) await livekit.deleteRoom(room)
  }

  async function verifyViewer(
    room: string,
    identity: string,
    sid: string,
    banned: Set<string>
  ): Promise<'approved' | 'denied' | 'unavailable'> {
    if (!timer) return 'unavailable'
    const key = identity + ':' + sid
    if (!banned.has(identity.toLowerCase())) {
      if (sid && checked.has(key)) return 'approved'
      try {
        const { isBanned, isDenylisted } = await accessGate.getAccessState({ address: identity })
        if (!isBanned && !isDenylisted) {
          if (sid) checked.set(key, true)
          return 'approved'
        }
      } catch {
        logger.warn('Cast viewer verification failed', { room })
        return 'unavailable'
      }
    }
    checked.delete(key)
    if (timer) {
      try {
        await livekit.removeParticipant(room, identity, new Date())
      } catch {
        logger.warn('Cast viewer removal failed', { room })
      }
    }
    return 'denied'
  }

  function close(room: string) {
    const child = workers.get(room)
    workers.delete(room)
    if (!child) return
    const forceStop = setTimeout(() => child.kill('SIGKILL'), 5000)
    child.once('exit', () => clearTimeout(forceStop))
    child.kill()
  }

  async function reconcile(room: string, binary: string) {
    const match = /^cast-view:([\w.-]+):([\w.-]+)$/.exec(room)
    if (!match) return
    const [, placeId, accessId] = match
    const started = Date.now()
    const worker = workers.get(room)
    const participants = await livekit.listRoomParticipants(room, true)
    // LiveKit enforces a single publisher identity if replicas race at startup.
    const remote = participants.find((p) => p.identity === publisher)
    if (!worker && remote) {
      // Allow a different task to own this room. A new join with the same identity
      // atomically replaces a stale publisher without racing a remove-by-name call.
      const key = room + ':' + remote.sid
      const last = Number(remote.attributes?.relayHeartbeat) || Number(remote.joinedAt) * 1000 || firstSeen.get(key)
      if (!last) {
        firstSeen.set(key, Date.now())
        return
      }
      if (Date.now() - last < 15000) return
    }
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
      return retire(room)

    const source = access.room_id
    const metadata = livekit.getRoomMetadataFromRoomName(source)
    const place = await places.getPlaceById(placeId)
    if (place.id !== placeId) return retire(room)
    if (place.world || place.world_name || metadata.roomType === RoomType.WORLD) {
      if (
        !place.world_name ||
        metadata.roomType !== RoomType.WORLD ||
        metadata.worldName?.toLowerCase() !== place.world_name.toLowerCase() ||
        !(await worlds.isWorldPublic(place.world_name))
      ) {
        return retire(room)
      }
    } else if (metadata.roomType !== RoomType.SCENE) return retire(room)

    const banned = new Set(await sceneBanManager.listBannedAddresses(placeId))
    // Bound outstanding moderation reads per room. A failed viewer cannot abort another room.
    let approved = false
    let unavailable = false
    for (let i = 0; i < viewers.length && timer; i += 8) {
      const batch = await Promise.all(viewers.slice(i, i + 8).map((p) => verifyViewer(room, p.identity, p.sid, banned)))
      approved ||= batch.includes('approved')
      unavailable ||= batch.includes('unavailable')
    }
    // Let the watchdog cover temporary outages. Only confirmed denials warrant immediate shutdown.
    if (!approved) {
      if (!unavailable) close(room)
      return
    }
    if (!timer || Date.now() - started >= interval || workers.get(room) !== worker) return
    if (worker) {
      worker.stdin?.write('renew\n')
      return
    }
    if (processes.size >= maxRelays || retries.has(room) || Date.now() < binaryRetryAt) return
    // An unexpired link alone should never create an empty scene or a media process.
    const sources = await livekit.listRoomParticipants(source, true)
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
          canUpdateOwnMetadata: true,
          cast: [publisher]
        },
        false,
        { role: 'streamer', displayName: 'Cast' }
      )
    ])
    if (!timer || Date.now() - started >= interval || !(Date.now() < getStreamAccessExpirationTime(access))) return
    if (processes.size >= maxRelays || Date.now() < binaryRetryAt) return
    // Pass only per-room tokens via stdin. Never inherit service secrets or put JWTs in argv.
    const child = spawn(binary, [], { env: {}, stdio: ['pipe', 'ignore', 'ignore'] })
    workers.set(room, child)
    metrics.increment('dcl_cast_relay_spawns_total')
    let finish!: () => void
    const ended = new Promise<void>((resolve) => {
      finish = resolve
    })
    processes.add(ended)
    metrics.observe('dcl_cast_relays_active', {}, processes.size)
    function cleanup(code: number | null, signal: string | null, reason: string) {
      if (!processes.delete(ended)) return
      if (workers.get(room) === child) {
        workers.delete(room)
        if (code !== 0) retries.set(room, Date.now())
      }
      finish()
      metrics.increment('dcl_cast_relay_exits_total')
      metrics.observe('dcl_cast_relays_active', {}, processes.size)
      logger.info('Cast relay exited', { room, reason, code: String(code), signal: String(signal) })
    }
    child.once('exit', (code, signal) => cleanup(code, signal, 'process_exit'))
    child.once('error', () => {
      binaryRetryAt = Date.now() + 30000
      logger.error('Cast relay spawn failed', { room })
      cleanup(null, null, 'spawn_error')
    })
    child.stdin.on('error', () => {
      if (workers.get(room) === child) close(room)
    })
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

  async function discover(binary: string) {
    try {
      const rooms = new Set(await livekit.listBroadcastRooms())
      if (!timer) return
      for (const room of workers.keys()) if (!rooms.has(room)) close(room)
      for (const room of rooms) {
        if (pending.has(room)) continue
        const work = reconcile(room, binary)
          .catch(() => logger.warn('Cast relay check failed, withholding renewal', { room }))
          .finally(() => pending.delete(room))
        pending.set(room, work)
      }
    } catch {
      logger.warn('Cast room discovery failed, withholding renewals')
    }
  }

  return {
    async [START_COMPONENT]() {
      const binary = await config.getString('CAST_RELAY_BIN')
      if (!binary) {
        logger.error('CAST_RELAY_BIN is missing, Cast playback is unavailable')
        return
      }
      const limit = await config.getNumber('CAST_MAX_RELAYS')
      if (limit !== undefined && Number.isSafeInteger(limit) && limit > 0) maxRelays = limit
      timer = setInterval(() => {
        if (!listing)
          listing = discover(binary).finally(() => {
            listing = undefined
          })
      }, interval)
    },
    async [STOP_COMPONENT]() {
      clearInterval(timer)
      timer = undefined
      for (const room of workers.keys()) close(room)
      await listing
      await Promise.allSettled(pending.values())
      await Promise.all(processes)
    }
  }
}
