import { WebhookEvent } from 'livekit-server-sdk'
import { AuthIdentity } from '@dcl/crypto'
import { test } from '../components'
import { createTestIdentity, makeRequest } from '../utils'

const sceneHost: AuthIdentity = createTestIdentity()
// Read per request by the component; set before the program starts so its config sees it.
process.env.DCL_ONE_SCENE_HOST_ADDRESS = sceneHost.authChain[0].payload

type StreamReader = ReadableStreamDefaultReader<Uint8Array>

async function readUntil(reader: StreamReader, marker: string): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes(marker)) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  return text
}

test('GET /v1/scene-room-events', ({ components, spyComponents }) => {
  const wallet = '0x0000000000000000000000000000000000000001'
  const sceneRoom = 'genesis-city-env-scene-room-main:bafkreiscenehash'
  let reader: StreamReader | undefined

  afterEach(async () => {
    await reader?.cancel().catch(() => undefined)
    reader = undefined
  })

  describe('when the signer is not the scene host', () => {
    let response: Response

    beforeEach(async () => {
      response = await makeRequest(
        components.localFetch,
        '/v1/scene-room-events',
        { metadata: { signer: 'dcl:scene-host' } },
        createTestIdentity()
      )
    })

    it('should respond with a 403', () => {
      expect(response.status).toBe(403)
    })
  })

  describe('when the request is signed as a scene', () => {
    let response: Response

    beforeEach(async () => {
      response = await makeRequest(components.localFetch, '/v1/scene-room-events', {}, sceneHost)
    })

    it('should reject it with a 400', () => {
      expect(response.status).toBe(400)
    })
  })

  describe('when the scene host connects', () => {
    let response: Response
    let opening: string

    beforeEach(async () => {
      response = await makeRequest(
        components.localFetch,
        '/v1/scene-room-events',
        { metadata: { signer: 'dcl:scene-host' } },
        sceneHost
      )
      reader = response.body!.getReader()
      opening = await readUntil(reader, '\n\n')
    })

    it('should respond with an event stream that starts with the ready event', () => {
      expect({ type: response.headers.get('content-type'), opening }).toEqual({
        type: 'text/event-stream',
        opening: 'event: ready\ndata: {}\n\n'
      })
    })

    describe('and a wallet joins the room of a scene the dcl-one host runs', () => {
      let received: string

      beforeEach(async () => {
        spyComponents.sceneRunner.getRunner.mockResolvedValue('dcl-one')
        spyComponents.publisher.publishMessages.mockResolvedValue(undefined as never)
        spyComponents.roomMetadataSync.updateRoomMetadataForRoom.mockResolvedValue(undefined)
        spyComponents.analytics.fireEvent.mockReturnValue(undefined)
        spyComponents.livekit.getWebhookEvent.mockResolvedValue({
          event: 'participant_joined',
          createdAt: BigInt(1_795_541_193),
          room: { name: sceneRoom },
          participant: { identity: wallet, sid: 'PA_session' }
        } as unknown as WebhookEvent)

        const webhook = await components.localFetch.fetch('/livekit-webhook', {
          method: 'POST',
          headers: { Authorization: 'a-webhook-token' },
          body: '{}'
        })
        await webhook.text()
        received = await readUntil(reader!, '}\n\n')
      })

      it('should send the join to the stream', () => {
        expect(received).toBe(
          `id: 1\ndata: ${JSON.stringify({
            kind: 'joined',
            room: sceneRoom,
            realmName: 'main',
            sceneId: 'bafkreiscenehash',
            isWorld: false,
            identity: wallet,
            at: 1_795_541_193_000
          })}\n\n`
        )
      })
    })
  })
})
