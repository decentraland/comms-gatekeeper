import { InvalidRequestError, NotFoundError, UnauthorizedError } from '../../../types/errors'
import { HandlerContextWithPath } from '../../../types'
import { validate } from '../../../logic/utils'
import { AddSceneAdminRequestBody } from './schemas'

export async function addSceneAdminHandler(
  ctx: Pick<
    HandlerContextWithPath<
      | 'fetch'
      | 'sceneAdminManager'
      | 'logs'
      | 'config'
      | 'sceneManager'
      | 'places'
      | 'names'
      | 'sceneBans'
      | 'roomMetadataSync'
      | 'livekit',
      '/scene-admin'
    >,
    'components' | 'request' | 'verification' | 'url' | 'params'
  >
) {
  const {
    components: { sceneAdminManager, sceneManager, places, names, sceneBans, roomMetadataSync, livekit },
    request,
    verification
  } = ctx

  const { resolveScenePlace } = places
  const { getUserScenePermissions, isSceneOwnerOrAdmin } = sceneManager

  if (!verification?.auth) {
    throw new UnauthorizedError('Authentication required')
  }

  const payload: AddSceneAdminRequestBody = await request.json()
  const { admin, name } = payload

  const {
    sceneId,
    parcel,
    realm: { serverName, hostname }
  } = await validate(ctx)

  const isWorld = !!hostname?.includes('worlds-content-server')
  const authenticatedAddress = verification.auth
  if (!sceneId) throw new InvalidRequestError('Access denied, invalid signed-fetch request, no sceneId')
  const { sceneId: resolvedSceneId, place } = await resolveScenePlace(sceneId, isWorld ? serverName : undefined, parcel)

  const isOwnerOrAdmin = await isSceneOwnerOrAdmin(place, authenticatedAddress, { skipCache: true })

  if (!isOwnerOrAdmin) {
    throw new UnauthorizedError('You do not have permission to add admins to this place')
  }

  let adminToAdd: string

  if (admin) {
    adminToAdd = admin.toLowerCase()
  } else {
    const nameOwner = await names.getNameOwner(name!)

    if (!nameOwner) {
      throw new NotFoundError(`Could not find the owner of the name ${name}`)
    }

    adminToAdd = nameOwner.toLowerCase()
  }

  const userToAddScenePermissions = await getUserScenePermissions(place, adminToAdd, { skipCache: true })

  if (
    userToAddScenePermissions.owner ||
    userToAddScenePermissions.admin ||
    userToAddScenePermissions.hasExtendedPermissions
  ) {
    throw new InvalidRequestError('Cannot add this address as an admin')
  }

  const isBanned = await sceneBans.isUserBanned(adminToAdd, {
    verifiedPlaceId: place.id,
    sceneId: resolvedSceneId,
    parcel: parcel,
    realmName: serverName,
    isWorld: isWorld
  })

  if (isBanned) {
    throw new InvalidRequestError('Cannot add this address as an admin because it is banned from this scene')
  }

  // Compute the room name before mutating the DB so a malformed-params throw
  // cannot leave the DB and LiveKit metadata out of sync.
  const roomName = livekit.getRoomName(serverName, { isWorld, sceneId: resolvedSceneId })

  await sceneAdminManager.addAdmin({
    place_id: place.id,
    admin: adminToAdd,
    added_by: authenticatedAddress.toLowerCase()
  })

  await roomMetadataSync.addAdmin(roomName, adminToAdd)

  return {
    status: 204
  }
}
