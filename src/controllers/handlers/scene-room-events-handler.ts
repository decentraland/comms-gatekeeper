import { IHttpServerComponent } from '@dcl/core-commons'
import { HandlerContextWithPath } from '../../types'
import { UnauthorizedError } from '../../types/errors'

/**
 * Streams scene room joins and leaves to the dcl-one scene host as Server-Sent Events. Only the
 * configured scene host address may connect; the stream ends after its maximum lifetime so the
 * host reconnects with a fresh signature.
 */
export async function sceneRoomEventsHandler(
  context: HandlerContextWithPath<'sceneRoomEvents', '/v1/scene-room-events'>
): Promise<IHttpServerComponent.IResponse> {
  const {
    components: { sceneRoomEvents },
    verification
  } = context

  if (!verification?.auth) throw new UnauthorizedError('Access denied, signed fetch required')

  const stream = await sceneRoomEvents.openStream(verification.auth)

  return {
    status: 200,
    body: stream,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    }
  }
}
