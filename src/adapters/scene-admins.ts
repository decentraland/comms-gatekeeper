import { AppComponents, SceneAdmin } from '../types'
import { ISceneAdmins } from '../types/scene.type'
import { PlaceSummary } from '../types/places.type'
import { LandsParcelOperatorsResponse } from './lands'

export async function createSceneAdminsComponent(
  components: Pick<AppComponents, 'worlds' | 'lands' | 'sceneAdminManager' | 'places'>
): Promise<ISceneAdmins> {
  const { worlds, lands, sceneAdminManager, places } = components
  const { fetchWorldActionPermissions, getWorldParcelPermissionAddresses } = worlds
  const { getLandOperators } = lands

  async function getAdminsAndExtraAddresses(
    place: PlaceSummary,
    admin?: string
  ): Promise<{
    admins: Set<SceneAdmin>
    extraAddresses: Set<string>
    addresses: Set<string>
    partial?: boolean
  }> {
    const sceneAdminFilters = {
      place_id: place.id,
      admin: admin
    }

    const admins = await sceneAdminManager.listActiveAdmins(sceneAdminFilters)

    let partial = false
    const extraAddresses = new Set<string>()
    let landActionPermissions: LandsParcelOperatorsResponse | undefined

    if (place.world) {
      const worldName = place.world_name!

      const [positions, worldPermissions] = await Promise.all([
        place.positions ?? places.getPlaceById(place.id).then((fullPlace) => fullPlace.positions),
        fetchWorldActionPermissions(worldName)
      ])

      if (worldPermissions?.owner) {
        extraAddresses.add(worldPermissions.owner.toLowerCase())
      }

      const permissions = ['deployment', 'streaming'] as const
      const results = await Promise.allSettled(
        permissions.map((permission) => getWorldParcelPermissionAddresses(worldName, permission, positions))
      )
      for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') {
          for (const address of result.value) extraAddresses.add(address.toLowerCase())
          continue
        }

        partial = true
        // The flat wallet lists also include grants on unrelated parcels.
        for (const [address, grants] of Object.entries(worldPermissions?.summary ?? {})) {
          if (grants.some((grant) => grant.permission === permissions[index] && grant.world_wide === true)) {
            extraAddresses.add(address.toLowerCase())
          }
        }
      }
    } else {
      landActionPermissions = await getLandOperators(place.base_position)
    }

    if (landActionPermissions) {
      extraAddresses.add(landActionPermissions.owner.toLowerCase())
      if (landActionPermissions.operator) {
        extraAddresses.add(landActionPermissions.operator.toLowerCase())
      }
      if (landActionPermissions.updateOperator) {
        extraAddresses.add(landActionPermissions.updateOperator.toLowerCase())
      }
      landActionPermissions.updateManagers.forEach((operator) => extraAddresses.add(operator.toLowerCase()))
      landActionPermissions.approvedForAll.forEach((operator) => extraAddresses.add(operator.toLowerCase()))
    }

    return {
      ...(partial && { partial }),
      admins: new Set(admins),
      extraAddresses,
      addresses: new Set([...admins.map((admin) => admin.admin), ...extraAddresses])
    }
  }

  return {
    getAdminsAndExtraAddresses
  }
}
