import { test } from '../../components'
import { makeRequest } from '../../utils'

/**
 * Regression: the private-messages token route applies the same metadata policy as the other
 * routes that accept the `dcl:explorer` signer.
 *
 * `GET /private-messages/token` is reached through `authExplorer`, whose signer gate requires the
 * `dcl:explorer` signer. The comms-handshake intent carries that same signer, so the route composes
 * `rejectExplorerHandshakeIntent()` to refuse it, consistent with the moderation and cast routes.
 * Legitimate callers sign `{signer: dcl:explorer}` with no intent (see get-token-handler.spec.ts)
 * and are unaffected.
 */
test('GET /private-messages/token refuses a comms-handshake signature', ({ components, spyComponents }) => {
  afterEach(async () => {
    await components.database.query('DELETE FROM user_bans')
    await components.database.query('DELETE FROM player_connection_info')
  })

  it('rejects a handshake-signed token request with 400 and never mints a LiveKit token', async () => {
    const response = await makeRequest(components.localFetch, '/private-messages/token', {
      metadata: { signer: 'dcl:explorer', intent: 'dcl:explorer:comms-handshake' }
    })

    expect(response.status).toBe(400)
    expect(spyComponents.livekit.generateCredentials).not.toHaveBeenCalled()
  })

  it('still serves a legitimate request that carries no handshake intent', async () => {
    spyComponents.denyList.isDenylisted.mockResolvedValueOnce(false)
    spyComponents.social.getUserPrivacySettings.mockRejectedValueOnce(new Error('ignored'))
    spyComponents.livekit.generateCredentials.mockResolvedValueOnce({
      token: 'valid-token',
      url: 'wss://dcl.livekit.cloud'
    })

    const response = await makeRequest(components.localFetch, '/private-messages/token', {
      metadata: { signer: 'dcl:explorer' }
    })

    expect(response.status).toBe(200)
    expect(spyComponents.livekit.generateCredentials).toHaveBeenCalled()
  })
})
