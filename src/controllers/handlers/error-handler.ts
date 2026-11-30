import { IHttpServerComponent } from '@dcl/core-commons'
import { NotAuthorizedError } from '@dcl/http-commons'
import { GlobalContext } from '../../types'
import {
  StreamRenewalConflictError,
  InvalidRequestError,
  NotFoundError,
  PlaceNotFoundError,
  ServiceUnavailableError,
  StreamingAccessNotFoundError,
  UnauthorizedError,
  LivekitIngressNotFoundError,
  ForbiddenError
} from '../../types/errors'
import { LandPermissionsNotFoundError } from '../../adapters/lands'
import { PlayerAlreadyBannedError, BanNotFoundError } from '../../logic/user-moderation/errors'
import {
  InvalidStreamingKeyError,
  ExpiredStreamingKeyError,
  NoActiveStreamError,
  NotSceneAdminError,
  ExpiredStreamAccessError
} from '../../logic/cast/errors'
import {
  SceneHostNotAllowedError,
  SceneRoomEventsDisabledError,
  TooManySceneRoomStreamsError
} from '../../logic/scene-room-events/errors'

export async function errorHandler(
  ctx: IHttpServerComponent.DefaultContext<GlobalContext>,
  next: () => Promise<IHttpServerComponent.IResponse>
): Promise<IHttpServerComponent.IResponse> {
  try {
    return await next()
  } catch (error: any) {
    if (error instanceof StreamRenewalConflictError) {
      return { status: 409, body: { error: error.message } }
    }

    if (error instanceof SceneRoomEventsDisabledError) {
      return { status: 404, body: { error: error.message } }
    }

    if (error instanceof SceneHostNotAllowedError) {
      return { status: 403, body: { error: error.message } }
    }

    if (error instanceof TooManySceneRoomStreamsError) {
      return { status: 429, body: { error: error.message } }
    }

    if (error instanceof InvalidRequestError) {
      return {
        status: 400,
        body: {
          error: error.message
        }
      }
    }

    if (
      error instanceof NotFoundError ||
      error instanceof PlaceNotFoundError ||
      error instanceof StreamingAccessNotFoundError ||
      error instanceof LandPermissionsNotFoundError ||
      error instanceof LivekitIngressNotFoundError
    ) {
      return {
        status: 404,
        body: {
          error: error.message
        }
      }
    }

    if (error instanceof ServiceUnavailableError) {
      return {
        status: 503,
        headers: { 'Retry-After': '1' },
        body: {
          error: error.message
        }
      }
    }

    if (
      error instanceof UnauthorizedError ||
      error instanceof NotAuthorizedError ||
      error instanceof InvalidStreamingKeyError ||
      error instanceof ExpiredStreamingKeyError ||
      error instanceof ExpiredStreamAccessError
    ) {
      return {
        status: 401,
        body: {
          error: error.message
        }
      }
    }

    if (error instanceof NotSceneAdminError) {
      return {
        status: 403,
        body: {
          error: error.message
        }
      }
    }

    if (error instanceof NoActiveStreamError) {
      return {
        status: 404,
        body: {
          error: error.message
        }
      }
    }

    if (error instanceof ForbiddenError) {
      return {
        status: 403,
        body: {
          error: error.message
        }
      }
    }

    if (error instanceof PlayerAlreadyBannedError) {
      return {
        status: 409,
        body: {
          error: 'Conflict',
          message: error.message
        }
      }
    }

    if (error instanceof BanNotFoundError) {
      return {
        status: 404,
        body: {
          error: 'Not Found',
          message: error.message
        }
      }
    }

    const logger = ctx.components.logs.getLogger('error-handler')
    logger.error('Unhandled error', {
      message: error?.message || String(error),
      stack: error?.stack,
      url: ctx.url?.pathname,
      method: ctx.request?.method
    })

    return {
      status: 500,
      body: {
        error: 'Internal Server Error'
      }
    }
  }
}
