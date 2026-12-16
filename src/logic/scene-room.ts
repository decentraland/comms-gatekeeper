import { InvalidRequestError } from '../types/errors'

/** Scene room names use a single colon between the realm and scene ID. */
export function isSceneRoomPart(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() && !/[:\p{Cc}\p{Cf}]/u.test(value)
}

/** Reject invalid room components before authorization or room construction. */
export function validateSceneRoomPart(value: unknown, field: 'realm name' | 'scene ID'): void {
  if (!isSceneRoomPart(value)) {
    throw new InvalidRequestError(`Invalid ${field}`)
  }
}
