import { createWorldsComponent } from '../../src/adapters/worlds'
import { PermissionType } from '../../src/types/worlds.type'
import { InvalidRequestError, ServiceUnavailableError } from '../../src/types/errors'

describe('WorldComponent', () => {
  const mockFetch = jest.fn()
  let worldsComponent: Awaited<ReturnType<typeof createWorldsComponent>>

  beforeEach(async () => {
    jest.clearAllMocks()

    const mockConfig = {
      requireString: jest.fn().mockImplementation((key) => {
        const values = {
          WORLD_CONTENT_URL: 'https://world-content.test'
        }
        return Promise.resolve(values[key] || '')
      }),
      getString: jest.fn(),
      getNumber: jest.fn(),
      requireNumber: jest.fn()
    }

    const mockLogs = {
      getLogger: jest.fn().mockReturnValue({
        log: jest.fn(),
        warn: jest.fn(),
        info: jest.fn()
      })
    }

    const mockCachedFetch = {
      cache: jest.fn().mockImplementation(() => ({
        fetch: mockFetch,
        delete: jest.fn()
      }))
    }

    worldsComponent = await createWorldsComponent({
      config: mockConfig,
      cachedFetch: mockCachedFetch,
      fetch: { fetch: mockFetch },
      logs: mockLogs
    })
  })

  describe('hasWorldOwnerPermission', () => {
    it('should throw an error when no world name is provided', async () => {
      await expect(worldsComponent.hasWorldOwnerPermission('authAddress', '')).rejects.toThrow(
        'Invalid world name: , should end with .dcl.eth or .eth'
      )

      await expect(worldsComponent.hasWorldOwnerPermission('authAddress', '')).rejects.toBeInstanceOf(
        InvalidRequestError
      )
    })

    it("should throw an error when world name doesn't end with .eth", async () => {
      await expect(worldsComponent.hasWorldOwnerPermission('authAddress', 'myworld')).rejects.toThrow(
        'Invalid world name: myworld, should end with .dcl.eth or .eth'
      )
      await expect(worldsComponent.hasWorldOwnerPermission('authAddress', 'myworld')).rejects.toThrow(
        new InvalidRequestError('Invalid world name: myworld, should end with .dcl.eth or .eth')
      )
    })

    describe('when two domains share a label', () => {
      let ensOwner: string
      let dclOwner: string

      beforeEach(() => {
        ensOwner = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        dclOwner = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
        mockFetch.mockImplementation(async (url) => {
          if (url === 'https://world-content.test/world/myworld.eth/permissions') return { owner: ensOwner }
          if (url === 'https://world-content.test/world/myworld.dcl.eth/permissions') return { owner: dclOwner }
          throw new Error('Unexpected owner lookup')
        })
      })

      it('should recognize only the ENS owner for the ENS domain regardless of case', async () => {
        await expect(worldsComponent.hasWorldOwnerPermission(ensOwner.toUpperCase(), 'MyWorld.ETH')).resolves.toBe(true)
        await expect(worldsComponent.hasWorldOwnerPermission(dclOwner, 'myworld.eth')).resolves.toBe(false)
      })

      it('should recognize only the DCL owner for the DCL domain', async () => {
        await expect(worldsComponent.hasWorldOwnerPermission(dclOwner, 'myworld.dcl.eth')).resolves.toBe(true)
        await expect(worldsComponent.hasWorldOwnerPermission(ensOwner, 'myworld.dcl.eth')).resolves.toBe(false)
      })
    })

    describe.each([undefined, {}, { owner: 'invalid' }])('when ownership cannot be verified with %j', (response) => {
      beforeEach(() => {
        mockFetch.mockResolvedValueOnce(response)
      })

      it('should report a retryable failure', async () => {
        await expect(worldsComponent.hasWorldOwnerPermission('authAddress', 'myworld.eth')).rejects.toThrow(
          ServiceUnavailableError
        )
      })
    })
  })

  describe('hasWorldStreamingPermission', () => {
    it('should return true when user is in streaming allowlist', async () => {
      const mockPermissionsWithAllowList = {
        permissions: {
          deployment: {
            type: 'allow-list',
            wallets: []
          },
          streaming: {
            type: PermissionType.AllowList,
            wallets: ['0xuseraddress', '0xotheraddress']
          }
        }
      }

      mockFetch.mockResolvedValueOnce(mockPermissionsWithAllowList)

      const result = await worldsComponent.hasWorldStreamingPermission('0xuseraddress', 'test-world')
      expect(result).toBe(true)
      expect(mockFetch).toHaveBeenCalledWith('https://world-content.test/world/test-world/permissions', {
        forceRefresh: undefined,
        ignoreFetchAbort: true
      })
    })

    it('should return false when user is not in streaming allowlist', async () => {
      const mockPermissionsWithoutUser = {
        permissions: {
          deployment: {
            type: 'allow-list',
            wallets: []
          },
          streaming: {
            type: PermissionType.AllowList,
            wallets: ['0xotheraddress']
          }
        }
      }

      mockFetch.mockResolvedValueOnce(mockPermissionsWithoutUser)

      const result = await worldsComponent.hasWorldStreamingPermission('0xuseraddress', 'test-world')
      expect(result).toBe(false)
    })

    it('should return false when streaming permissions are not allowlist type', async () => {
      const mockPermissionsWithOtherType = {
        permissions: {
          deployment: {
            type: 'allow-list',
            wallets: []
          },
          streaming: {
            type: 'other-type',
            wallets: ['0xUserAddress']
          }
        }
      }

      mockFetch.mockResolvedValueOnce(mockPermissionsWithOtherType)

      const result = await worldsComponent.hasWorldStreamingPermission('0xUserAddress', 'test-world')
      expect(result).toBe(false)
    })

    it('should return false when permissions are not available', async () => {
      mockFetch.mockResolvedValueOnce({})
      const result = await worldsComponent.hasWorldStreamingPermission('0xUserAddress', 'test-world')
      expect(result).toBe(false)
    })

    it('should match case-insensitively when allowlist wallets are stored in mixed case', async () => {
      mockFetch.mockResolvedValueOnce({
        permissions: {
          deployment: { type: PermissionType.AllowList, wallets: [] },
          streaming: {
            type: PermissionType.AllowList,
            wallets: ['0xUserAddress']
          }
        }
      })
      const result = await worldsComponent.hasWorldStreamingPermission('0xuseraddress', 'test-world')
      expect(result).toBe(true)
    })

    it('should match case-insensitively when the request address is in mixed case', async () => {
      mockFetch.mockResolvedValueOnce({
        permissions: {
          deployment: { type: PermissionType.AllowList, wallets: [] },
          streaming: {
            type: PermissionType.AllowList,
            wallets: ['0xuseraddress']
          }
        }
      })
      const result = await worldsComponent.hasWorldStreamingPermission('0xUSERADDRESS', 'test-world')
      expect(result).toBe(true)
    })
  })

  describe('hasWorldDeployPermission', () => {
    it('should return true when user is in deploy allowlist', async () => {
      const mockPermissionsWithAllowList = {
        permissions: {
          deployment: {
            type: PermissionType.AllowList,
            wallets: ['0xuseraddress', '0xotheraddress']
          },
          streaming: {
            type: PermissionType.AllowList,
            wallets: []
          }
        }
      }

      mockFetch.mockResolvedValueOnce(mockPermissionsWithAllowList)

      const result = await worldsComponent.hasWorldDeployPermission('0xuseraddress', 'test-world')
      expect(result).toBe(true)
    })

    it('should return false when user is not in deploy allowlist', async () => {
      const mockPermissionsWithoutUser = {
        permissions: {
          deployment: {
            type: 'allow-list',
            wallets: []
          },
          streaming: {
            type: PermissionType.AllowList,
            wallets: []
          }
        }
      }

      mockFetch.mockResolvedValueOnce(mockPermissionsWithoutUser)

      const result = await worldsComponent.hasWorldDeployPermission('0xuseraddress', 'test-world')
      expect(result).toBe(false)
    })

    it('should return false when permissions are not available', async () => {
      mockFetch.mockResolvedValueOnce({})
      const result = await worldsComponent.hasWorldDeployPermission('0xUserAddress', 'test-world')
      expect(result).toBe(false)
    })

    it('should return false when permissions are not allowlist type', async () => {
      const mockPermissionsWithOtherType = {
        owner: '0xUserAddress',
        permissions: {
          deployment: {
            type: 'other-type',
            wallets: ['0xUserAddress']
          },
          streaming: {
            type: PermissionType.AllowList,
            wallets: []
          }
        }
      }

      mockFetch.mockResolvedValueOnce(mockPermissionsWithOtherType)

      const result = await worldsComponent.hasWorldDeployPermission('0xUserAddress', 'test-world')
      expect(result).toBe(false)
    })

    it('should match case-insensitively when allowlist wallets are stored in mixed case', async () => {
      mockFetch.mockResolvedValueOnce({
        permissions: {
          deployment: {
            type: PermissionType.AllowList,
            wallets: ['0xUserAddress']
          },
          streaming: { type: PermissionType.AllowList, wallets: [] }
        }
      })
      const result = await worldsComponent.hasWorldDeployPermission('0xuseraddress', 'test-world')
      expect(result).toBe(true)
    })
  })

  describe('hasWorldAccessPermission', () => {
    describe('when auth address is the world owner', () => {
      beforeEach(() => {
        const mockPermissionsWithOwner = {
          owner: '0xOwnerAddress',
          permissions: {
            deployment: {
              type: 'allow-list',
              wallets: []
            },
            access: {
              type: PermissionType.AllowList,
              wallets: []
            }
          }
        }

        mockFetch.mockResolvedValueOnce(mockPermissionsWithOwner)
      })

      it('should return true (case insensitive)', async () => {
        const result = await worldsComponent.hasWorldAccessPermission('0xowneraddress', 'test-world')
        expect(result).toBe(true)
        expect(mockFetch).toHaveBeenCalledWith('https://world-content.test/world/test-world/permissions', {
          forceRefresh: undefined,
          ignoreFetchAbort: true
        })
      })
    })

    describe('when world access is unrestricted', () => {
      beforeEach(() => {
        const mockPermissionsWithUnrestricted = {
          owner: '0xSomeOtherOwner',
          permissions: {
            deployment: {
              type: 'allow-list',
              wallets: []
            },
            access: {
              type: PermissionType.Unrestricted
            }
          }
        }

        mockFetch.mockResolvedValueOnce(mockPermissionsWithUnrestricted)
      })

      it('should return true', async () => {
        const result = await worldsComponent.hasWorldAccessPermission('0xanyuser', 'test-world')
        expect(result).toBe(true)
        expect(mockFetch).toHaveBeenCalledWith('https://world-content.test/world/test-world/permissions', {
          forceRefresh: undefined,
          ignoreFetchAbort: true
        })
      })
    })

    describe('when world access is allowlist', () => {
      describe('and user wallet (lowercased) is in the lowercased allowlist', () => {
        beforeEach(() => {
          const mockPermissionsWithAllowList = {
            owner: '0xSomeOtherOwner',
            permissions: {
              deployment: {
                type: 'allow-list',
                wallets: []
              },
              access: {
                type: PermissionType.AllowList,
                wallets: ['0xuseraDdress', '0xotheraddress']
              }
            }
          }

          mockFetch.mockResolvedValueOnce(mockPermissionsWithAllowList)
        })

        it('should return true', async () => {
          const result = await worldsComponent.hasWorldAccessPermission('0xuseRaddress', 'test-world')
          expect(result).toBe(true)
          expect(mockFetch).toHaveBeenCalledWith('https://world-content.test/world/test-world/permissions', {
            forceRefresh: undefined,
            ignoreFetchAbort: true
          })
        })
      })

      describe('and user wallet is not in the allowlist', () => {
        beforeEach(() => {
          const mockPermissionsWithAllowList = {
            owner: '0xSomeOtherOwner',
            permissions: {
              deployment: {
                type: 'allow-list',
                wallets: []
              },
              access: {
                type: PermissionType.AllowList,
                wallets: ['0xotheraddress']
              }
            }
          }

          mockFetch.mockResolvedValueOnce(mockPermissionsWithAllowList)
        })

        it('should return false', async () => {
          const result = await worldsComponent.hasWorldAccessPermission('0xuseraddress', 'test-world')
          expect(result).toBe(false)
          expect(mockFetch).toHaveBeenCalledWith('https://world-content.test/world/test-world/permissions', {
            forceRefresh: undefined,
            ignoreFetchAbort: true
          })
        })
      })
    })

    describe('when world access is not allowlist nor unrestricted', () => {
      beforeEach(() => {
        const mockPermissionsWithOtherType = {
          owner: '0xSomeOtherOwner',
          permissions: {
            deployment: {
              type: 'allow-list',
              wallets: []
            },
            access: {
              type: 'other-type',
              wallets: ['0xUserAddress']
            }
          }
        }

        mockFetch.mockResolvedValueOnce(mockPermissionsWithOtherType)
      })

      it('should return false', async () => {
        const result = await worldsComponent.hasWorldAccessPermission('0xUserAddress', 'test-world')
        expect(result).toBe(false)
        expect(mockFetch).toHaveBeenCalledWith('https://world-content.test/world/test-world/permissions', {
          forceRefresh: undefined,
          ignoreFetchAbort: true
        })
      })
    })

    describe('when permissions are not available', () => {
      beforeEach(() => {
        mockFetch.mockResolvedValueOnce({})
      })

      it('should return false', async () => {
        const result = await worldsComponent.hasWorldAccessPermission('0xUserAddress', 'test-world')
        expect(result).toBe(false)
        expect(mockFetch).toHaveBeenCalledWith('https://world-content.test/world/test-world/permissions', {
          forceRefresh: undefined,
          ignoreFetchAbort: true
        })
      })
    })
  })
})
