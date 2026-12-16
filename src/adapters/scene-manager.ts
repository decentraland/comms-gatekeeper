import { ServiceUnavailableError } from '../types/errors'
import { AppComponents } from '../types'
import { ISceneManager, ScenePermissionOptions, UserScenePermissions } from '../types/scene-manager.type'
import { PlaceAttributes } from '../types/places.type'

export async function createSceneManagerComponent(
  components: Pick<AppComponents, 'worlds' | 'lands' | 'sceneAdminManager'>
): Promise<ISceneManager> {
  const { worlds, lands, sceneAdminManager } = components

  const { hasWorldOwnerPermission, hasWorldStreamingPermission, hasWorldDeployPermission, getWorldParcelPermissions } =
    worlds
  const { getLandPermissions } = lands

  async function isSceneOwner(
    place: PlaceAttributes,
    address: string,
    options?: ScenePermissionOptions
  ): Promise<boolean> {
    const isWorld = place.world
    if (isWorld) {
      return await hasWorldOwnerPermission(address, place.world_name!, options)
    }
    const landParcelPermission = await getLandPermissions(address, place.positions, options)
    return landParcelPermission?.owner
  }

  async function hasWorldGrant(
    place: PlaceAttributes,
    address: string,
    options?: ScenePermissionOptions
  ): Promise<boolean> {
    const positions = new Set(place.positions)
    const worldName = place.world_name!
    async function hasPermission(kind: 'streaming' | 'deployment'): Promise<boolean> {
      const parcels = await getWorldParcelPermissions(address, worldName, kind, options)
      // A missing permission record never grants access. Scoped records stand on their own.
      if (!parcels) return false
      if (parcels.length) return parcels.some((parcel) => positions.has(parcel))
      return kind === 'streaming'
        ? hasWorldStreamingPermission(address, worldName, options)
        : hasWorldDeployPermission(address, worldName, options)
    }
    const grants = await Promise.allSettled([hasPermission('streaming'), hasPermission('deployment')])
    if (grants.some((grant) => grant.status === 'fulfilled' && grant.value)) return true
    if (grants.some((grant) => grant.status === 'rejected')) {
      throw new ServiceUnavailableError('World permissions are temporarily unavailable')
    }
    return false
  }

  async function getUserScenePermissions(
    place: PlaceAttributes,
    address: string,
    options?: ScenePermissionOptions
  ): Promise<UserScenePermissions> {
    const landParcelPermission = place.world ? undefined : await getLandPermissions(address, place.positions, options)
    const isOwner = place.world ? await isSceneOwner(place, address, options) : landParcelPermission?.owner
    const isAdmin = await sceneAdminManager.isAdmin(place.id, address)
    let hasExtendedPermissions = false
    let hasLandLease = false

    if (!isAdmin && place.world) {
      hasExtendedPermissions = await hasWorldGrant(place, address, options)
    } else if (!isAdmin && !place.world) {
      hasExtendedPermissions =
        landParcelPermission.operator ||
        landParcelPermission.updateOperator ||
        landParcelPermission.updateManager ||
        landParcelPermission.approvedForAll

      // Check for land lease permissions for Genesis City scenes
      if (!isOwner && !hasExtendedPermissions) {
        hasLandLease = await lands.hasLandLease(address, place.positions, options)
      }
    }

    return {
      owner: isOwner,
      admin: isAdmin,
      hasExtendedPermissions,
      hasLandLease
    }
  }

  async function isSceneOwnerOrAdmin(
    place: PlaceAttributes,
    authenticatedAddress: string,
    options?: ScenePermissionOptions
  ): Promise<boolean> {
    // A verified grant suffices for the caller. Target checks use getUserScenePermissions
    // and must still verify ownership before a ban or admin removal.
    if (place.world) {
      if (await sceneAdminManager.isAdmin(place.id, authenticatedAddress)) return true
      let unavailable: ServiceUnavailableError | undefined
      try {
        if (await isSceneOwner(place, authenticatedAddress, options)) return true
      } catch (error) {
        if (!(error instanceof ServiceUnavailableError)) throw error
        unavailable = error
      }
      if (await hasWorldGrant(place, authenticatedAddress, options)) return true
      if (unavailable) throw unavailable
      return false
    }

    const authenticatedUserScenePermissions = await getUserScenePermissions(place, authenticatedAddress, options)

    return (
      authenticatedUserScenePermissions.owner ||
      authenticatedUserScenePermissions.admin ||
      authenticatedUserScenePermissions.hasExtendedPermissions ||
      authenticatedUserScenePermissions.hasLandLease
    )
  }

  return {
    isSceneOwner,
    getUserScenePermissions,
    isSceneOwnerOrAdmin
  }
}
