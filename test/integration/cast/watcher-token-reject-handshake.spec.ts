import { test } from '../../components'
import { makeRequest } from '../../utils'

/**
 * Regression: a comms-handshake signature must NOT mint a watcher token.
 *
 * `POST /cast/watcher-token` is guarded by `authWatcher`, whose signer gate accepts `dcl:explorer`.
 * The explorer auto-signs `intent: dcl:explorer:comms-handshake` on every realm connect, over a
 * payload that binds neither host nor body, so a malicious realm could have the victim's client
 * sign this path and replay it with an attacker-chosen location/identity in the unsigned body. The
 * route now refuses that ambient intent; the legitimate cast client signs `{signer: dcl:explorer}`
 * with no intent and is unaffected.
 */
test('Cast: watcher-token refuses a comms-handshake signature', function ({ components, spyComponents }) {
  it('responds 400 and does not mint a token for a handshake-signed request', async () => {
    const response = await makeRequest(components.localFetch, '/cast/watcher-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      metadata: { signer: 'dcl:explorer', intent: 'dcl:explorer:comms-handshake' },
      body: JSON.stringify({ location: '20,-4', identity: 'attacker-identity' })
    })

    expect(response.status).toBe(400)
    expect(spyComponents.cast.generateWatcherCredentialsByLocation).not.toHaveBeenCalled()
  })

  it('still mints a token for the legitimate cast client (no intent)', async () => {
    spyComponents.cast.generateWatcherCredentialsByLocation.mockResolvedValue({
      isolated: true,
      url: 'wss://livekit.example.com',
      token: 'mock-watcher-jwt-token',
      roomId: 'scene:fenrir:bafytest123',
      identity: 'watch:scene:fenrir:bafytest123:123456',
      placeName: 'Test Place'
    })

    const response = await makeRequest(components.localFetch, '/cast/watcher-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      metadata: { signer: 'dcl:explorer' },
      body: JSON.stringify({ location: '20,-4', identity: 'clever-bear' })
    })

    expect(response.status).toBe(200)
    expect(spyComponents.cast.generateWatcherCredentialsByLocation).toHaveBeenCalled()
  })
})
