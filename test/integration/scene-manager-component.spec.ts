import { ServiceUnavailableError } from '../../src/types/errors'
import { test } from '../components'
import { createSceneManagerComponent } from '../../src/adapters/scene-manager'
import { PlaceAttributes } from '../../src/types/places.type'
import { ISceneManager } from '../../src/types/scene-manager.type'

test('SceneManagerComponent', ({ stubComponents }) => {
  const testPlaceId = `place-id-test`
  const testAddress = '0x123'
  const testParcel = '10,20'
  let sceneManager: ISceneManager
  let scenePlace: PlaceAttributes
  let worldPlace: PlaceAttributes

  beforeEach(async () => {
    stubComponents.worlds.hasWorldOwnerPermission.mockResolvedValue(false)
    stubComponents.worlds.hasWorldStreamingPermission.mockResolvedValue(false)
    stubComponents.worlds.hasWorldDeployPermission.mockResolvedValue(false)
    stubComponents.worlds.getWorldParcelPermissions.mockResolvedValue([])
    stubComponents.lands.getLandPermissions.mockResolvedValue({
      owner: false,
      operator: false,
      updateOperator: false,
      updateManager: false,
      approvedForAll: false
    })
    stubComponents.sceneAdminManager.isAdmin.mockResolvedValue(false)
    stubComponents.lands.hasLandLease.mockResolvedValue(false)

    sceneManager = await createSceneManagerComponent({
      worlds: stubComponents.worlds,
      lands: stubComponents.lands,
      sceneAdminManager: stubComponents.sceneAdminManager
    })

    scenePlace = {
      id: testPlaceId,
      world: false,
      positions: [testParcel]
    } as PlaceAttributes

    worldPlace = {
      id: testPlaceId,
      world: true,
      world_name: 'test-world',
      positions: [testParcel]
    } as PlaceAttributes
  })

  describe('isSceneOwner', () => {
    it('should return true when user has world owner permission', async () => {
      stubComponents.worlds.hasWorldOwnerPermission.mockResolvedValue(true)
      const result = await sceneManager.isSceneOwner(worldPlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return true when user has land owner permission', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: true,
        operator: false,
        updateOperator: false,
        updateManager: false,
        approvedForAll: false
      })
      const result = await sceneManager.isSceneOwner(scenePlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return false when user has no permissions', async () => {
      const result = await sceneManager.isSceneOwner(scenePlace, testAddress)
      expect(result).toBe(false)
    })
  })

  describe('getUserScenePermissions', () => {
    it('should return owner=true if user is the owner of a world', async () => {
      stubComponents.worlds.hasWorldOwnerPermission.mockResolvedValue(true)
      const result = await sceneManager.getUserScenePermissions(worldPlace, testAddress)
      expect(result).toEqual({
        owner: true,
        admin: false,
        hasExtendedPermissions: false,
        hasLandLease: false
      })
    })

    it('should return admin=true if user is an admin of a world', async () => {
      stubComponents.sceneAdminManager.isAdmin.mockResolvedValue(true)
      const result = await sceneManager.getUserScenePermissions(worldPlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: true,
        hasExtendedPermissions: false,
        hasLandLease: false
      })
    })

    it('should return hasExtendedPermissions=true if user has streaming permission for a world', async () => {
      stubComponents.worlds.hasWorldStreamingPermission.mockResolvedValue(true)
      const result = await sceneManager.getUserScenePermissions(worldPlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: true,
        hasLandLease: false
      })
    })

    it('should return hasExtendedPermissions=true if user has deploy permission for a world', async () => {
      stubComponents.worlds.hasWorldDeployPermission.mockResolvedValue(true)
      const result = await sceneManager.getUserScenePermissions(worldPlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: true,
        hasLandLease: false
      })
    })

    it('should return hasExtendedPermissions as true if user is an operator of a scene', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: true,
        updateOperator: false,
        updateManager: false,
        approvedForAll: false
      })

      const result = await sceneManager.getUserScenePermissions(scenePlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: true,
        hasLandLease: false
      })
    })

    it('should return hasExtendedPermissions as true if user is an update operator of a scene', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: true,
        updateManager: false,
        approvedForAll: false
      })

      const result = await sceneManager.getUserScenePermissions(scenePlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: true,
        hasLandLease: false
      })
    })

    it('should return hasExtendedPermissions as true if user is an update manager of a scene', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: false,
        updateManager: true,
        approvedForAll: false
      })

      const result = await sceneManager.getUserScenePermissions(scenePlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: true,
        hasLandLease: false
      })
    })

    it('should return hasExtendedPermissions as true if user is approved for all of a scene', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: false,
        updateManager: false,
        approvedForAll: true
      })

      const result = await sceneManager.getUserScenePermissions(scenePlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: true,
        hasLandLease: false
      })
    })

    it('should return all false if user has no privileges for a scene', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: false,
        updateManager: false,
        approvedForAll: false
      })

      const result = await sceneManager.getUserScenePermissions(scenePlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: false,
        hasLandLease: false
      })
    })

    it('should return all false if user has no privileges for a world', async () => {
      const result = await sceneManager.getUserScenePermissions(worldPlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: false,
        hasLandLease: false
      })
    })

    it('should return all false when getWorldParcelPermissions returns undefined (no permissions set, e.g. 404)', async () => {
      stubComponents.worlds.getWorldParcelPermissions.mockResolvedValue(undefined)
      const result = await sceneManager.getUserScenePermissions(worldPlace, testAddress)
      expect(result).toEqual({
        owner: false,
        admin: false,
        hasExtendedPermissions: false,
        hasLandLease: false
      })
    })
  })

  describe('isSceneOwnerOrAdmin', () => {
    it('should return true when user is owner', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: true,
        operator: false,
        updateOperator: false,
        updateManager: false,
        approvedForAll: false
      })
      const result = await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return true when user is admin', async () => {
      stubComponents.sceneAdminManager.isAdmin.mockResolvedValue(true)
      const result = await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return true when user has extended permissions from having world streaming permission', async () => {
      stubComponents.worlds.hasWorldStreamingPermission.mockResolvedValue(true)
      const result = await sceneManager.isSceneOwnerOrAdmin(worldPlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return true when user has extended permissions from having update manager permission', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: false,
        updateManager: true,
        approvedForAll: false
      })
      const result = await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return true when user has extended permissions from having operator permission', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: true,
        updateOperator: false,
        updateManager: false,
        approvedForAll: false
      })
      const result = await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return true when user has extended permissions from having update operator permission', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: true,
        updateManager: false,
        approvedForAll: false
      })
      const result = await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return true when user has extended permissions from having approved for all permission', async () => {
      stubComponents.lands.getLandPermissions.mockResolvedValue({
        owner: false,
        operator: false,
        updateOperator: false,
        updateManager: false,
        approvedForAll: true
      })
      const result = await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress)
      expect(result).toBe(true)
    })

    it('should return false when user has no permissions', async () => {
      const result = await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress)
      expect(result).toBe(false)
    })
  })
  describe('when ownership is unavailable', () => {
    beforeEach(() => {
      stubComponents.worlds.hasWorldOwnerPermission.mockRejectedValue(new ServiceUnavailableError('RPC outage'))
    })
    describe('and the caller has a database admin grant', () => {
      beforeEach(() => {
        stubComponents.sceneAdminManager.isAdmin.mockResolvedValue(true)
      })
      it('should authorize the caller without consulting the owner service', async () => {
        await expect(sceneManager.isSceneOwnerOrAdmin(worldPlace, testAddress)).resolves.toBe(true)
        expect(stubComponents.worlds.hasWorldOwnerPermission).not.toHaveBeenCalled()
      })
      it('should still require ownership verification for a moderation target', async () => {
        await expect(sceneManager.getUserScenePermissions(worldPlace, testAddress)).rejects.toThrow(
          ServiceUnavailableError
        )
      })
    })
    describe('and a scoped grant independently covers the place', () => {
      beforeEach(() => {
        stubComponents.worlds.getWorldParcelPermissions.mockImplementation(async (_, __, kind) =>
          kind === 'streaming' ? [testParcel] : []
        )
        stubComponents.worlds.hasWorldDeployPermission.mockRejectedValue(new ServiceUnavailableError('RPC outage'))
      })
      it('should honor the verified grant', async () => {
        await expect(sceneManager.isSceneOwnerOrAdmin(worldPlace, testAddress)).resolves.toBe(true)
      })
    })
    it('should fail closed without an independent grant', async () => {
      await expect(sceneManager.isSceneOwnerOrAdmin(worldPlace, testAddress)).rejects.toThrow(ServiceUnavailableError)
    })
  })
  describe('when an allowlist still contains a revoked wallet', () => {
    beforeEach(() => {
      stubComponents.worlds.hasWorldStreamingPermission.mockResolvedValue(true)
      stubComponents.worlds.hasWorldDeployPermission.mockResolvedValue(true)
      stubComponents.worlds.getWorldParcelPermissions.mockResolvedValue(undefined)
    })
    it('should not convert missing permission records into world-wide access', async () => {
      await expect(sceneManager.isSceneOwnerOrAdmin(worldPlace, testAddress)).resolves.toBe(false)
    })
    it('should bypass world permission caches for lasting grants', async () => {
      await sceneManager.isSceneOwnerOrAdmin(worldPlace, testAddress, { skipCache: true })
      expect(stubComponents.worlds.hasWorldOwnerPermission).toHaveBeenCalledWith(testAddress, worldPlace.world_name, {
        skipCache: true
      })
      expect(stubComponents.worlds.getWorldParcelPermissions).toHaveBeenCalledWith(
        testAddress,
        worldPlace.world_name,
        'deployment',
        { skipCache: true }
      )
    })
  })
  describe('when checking fresh Genesis permissions', () => {
    it('should refresh LAND and lease permissions and reuse the single LAND result', async () => {
      await sceneManager.isSceneOwnerOrAdmin(scenePlace, testAddress, { skipCache: true })
      expect(stubComponents.lands.getLandPermissions).toHaveBeenCalledWith(testAddress, scenePlace.positions, {
        skipCache: true
      })
      expect(stubComponents.lands.getLandPermissions).toHaveBeenCalledTimes(1)
      expect(stubComponents.lands.hasLandLease).toHaveBeenCalledWith(testAddress, scenePlace.positions, {
        skipCache: true
      })
    })
  })
})
