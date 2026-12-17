import { ScenePermissionOptions } from '../types/scene-manager.type'
import { STOP_COMPONENT } from '@well-known-components/interfaces'
import { LRUCache } from 'lru-cache'
import { EthAddress, IPFSv2, SceneParcels } from '@dcl/schemas'
import { AppComponents } from '../types'
import {
  IWorldComponent,
  PermissionsOverWorld,
  PermissionType,
  WorldScene,
  ResolvedWorldScene,
  WorldSceneEntityMetadata
} from '../types/worlds.type'
import { getErrorMessage } from '../logic/errors'
import { InvalidRequestError, ServiceUnavailableError, StaleSceneDeploymentError } from '../types/errors'

const MAX_WORLD_PERMISSIONS_TTL_MS = 30000

export async function createWorldsComponent(
  components: Pick<AppComponents, 'config' | 'cachedFetch' | 'fetch' | 'logs'>
): Promise<IWorldComponent> {
  const { config, cachedFetch, fetch, logs } = components
  const logger = logs.getLogger('world-component')

  const worldContentUrl = await config.requireString('WORLD_CONTENT_URL')
  const gatekeeperToken = await config.requireString('COMMS_GATEKEEPER_AUTH_TOKEN')

  const sceneEntityMetadataCache = new LRUCache<string, WorldSceneEntityMetadata>({ max: 1000, ttl: 300000 })
  const requestTimeout = (await config.getNumber('WORLD_SCENE_REQUEST_TIMEOUT_MS')) ?? 5000
  const sceneCacheTtl = (await config.getNumber('WORLD_SCENE_CACHE_TTL_MS')) ?? 5000
  const parcelPermissionsCacheTtl = (await config.getNumber('WORLD_PARCEL_PERMISSIONS_CACHE_TTL_MS')) ?? 30000
  // lru-cache treats zero as no expiry, so revoked permissions could survive indefinitely.
  if (!Number.isSafeInteger(parcelPermissionsCacheTtl) || parcelPermissionsCacheTtl <= 0) {
    throw new Error('WORLD_PARCEL_PERMISSIONS_CACHE_TTL_MS must be a positive integer')
  }
  const permissionsTtl = Math.min(parcelPermissionsCacheTtl, MAX_WORLD_PERMISSIONS_TTL_MS)
  if (permissionsTtl !== parcelPermissionsCacheTtl) {
    logger.info('World permissions cache TTL limited for owner checks', {
      parcelTtlMs: parcelPermissionsCacheTtl,
      worldPermissionsTtlMs: permissionsTtl
    })
  }
  type StoredGrants = Pick<PermissionsOverWorld, 'permissions'> & { owner_included: false }
  const pendingGrants = new Map<string, Promise<StoredGrants | undefined>>()
  const freshOwners = new Map<string, Promise<string | null>>()
  const permissionsCache = cachedFetch.cache<PermissionsOverWorld>({
    ttl: permissionsTtl,
    allowStaleOnFetchRejection: false
  })
  const scenesCache = cachedFetch.cache<WorldScene>({ ttl: sceneCacheTtl, allowStaleOnFetchRejection: false })
  const aboutCache = cachedFetch.cache<{ configurations?: { scenesUrn?: string[] } }>({
    ttl: sceneCacheTtl,
    allowStaleOnFetchRejection: false
  })
  const parcelPermissionsCache = cachedFetch.cache<string[]>({
    ttl: parcelPermissionsCacheTtl,
    allowStaleOnFetchRejection: false
  })
  const permissionAddressesCache = cachedFetch.cache<string[]>({
    ttl: parcelPermissionsCacheTtl,
    allowStaleOnFetchRejection: false
  })

  async function fetchWorldJson<T>(
    url: string,
    options: RequestInit = {},
    allowNotFound = true
  ): Promise<T | undefined> {
    try {
      const response = await fetch.fetch(url, { ...options, signal: AbortSignal.timeout(requestTimeout) })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        if (response.status === 404 && allowNotFound) return undefined
        if (response.status === 400) throw new InvalidRequestError('Invalid world scene request')
        throw new ServiceUnavailableError('World scene verification is temporarily unavailable')
      }
      return await response.json()
    } catch (error) {
      if (error instanceof InvalidRequestError || error instanceof ServiceUnavailableError) throw error
      logger.warn('World scene lookup failed', { url, error: getErrorMessage(error) })
      throw new ServiceUnavailableError('World scene verification is temporarily unavailable')
    }
  }

  function permissionsUrl(worldName: string): string {
    return `${worldContentUrl}/world/${encodeURIComponent(worldName.toLowerCase())}/permissions`
  }

  async function fetchWorldActionPermissions(
    worldName: string,
    options?: ScenePermissionOptions
  ): Promise<PermissionsOverWorld | undefined> {
    // Invalidation removes the entry immediately. Let existing readers finish without
    // allowing their detached result to repopulate the cache or cancel a concurrent join.
    return permissionsCache.fetch(permissionsUrl(worldName), {
      forceRefresh: options?.skipCache,
      ignoreFetchAbort: true
    })
  }

  async function fetchWorldScenesAtParcel(worldName: string, pointer: string) {
    return fetchWorldJson<{ scenes: (WorldScene & { entity?: { timestamp?: number } })[] }>(
      `${worldContentUrl}/world/${encodeURIComponent(worldName.toLowerCase())}/scenes`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinates: [pointer] })
      }
    )
  }

  async function fetchWorldSceneByPointer(worldName: string, pointer: string): Promise<WorldScene | undefined> {
    return scenesCache.fetch(JSON.stringify(['pointer', worldName.toLowerCase(), pointer]), {
      context: async () => {
        const result = await fetchWorldScenesAtParcel(worldName, pointer)
        return result?.scenes?.find((scene) => scene.parcels?.includes(pointer))
      }
    })
  }

  async function fetchWorldSceneEntityMetadataById(entityId: string): Promise<WorldSceneEntityMetadata | undefined> {
    const cached = sceneEntityMetadataCache.get(entityId)
    if (cached) return cached
    const entity = await fetchWorldJson<{ metadata?: WorldSceneEntityMetadata }>(
      `${worldContentUrl}/contents/${encodeURIComponent(entityId)}`
    )
    // Content-addressed metadata is immutable; only successful metadata responses are cached here.
    if (entity?.metadata?.scene) sceneEntityMetadataCache.set(entityId, entity.metadata)
    return entity?.metadata?.scene ? entity.metadata : undefined
  }

  /**
   * Queries the exact active deployment in a world, without scanning its scene list.
   * @param worldName - World that must contain the deployment.
   * @param entityId - Requested deployment ID.
   * @returns The active scene, or undefined for a confirmed miss.
   * @throws ServiceUnavailableError when the upstream cannot verify membership.
   */
  async function fetchWorldSceneByEntityId(
    worldName: string,
    entityId: string,
    options?: ScenePermissionOptions
  ): Promise<WorldScene | undefined> {
    const id = entityId.toLowerCase()
    const world = worldName.toLowerCase()
    async function lookup(): Promise<WorldScene | undefined> {
      const result = await fetchWorldJson<{ scenes: WorldScene[] }>(
        `${worldContentUrl}/world/${encodeURIComponent(world)}/scenes?entity_id=${encodeURIComponent(id)}&limit=1`,
        {},
        !options?.skipCache
      )
      const scenes = result?.scenes
      if ((scenes === null || scenes === undefined) && !options?.skipCache) return undefined
      if (!Array.isArray(scenes) || (options?.skipCache && scenes.length > 1)) {
        throw new ServiceUnavailableError('World scene index returned an invalid result')
      }
      // Player lookups may locate the requested entity among multiple returned rows.
      const scene = options?.skipCache ? scenes[0] : scenes.find((candidate) => candidate.entityId.toLowerCase() === id)
      if (scene === undefined) return undefined
      const baseParcel = scene?.baseParcel ?? scene?.parcels?.[0]
      if (
        typeof scene?.entityId !== 'string' ||
        scene.entityId.toLowerCase() !== id ||
        !SceneParcels.validate({ base: baseParcel, parcels: scene.parcels })
      ) {
        throw new ServiceUnavailableError('World scene index returned invalid deployment metadata')
      }
      return { ...scene, baseParcel }
    }
    if (options?.skipCache) return lookup()
    return scenesCache.fetch(JSON.stringify(['entity', world, id]), { context: lookup })
  }

  /**
   * A fresh exact index miss may be a new deployment being indexed. Only retire a server
   * when its immutable entity and the active occupant of its base parcel establish ordering.
   */
  async function requireActiveServerScene(worldName: string, entityId: string): Promise<WorldScene> {
    const active = await fetchWorldSceneByEntityId(worldName, entityId, { skipCache: true })
    if (active) return active

    const requested = await fetchWorldJson<{ timestamp?: number; metadata?: WorldSceneEntityMetadata }>(
      `${worldContentUrl}/contents/${encodeURIComponent(entityId.toLowerCase())}`
    )
    const metadata = requested?.metadata
    const declaredWorld = metadata?.worldConfiguration?.name ?? metadata?.worldConfiguration?.dclName
    const timestamp = requested?.timestamp
    if (
      typeof declaredWorld === 'string' &&
      declaredWorld.toLowerCase() === worldName.toLowerCase() &&
      SceneParcels.validate(metadata?.scene) &&
      typeof timestamp === 'number' &&
      Number.isSafeInteger(timestamp) &&
      timestamp > 0
    ) {
      const base = metadata.scene.base
      const index = await fetchWorldScenesAtParcel(worldName, base)
      const occupant = Array.isArray(index?.scenes) && index.scenes.length === 1 ? index.scenes[0] : undefined
      const newerTimestamp = occupant?.entity?.timestamp
      if (
        typeof occupant?.worldName === 'string' &&
        occupant.worldName.toLowerCase() === worldName.toLowerCase() &&
        IPFSv2.validate(occupant.entityId) &&
        occupant.entityId.toLowerCase() !== entityId.toLowerCase() &&
        Array.isArray(occupant.parcels) &&
        occupant.parcels.includes(base) &&
        typeof newerTimestamp === 'number' &&
        Number.isSafeInteger(newerTimestamp) &&
        newerTimestamp > timestamp
      ) {
        throw new StaleSceneDeploymentError()
      }
    }
    throw new ServiceUnavailableError('Active world deployment cannot yet be verified')
  }

  async function fetchFreshOwner(worldName: string): Promise<string | null> {
    let status: number | undefined
    try {
      const response = await fetch.fetch(
        `${worldContentUrl}/internal/world/${encodeURIComponent(worldName.toLowerCase())}/owner`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${gatekeeperToken}` },
          redirect: 'error',
          signal: AbortSignal.timeout(requestTimeout)
        }
      )
      status = response.status
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error('World owner lookup failed')
      }
      const { owner } = await response.json()
      if (owner === null) return null
      if (typeof owner === 'string' && EthAddress.validate(owner)) return owner.toLowerCase()
      throw new TypeError('Invalid owner response')
    } catch (error) {
      // Error messages and request objects may include the service credential.
      logger.warn('Fresh world ownership lookup failed', {
        status: status ?? 'no response',
        errorClass: error instanceof Error ? error.constructor.name : 'Unknown'
      })
      throw new ServiceUnavailableError('World ownership is temporarily unavailable')
    }
  }

  async function hasWorldOwnerPermission(
    authAddress: string,
    worldName: string,
    options?: ScenePermissionOptions
  ): Promise<boolean> {
    if (!worldName.toLowerCase().endsWith('.eth')) {
      throw new InvalidRequestError(`Invalid world name: ${worldName}, should end with .dcl.eth or .eth`)
    }

    if (options?.skipCache) {
      const name = worldName.toLowerCase()
      let pending = freshOwners.get(name)
      if (!pending) {
        permissionsCache.delete(permissionsUrl(name))
        pending = fetchFreshOwner(name).finally(() => {
          freshOwners.delete(name)
          permissionsCache.delete(permissionsUrl(name))
        })
        freshOwners.set(name, pending)
      }
      // Share only the pending lookup. Each caller checks its own wallet.
      return (await pending) === authAddress.toLowerCase()
    }

    const permissions = await fetchWorldActionPermissions(worldName, options)
    // A valid ownerless response still allows independent admin and delegated permission checks.
    if (
      permissions?.owner === undefined &&
      permissions?.permissions?.access?.type &&
      permissions.permissions.deployment?.type &&
      permissions.permissions.streaming?.type
    ) {
      return false
    }

    if (!permissions || typeof permissions.owner !== 'string' || !EthAddress.validate(permissions.owner)) {
      permissionsCache.delete(permissionsUrl(worldName))
      throw new ServiceUnavailableError('World ownership is temporarily unavailable')
    }

    return permissions.owner.toLowerCase() === authAddress.toLowerCase()
  }

  /** Stored grants are independent of ownership. Never cache a partial response as a complete one. */
  async function readGrantPermissions(
    worldName: string,
    options?: ScenePermissionOptions
  ): Promise<(PermissionsOverWorld & { ownerUnavailable?: boolean }) | undefined> {
    try {
      return await fetchWorldActionPermissions(worldName, options)
    } catch (error) {
      if (!(error instanceof ServiceUnavailableError) || error.upstreamStatus !== 503) throw error
      const url = `${permissionsUrl(worldName)}?include_owner=false`
      let pending = pendingGrants.get(url)
      if (!pending || options?.skipCache) {
        pending = fetchWorldJson<StoredGrants>(url).finally(() => {
          if (pendingGrants.get(url) === pending) pendingGrants.delete(url)
        })
        pendingGrants.set(url, pending)
      }
      const stored = await pending
      if (stored?.owner_included !== false || !stored.permissions) throw error
      return { permissions: stored.permissions, ownerUnavailable: true }
    }
  }

  async function hasWorldStreamingPermission(
    authAddress: string,
    worldName: string,
    options?: ScenePermissionOptions
  ): Promise<boolean> {
    const permissionsOverWorld = await readGrantPermissions(worldName, options)
    const lowerAuthAddress = authAddress.toLowerCase()

    return (
      permissionsOverWorld?.permissions?.streaming.type === PermissionType.AllowList &&
      permissionsOverWorld.permissions.streaming.wallets.some((wallet) => wallet.toLowerCase() === lowerAuthAddress)
    )
  }

  async function hasWorldDeployPermission(
    authAddress: string,
    worldName: string,
    options?: ScenePermissionOptions
  ): Promise<boolean> {
    const permissionsOverWorld = await readGrantPermissions(worldName, options)
    const lowerAuthAddress = authAddress.toLowerCase()

    return (
      permissionsOverWorld?.permissions?.deployment.type === PermissionType.AllowList &&
      permissionsOverWorld.permissions.deployment.wallets.some((wallet) => wallet.toLowerCase() === lowerAuthAddress)
    )
  }

  /** Only cache complete ordered pages. All pages share the same request deadline. */
  async function readPermissionPages(
    url: string,
    field: 'parcels' | 'addresses',
    options: RequestInit = {}
  ): Promise<string[] | undefined> {
    const signal = AbortSignal.timeout(requestTimeout)
    const values = new Set<string>()
    let total: number | undefined
    try {
      do {
        const pageUrl = values.size ? `${url}?offset=${values.size}` : url
        const response = await fetch.fetch(pageUrl, { ...options, signal })
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined)
          if (field === 'parcels' && response.status === 404 && !values.size) return undefined
          throw new ServiceUnavailableError(`Failed to fetch permission ${field}: HTTP ${response.status}`)
        }
        const page: { total: number; parcels?: string[]; addresses?: string[] } = await response.json()
        const items = page[field] ?? []
        if (
          !Number.isSafeInteger(page.total) ||
          page.total < 0 ||
          !Array.isArray(items) ||
          (total !== undefined && total !== page.total) ||
          (!items.length && page.total > 0)
        ) {
          throw new ServiceUnavailableError('Incomplete world permissions')
        }
        total = page.total
        for (const item of items) {
          if (typeof item !== 'string' || !item || values.has(item) || values.size >= total) {
            throw new ServiceUnavailableError('Inconsistent world permissions')
          }
          values.add(item)
        }
      } while (values.size < total)
      return [...values]
    } catch (error) {
      if (error instanceof ServiceUnavailableError) throw error
      throw new ServiceUnavailableError('World permissions are temporarily unavailable')
    }
  }

  async function getWorldParcelPermissions(
    address: string,
    worldName: string,
    permissionName: string,
    options?: ScenePermissionOptions
  ): Promise<string[] | undefined> {
    return parcelPermissionsCache.fetch(
      JSON.stringify([worldName.toLowerCase(), address.toLowerCase(), permissionName]),
      {
        forceRefresh: options?.skipCache,
        context: async () => {
          const url = `${worldContentUrl}/world/${encodeURIComponent(worldName.toLowerCase())}/permissions/${encodeURIComponent(permissionName)}/address/${encodeURIComponent(address.toLowerCase())}/parcels`
          return readPermissionPages(url, 'parcels')
        }
      }
    )
  }

  /**
   * Fetches all addresses that have the given permission over the specified parcels in a world.
   * Uses `POST /world/:world_name/permissions/:permission_name/parcels` with `{ parcels }`.
   */
  async function getWorldParcelPermissionAddresses(
    worldName: string,
    permissionName: string,
    parcels: string[]
  ): Promise<string[]> {
    return permissionAddressesCache.fetch(
      JSON.stringify([worldName.toLowerCase(), permissionName, [...new Set(parcels)].sort()]),
      {
        context: async () => {
          if (parcels.length === 0) {
            return []
          }

          const url = `${worldContentUrl}/world/${encodeURIComponent(worldName.toLowerCase())}/permissions/${encodeURIComponent(permissionName)}/parcels`
          return readPermissionPages(url, 'addresses', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parcels })
          })
        }
      }
    )
  }

  /**
   * Fetches the scene entity ID for a world from its about endpoint.
   * Parses the first entry in configurations.scenesUrn to extract the content hash.
   * @throws InvalidRequestError if the request fails, no scenes exist, or the URN format is invalid.
   */
  async function fetchWorldSceneId(worldName: string): Promise<string> {
    const url = `${worldContentUrl}/world/${encodeURIComponent(worldName.toLowerCase())}/about`
    const about = await aboutCache.fetch(url, {
      context: () => fetchWorldJson<{ configurations?: { scenesUrn?: string[] } }>(url)
    })

    const scenesUrn = about?.configurations?.scenesUrn
    if (!scenesUrn || scenesUrn.length === 0) {
      throw new InvalidRequestError(`No scenes found for world ${worldName}`)
    }

    if (scenesUrn.length !== 1) {
      throw new InvalidRequestError(`A parcel is required to resolve a scene in multi-scene world ${worldName}`)
    }
    const urnMatch = scenesUrn[0].match(/^urn:decentraland:entity:([^?]+)/)
    if (!urnMatch) {
      throw new InvalidRequestError(`Invalid scene URN format for world ${worldName}: ${scenesUrn[0]}`)
    }

    return urnMatch[1]
  }

  async function hasWorldAccessPermission(authAddress: string, worldName: string): Promise<boolean> {
    const permissionsOverWorld = await readGrantPermissions(worldName)
    const { permissions, owner } = permissionsOverWorld ?? {}

    const allowed =
      owner?.toLowerCase() === authAddress.toLowerCase() ||
      permissions?.access.type === PermissionType.Unrestricted ||
      (permissions?.access.type === PermissionType.AllowList &&
        permissions.access.wallets.some((wallet) => wallet.toLowerCase() === authAddress.toLowerCase()))
    // A restricted world might still be accessible to its owner. A provider outage
    // cannot establish that this wallet is not the owner.
    if (!allowed && permissionsOverWorld?.ownerUnavailable) {
      throw new ServiceUnavailableError('World ownership is temporarily unavailable')
    }
    return allowed
  }

  /**
   * Resolves legacy world-name scene IDs and canonicalizes world content IDs before authorization.
   * @param worldName - World whose scene is requested.
   * @param sceneId - Content ID or legacy world name.
   * @param parcel - Requested parcel, required to disambiguate multi-scene worlds.
   * @param options - Joins may use old metadata to locate the current deployment with the same world and footprint.
   * @returns The canonical scene ID and verified parcel, reusable for place authorization without another scene lookup.
   * @throws InvalidRequestError when the scene does not belong to the requested world or parcel.
   * @throws ServiceUnavailableError when the upstream cannot verify the scene.
   */
  async function resolveWorldScene(
    worldName: string,
    sceneId: string,
    parcel?: string,
    options?: { allowPreviousDeployment?: boolean }
  ): Promise<ResolvedWorldScene> {
    const isLegacyName = sceneId.toLowerCase().endsWith('.eth')
    try {
      if (parcel) {
        const scene = await fetchWorldSceneByPointer(worldName, parcel)
        if (!scene) throw new InvalidRequestError(`No active scene at ${parcel} in world ${worldName}`)
        if (!isLegacyName && scene.entityId.toLowerCase() !== sceneId.toLowerCase()) {
          if (options?.allowPreviousDeployment) {
            const metadata = await fetchWorldSceneEntityMetadataById(sceneId.toLowerCase())
            const declaredWorld = metadata?.worldConfiguration?.name ?? metadata?.worldConfiguration?.dclName
            if (
              declaredWorld?.toLowerCase() === worldName.toLowerCase() &&
              SceneParcels.validate(metadata?.scene) &&
              metadata.scene.parcels.includes(parcel) &&
              metadata.scene.parcels.length === scene.parcels.length &&
              metadata.scene.parcels.every((value) => scene.parcels.includes(value))
            ) {
              // Metadata is only a location hint, never proof that the requested old ID was deployed.
              return { sceneId: scene.entityId.toLowerCase(), parcel }
            }
          }
          throw new InvalidRequestError(`Scene ${sceneId} is not active at ${parcel} in world ${worldName}`)
        }
        return { sceneId: scene.entityId.toLowerCase(), parcel }
      }
      if (!isLegacyName && options?.allowPreviousDeployment) {
        const active = await fetchWorldSceneByEntityId(worldName, sceneId)
        if (active?.baseParcel) return { sceneId: active.entityId.toLowerCase(), parcel: active.baseParcel }
        const metadata = await fetchWorldSceneEntityMetadataById(sceneId.toLowerCase())
        if (SceneParcels.validate(metadata?.scene)) {
          return resolveWorldScene(worldName, sceneId, metadata.scene.base, options)
        }
        throw new InvalidRequestError(`Scene ${sceneId} cannot be resolved in world ${worldName}`)
      }
      const entityId = isLegacyName ? await fetchWorldSceneId(worldName) : sceneId
      const scene = await fetchWorldSceneByEntityId(worldName, entityId)
      if (!scene?.baseParcel) throw new InvalidRequestError(`Scene ${sceneId} is not active in world ${worldName}`)
      return { sceneId: scene.entityId.toLowerCase(), parcel: scene.baseParcel }
    } catch (error) {
      logger.warn('Failed to resolve world scene', {
        worldName,
        sceneId,
        parcel: parcel || '',
        error: getErrorMessage(error)
      })
      if (error instanceof InvalidRequestError) throw error
      if (error instanceof ServiceUnavailableError) throw error
      throw new ServiceUnavailableError(`Scene verification is temporarily unavailable for world ${worldName}`)
    }
  }

  /** Resolves only the ID for operations that do not need a place. */
  async function resolveWorldSceneId(
    worldName: string,
    sceneId: string,
    parcel?: string,
    options?: { allowPreviousDeployment?: boolean }
  ): Promise<string> {
    if (!parcel && sceneId.toLowerCase().endsWith('.eth')) return (await fetchWorldSceneId(worldName)).toLowerCase()
    return (await resolveWorldScene(worldName, sceneId, parcel, options)).sceneId
  }

  return {
    requireActiveServerScene,
    resolveWorldSceneId,
    resolveWorldScene,
    [STOP_COMPONENT]: async () => {
      permissionsCache.clear()
      sceneEntityMetadataCache.clear()
      scenesCache.clear()
      aboutCache.clear()
      parcelPermissionsCache.clear()
      permissionAddressesCache.clear()
    },
    fetchWorldSceneByEntityId,
    fetchWorldActionPermissions,
    fetchWorldSceneByPointer,
    fetchWorldSceneEntityMetadataById,
    fetchWorldSceneId,
    hasWorldOwnerPermission,
    hasWorldStreamingPermission,
    hasWorldDeployPermission,
    async isWorldPublic(worldName: string) {
      const policy = await fetchWorldJson<StoredGrants>(`${permissionsUrl(worldName)}?include_owner=false`)
      return policy?.owner_included === false && policy.permissions?.access?.type === PermissionType.Unrestricted
    },
    hasWorldAccessPermission,
    getWorldParcelPermissions,
    getWorldParcelPermissionAddresses
  }
}
