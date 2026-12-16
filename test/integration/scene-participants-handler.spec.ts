import { ParticipantInfo } from 'livekit-server-sdk'
import { Entity, EntityType } from '@dcl/schemas'
import { test } from '../components'

test('GET /scene-participants', ({ components, stubComponents, spyComponents }) => {
  const mockParticipants = [
    { identity: '0x1234567890abcdef1234567890abcdef12345678', metadata: '{}' },
    { identity: '0xabcdef1234567890abcdef1234567890abcdef12', metadata: '{}' }
  ] as unknown as ParticipantInfo[]

  describe.each(['a%3Ab', 'a%0Ab', '%20'])('when the realm query is malformed (%s)', (realm) => {
    it('should reject the lookup before consulting LiveKit', async () => {
      const response = await components.localFetch.fetch(`/scene-participants?pointer=10,20&realm_name=${realm}`)
      expect(response.status).toBe(400)
      expect(stubComponents.livekit.getRoomInfo).not.toHaveBeenCalled()
    })
  })

  describe('when requesting participants for a scene room', () => {
    const pointer = '10,20'
    const realmName = 'main'
    const sceneId = 'bafkreiabc123456789scene'
    let mockEntity: Entity

    beforeEach(() => {
      mockEntity = {
        version: 'v3',
        id: sceneId,
        type: EntityType.SCENE,
        pointers: [pointer],
        timestamp: Date.now(),
        content: []
      }

      spyComponents.contentClient.fetchEntitiesByPointers.mockResolvedValue([mockEntity])
      stubComponents.livekit.getSceneRoomName.mockReturnValue(`scene-${realmName}:${sceneId}`)
    })

    afterEach(() => {
      spyComponents.contentClient.fetchEntitiesByPointers.mockReset()
    })

    describe('when room exists with participants', () => {
      beforeEach(() => {
        stubComponents.livekit.getRoomInfo.mockResolvedValue({ name: `scene-${realmName}:${sceneId}` } as any)
        stubComponents.livekit.listRoomParticipants.mockResolvedValue(mockParticipants)
      })

      it('should default an empty realm to main for pointer lookups', async () => {
        const response = await components.localFetch.fetch(`/scene-participants?pointer=${pointer}&realm_name=`)
        expect(response.status).toBe(200)
        expect(stubComponents.livekit.getSceneRoomName).toHaveBeenCalledWith('main', sceneId)
      })

      it('should return list of participant addresses', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?pointer=${pointer}&realm_name=${realmName}`
        )

        expect(response.status).toBe(200)

        const body = await response.json()
        expect(body).toEqual({
          ok: true,
          data: {
            addresses: ['0x1234567890abcdef1234567890abcdef12345678', '0xabcdef1234567890abcdef1234567890abcdef12']
          }
        })
        expect(spyComponents.contentClient.fetchEntitiesByPointers).toHaveBeenCalledWith([pointer])
        expect(stubComponents.livekit.getSceneRoomName).toHaveBeenCalledWith(realmName, sceneId)
        expect(stubComponents.livekit.listRoomParticipants).toHaveBeenCalled()
      })
    })

    describe('when room does not exist', () => {
      beforeEach(() => {
        stubComponents.livekit.getRoomInfo.mockResolvedValue(null)
      })

      it('should return empty addresses array', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?pointer=${pointer}&realm_name=${realmName}`
        )

        expect(response.status).toBe(200)

        const body = await response.json()
        expect(body).toEqual({
          ok: true,
          data: {
            addresses: []
          }
        })
      })
    })

    describe('when room exists but has no participants', () => {
      beforeEach(() => {
        stubComponents.livekit.getRoomInfo.mockResolvedValue({ name: `scene-${realmName}:${sceneId}` } as any)
        stubComponents.livekit.listRoomParticipants.mockResolvedValue([])
      })

      it('should return empty addresses array', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?pointer=${pointer}&realm_name=${realmName}`
        )

        expect(response.status).toBe(200)

        const body = await response.json()
        expect(body).toEqual({
          ok: true,
          data: {
            addresses: []
          }
        })
      })
    })

    describe('when no scene is found for the pointer', () => {
      beforeEach(() => {
        spyComponents.contentClient.fetchEntitiesByPointers.mockResolvedValue([])
      })

      it('should return 404 error', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?pointer=${pointer}&realm_name=${realmName}`
        )

        expect(response.status).toBe(404)

        const body = await response.json()
        expect(body.error).toContain(`No scene found for pointer: ${pointer}`)
      })
    })
  })

  describe('when requesting an exact scene room by entity ID', () => {
    let sceneId: string

    beforeEach(() => {
      sceneId = 'QmHistoricalScene'
    })

    describe('and a preview realm supplies a Base64 scene ID', () => {
      beforeEach(() => {
        sceneId = 'b64-c2NlbmU='
        stubComponents.livekit.isPreviewRealmName.mockReturnValueOnce(true)
        stubComponents.livekit.getSceneRoomName.mockReturnValueOnce('preview-room')
        stubComponents.livekit.getRoomInfo.mockResolvedValueOnce(null)
      })

      it('should preserve the preview ID including its padding', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?scene_id=${encodeURIComponent(sceneId)}&realm_name=LocalPreview`
        )
        expect(response.status).toBe(200)
        expect(stubComponents.livekit.getSceneRoomName).toHaveBeenCalledWith('LocalPreview', sceneId)
      })
    })

    describe('and the realm is in Genesis City', () => {
      let realmName: string
      let roomName: string

      beforeEach(() => {
        realmName = 'main'
        roomName = `scene-${realmName}:${sceneId}`
        stubComponents.livekit.getSceneRoomName.mockReturnValueOnce(roomName)
        stubComponents.livekit.getRoomInfo.mockResolvedValueOnce({ name: roomName } as any)
        stubComponents.livekit.listRoomParticipants.mockResolvedValueOnce(mockParticipants)
      })

      it('should query the supplied scene room and echo its entity ID', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?scene_id=${sceneId}&realm_name=${realmName}`
        )

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
          ok: true,
          data: { addresses: mockParticipants.map(({ identity }) => identity), sceneId }
        })
        expect(stubComponents.livekit.getSceneRoomName).toHaveBeenCalledWith(realmName, sceneId)
        expect(stubComponents.livekit.listRoomParticipants).toHaveBeenCalledWith(roomName)
        expect(spyComponents.contentClient.fetchEntitiesByPointers).not.toHaveBeenCalled()
      })
    })

    describe('and the realm is a World', () => {
      let realmName: string
      let roomName: string

      beforeEach(() => {
        sceneId = 'bafkreihistoricalworldscene'
        realmName = 'example.dcl.eth'
        roomName = `world-${realmName}-${sceneId}`
        stubComponents.livekit.getWorldSceneRoomName.mockReturnValueOnce(roomName)
        stubComponents.livekit.getRoomInfo.mockResolvedValueOnce({ name: roomName } as any)
        stubComponents.livekit.listRoomParticipants.mockResolvedValueOnce(mockParticipants)
      })

      it('should query the specified World scene and echo its entity ID', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?scene_id=${sceneId}&realm_name=${realmName}`
        )

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
          ok: true,
          data: { addresses: mockParticipants.map(({ identity }) => identity), sceneId }
        })
        expect(stubComponents.livekit.getWorldSceneRoomName).toHaveBeenCalledWith(realmName, sceneId)
        expect(stubComponents.livekit.listRoomParticipants).toHaveBeenCalledWith(roomName)
        expect(spyComponents.worlds.fetchWorldSceneByPointer).not.toHaveBeenCalled()
      })
    })

    it.each([
      'scene_id=scene123',
      'scene_id=&realm_name=main',
      'scene_id=invalid-scene&realm_name=main',
      'scene_id=b64-preview-scene&realm_name=main',
      'scene_id=b64-preview-scene&realm_name=example.eth'
    ])('should reject an invalid exact-room query %s', async (query) => {
      const response = await components.localFetch.fetch(`/scene-participants?${query}`)

      expect(response.status).toBe(400)
      expect(stubComponents.livekit.listRoomParticipants).not.toHaveBeenCalled()
    })

    describe('and a pointer is also supplied', () => {
      it('should reject the ambiguous query', async () => {
        const response = await components.localFetch.fetch(
          `/scene-participants?scene_id=${sceneId}&pointer=0,0&realm_name=main`
        )

        expect(response.status).toBe(400)
      })
    })
  })

  describe('when request is missing required parameters', () => {
    it('should return 400 error when no parameters provided', async () => {
      const response = await components.localFetch.fetch('/scene-participants')

      expect(response.status).toBe(400)

      const body = await response.json()
      expect(body.error).toContain('Either pointer or realm_name must be provided')
    })
  })

  describe('when using default realm_name', () => {
    const pointer = '15,25'
    const sceneId = 'bafkreidefault123scene'
    let mockEntity: Entity

    beforeEach(() => {
      mockEntity = {
        version: 'v3',
        id: sceneId,
        type: EntityType.SCENE,
        pointers: [pointer],
        timestamp: Date.now(),
        content: []
      }

      spyComponents.contentClient.fetchEntitiesByPointers.mockResolvedValue([mockEntity])
      stubComponents.livekit.getSceneRoomName.mockReturnValue(`scene-main:${sceneId}`)
      stubComponents.livekit.getRoomInfo.mockResolvedValue({ name: `scene-main:${sceneId}` } as any)
      stubComponents.livekit.listRoomParticipants.mockResolvedValue([])
    })

    afterEach(() => {
      spyComponents.contentClient.fetchEntitiesByPointers.mockReset()
    })

    it('should use "main" as default realm_name when only pointer is provided', async () => {
      const response = await components.localFetch.fetch(`/scene-participants?pointer=${pointer}`)

      expect(response.status).toBe(200)
      expect(spyComponents.contentClient.fetchEntitiesByPointers).toHaveBeenCalledWith([pointer])
      expect(stubComponents.livekit.getSceneRoomName).toHaveBeenCalledWith('main', sceneId)
    })
  })

  describe('when using realm_name as world name', () => {
    const worldName = 'mycoolworld.dcl.eth'
    const worldSceneId = 'bafkreiworldscene123'
    const pointer = '0,0'

    describe('when realm_name ends with .dcl.eth', () => {
      describe('and pointer is provided', () => {
        beforeEach(() => {
          spyComponents.worlds.fetchWorldSceneByPointer.mockResolvedValue({
            worldName: worldName.toLowerCase(),
            deployer: '0x1234567890abcdef1234567890abcdef12345678',
            entityId: worldSceneId,
            parcels: [pointer]
          })
          stubComponents.livekit.getWorldSceneRoomName.mockReturnValue(
            `world-prod-scene-room-${worldName}-${worldSceneId}`
          )
          stubComponents.livekit.getRoomInfo.mockResolvedValue({
            name: `world-prod-scene-room-${worldName}-${worldSceneId}`
          } as any)
          stubComponents.livekit.listRoomParticipants.mockResolvedValue(mockParticipants)
        })

        afterEach(() => {
          spyComponents.worlds.fetchWorldSceneByPointer.mockReset()
        })

        it('should fetch scene from world content server and return participants', async () => {
          const response = await components.localFetch.fetch(
            `/scene-participants?pointer=${pointer}&realm_name=${worldName}`
          )

          expect(response.status).toBe(200)

          const body = await response.json()
          expect(body).toEqual({
            ok: true,
            data: {
              addresses: ['0x1234567890abcdef1234567890abcdef12345678', '0xabcdef1234567890abcdef1234567890abcdef12']
            }
          })
          expect(spyComponents.worlds.fetchWorldSceneByPointer).toHaveBeenCalledWith(worldName, pointer)
          expect(stubComponents.livekit.getWorldSceneRoomName).toHaveBeenCalledWith(worldName, worldSceneId)
          expect(stubComponents.livekit.listRoomParticipants).toHaveBeenCalled()
        })

        describe('and no scene is found for the pointer', () => {
          beforeEach(() => {
            spyComponents.worlds.fetchWorldSceneByPointer.mockResolvedValue(undefined)
          })

          it('should return 404 error', async () => {
            const response = await components.localFetch.fetch(
              `/scene-participants?pointer=${pointer}&realm_name=${worldName}`
            )

            expect(response.status).toBe(404)

            const body = await response.json()
            expect(body.error).toContain(`No scene found for world ${worldName} at pointer: ${pointer}`)
          })
        })
      })

      describe('and only realm_name is provided (world room)', () => {
        beforeEach(() => {
          stubComponents.livekit.getWorldRoomName.mockReturnValue(`world-prod-scene-room-${worldName}`)
          stubComponents.livekit.getRoomInfo.mockResolvedValue({
            name: `world-prod-scene-room-${worldName}`
          } as any)
          stubComponents.livekit.listRoomParticipants.mockResolvedValue(mockParticipants)
        })

        it('should get the world room and return participants', async () => {
          const response = await components.localFetch.fetch(`/scene-participants?realm_name=${worldName}`)

          expect(response.status).toBe(200)

          const body = await response.json()
          expect(body).toEqual({
            ok: true,
            data: {
              addresses: ['0x1234567890abcdef1234567890abcdef12345678', '0xabcdef1234567890abcdef1234567890abcdef12']
            }
          })
          expect(stubComponents.livekit.getWorldRoomName).toHaveBeenCalledWith(worldName)
          expect(stubComponents.livekit.listRoomParticipants).toHaveBeenCalled()
        })
      })

      describe('and room does not exist', () => {
        beforeEach(() => {
          stubComponents.livekit.getWorldRoomName.mockReturnValue(`world-prod-scene-room-${worldName}`)
          stubComponents.livekit.getRoomInfo.mockResolvedValue(null)
        })

        it('should return empty addresses array', async () => {
          const response = await components.localFetch.fetch(`/scene-participants?realm_name=${worldName}`)

          expect(response.status).toBe(200)

          const body = await response.json()
          expect(body).toEqual({
            ok: true,
            data: {
              addresses: []
            }
          })
        })
      })
    })

    describe('when realm_name ends with .eth but not .dcl.eth', () => {
      const ethWorldName = 'mycoolworld.eth'

      beforeEach(() => {
        stubComponents.livekit.getWorldRoomName.mockReturnValue(`world-prod-scene-room-${ethWorldName}`)
        stubComponents.livekit.getRoomInfo.mockResolvedValue({
          name: `world-prod-scene-room-${ethWorldName}`
        } as any)
        stubComponents.livekit.listRoomParticipants.mockResolvedValue(mockParticipants)
      })

      it('should accept .eth realm_name as a world name', async () => {
        const response = await components.localFetch.fetch(`/scene-participants?realm_name=${ethWorldName}`)

        expect(response.status).toBe(200)

        const body = await response.json()
        expect(body).toEqual({
          ok: true,
          data: {
            addresses: ['0x1234567890abcdef1234567890abcdef12345678', '0xabcdef1234567890abcdef1234567890abcdef12']
          }
        })
        expect(stubComponents.livekit.getWorldRoomName).toHaveBeenCalledWith(ethWorldName)
      })
    })

    describe('when realm_name does not end with .eth and no pointer is provided', () => {
      it('should return 400 error', async () => {
        const response = await components.localFetch.fetch('/scene-participants?realm_name=invalid-world')

        expect(response.status).toBe(400)

        const body = await response.json()
        expect(body.error).toContain('Either pointer with realm_name or a world realm_name must be provided')
      })
    })
  })
})
