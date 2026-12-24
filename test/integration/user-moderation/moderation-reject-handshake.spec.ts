import { test, TEST_MODERATOR_ACCOUNT } from '../../components'
import { makeRequest, getIdentityForAccount } from '../../utils'
import { AuthIdentity } from '@dcl/crypto'

/**
 * Regression: a comms-handshake signature must NOT authorize a user-moderation route.
 *
 * The moderation routes are reached through `signedFetch`, whose signer gate rejects only the
 * kernel scene and so accepts the `dcl:explorer` signer the handshake carries. The explorer
 * auto-signs `intent: dcl:explorer:comms-handshake` on every realm connect, over a payload that
 * binds neither host nor body. The intent gate now sits on every one of these routes regardless of
 * HTTP method — the signed payload binds method and path, so the reach of a replay is not fixed to
 * the POST routes that already had it. Legitimate callers sign `{signer: dcl:moderator}` with no
 * handshake intent and are unaffected.
 */
test('user moderation refuses a comms-handshake signature', ({ components }) => {
  const HANDSHAKE_METADATA = { signer: 'dcl:explorer', intent: 'dcl:explorer:comms-handshake' }
  const targetAddress = '0x0000000000000000000000000000000000000001'

  afterEach(async () => {
    await components.database.query('DELETE FROM user_warnings')
    await components.database.query('DELETE FROM user_bans')
  })

  it('rejects a handshake-signed ban lift (DELETE /users/:address/bans) with 400', async () => {
    const response = await makeRequest(components.localFetch, `/users/${targetAddress}/bans`, {
      method: 'DELETE',
      metadata: HANDSHAKE_METADATA
    })

    expect(response.status).toBe(400)
  })

  it('rejects a handshake-signed warnings read (GET /users/:address/warnings) with 400', async () => {
    const response = await makeRequest(components.localFetch, `/users/${targetAddress}/warnings`, {
      method: 'GET',
      metadata: HANDSHAKE_METADATA
    })

    expect(response.status).toBe(400)
  })

  it('rejects a handshake-signed bans listing (GET /bans) with 400', async () => {
    const response = await makeRequest(components.localFetch, '/bans', {
      method: 'GET',
      metadata: HANDSHAKE_METADATA
    })

    expect(response.status).toBe(400)
  })

  it('still serves a legitimate moderator request that carries no handshake intent', async () => {
    const moderatorIdentity: AuthIdentity = await getIdentityForAccount(TEST_MODERATOR_ACCOUNT)

    const response = await makeRequest(
      components.localFetch,
      '/bans',
      { method: 'GET', metadata: { signer: 'dcl:moderator' } },
      moderatorIdentity
    )

    expect(response.status).toBe(200)
  })
})
