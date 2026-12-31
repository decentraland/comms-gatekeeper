import { IHttpServerComponent } from '@dcl/core-commons'
import { DecentralandSignatureContext, rejectCanonicalField } from '@dcl/crypto-middleware'

/** The intent the explorer auto-signs on every realm connect (the comms handshake). */
export const EXPLORER_COMMS_HANDSHAKE_INTENT = 'dcl:explorer:comms-handshake'

/**
 * `true` unless the verified metadata carries the comms-handshake intent. Folding-safe
 * (`rejectCanonicalField`): a delivered `{"Intent":…}` or a non-canonical value is refused outright,
 * and metadata carrying no `intent` passes.
 */
const intentIsNotCommsHandshake = rejectCanonicalField('intent', EXPLORER_COMMS_HANDSHAKE_INTENT)

/**
 * Refuses a request authenticated with the explorer's auto-signed comms-handshake signature.
 *
 * The explorer signs `intent: dcl:explorer:comms-handshake` on every realm connect, without user
 * confirmation. This service's comms-handshake routes (the scene / server adapters) legitimately
 * receive that intent and must NOT compose this. The routes that do — watcher-token, user
 * moderation and the private-messages token — are called with a bare `signer` and no `intent` (the
 * cast and private-messages clients sign `{signer: dcl:explorer}`, the moderation tooling signs
 * empty metadata), so refusing this one ambient intent touches no legitimate caller. Placed after
 * the auth middleware, which has verified the signature and bound the metadata into
 * `verification.authMetadata`.
 *
 * Sits on every route whose signer gate accepts the `dcl:explorer` signer, regardless of HTTP
 * method: the payload binds method and path, so guarding only the POST routes would leave the signed
 * DELETE (lift ban), the moderation reads and the private-messages token read resting on the client
 * never sending those.
 *
 * @returns Middleware to place immediately after the signed-fetch middleware on a protected route.
 */
export function rejectExplorerHandshakeIntent(): (
  context: object,
  next: () => Promise<IHttpServerComponent.IResponse>
) => Promise<IHttpServerComponent.IResponse> {
  return async (context, next) => {
    const { verification } = context as Partial<DecentralandSignatureContext<Record<string, unknown>>>
    if (!intentIsNotCommsHandshake(verification?.authMetadata ?? {})) {
      return {
        status: 400,
        body: {
          error: 'Bad Request',
          message: 'A comms-handshake signature cannot authorize this request.'
        }
      }
    }
    return next()
  }
}
