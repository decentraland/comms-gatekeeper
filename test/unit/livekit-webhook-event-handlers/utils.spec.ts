import {
  getWebhookTimestamp,
  isRoomEventValid,
  isVoiceChatRoom
} from '../../../src/logic/livekit-webhook/event-handlers/utils'
import { WebhookEvent } from 'livekit-server-sdk'

describe('webhook event handler utils', () => {
  it.each([0n, undefined])('should use the current time when createdAt is %s', (createdAt) => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_795_541_193_456)
    try {
      expect(getWebhookTimestamp({ createdAt } as WebhookEvent)).toBe(1_795_541_193_456)
    } finally {
      now.mockRestore()
    }
  })

  describe('when calling isVoiceChatRoom', () => {
    describe('and the room name starts with voice-chat', () => {
      let webhookEvent: WebhookEvent

      beforeEach(() => {
        webhookEvent = {
          room: {
            name: 'voice-chat-private-123'
          }
        } as WebhookEvent
      })

      it('should return true', () => {
        expect(isVoiceChatRoom(webhookEvent)).toBe(true)
      })
    })

    describe('and the room name does not start with voice-chat', () => {
      let webhookEvent: WebhookEvent

      beforeEach(() => {
        webhookEvent = {
          room: {
            name: 'scene-room-name'
          }
        } as WebhookEvent
      })

      it('should return false', () => {
        expect(isVoiceChatRoom(webhookEvent)).toBe(false)
      })
    })

    describe('and the room is undefined', () => {
      let webhookEvent: WebhookEvent

      beforeEach(() => {
        webhookEvent = {} as WebhookEvent
      })

      it('should return false', () => {
        expect(isVoiceChatRoom(webhookEvent)).toBe(false)
      })
    })
  })

  describe('when calling isRoomEventValid', () => {
    it.each([
      ['cast-view:place:access', 'wallet'],
      ['scene-main:entity', 'cast-reader:access']
    ])('should exclude Cast relay activity in %s from scene events', (name, identity) => {
      expect(isRoomEventValid({ room: { name }, participant: { identity } } as unknown as WebhookEvent)).toBe(false)
    })
    describe('and room and participant are present with valid data', () => {
      let webhookEvent: WebhookEvent

      beforeEach(() => {
        webhookEvent = {
          room: { name: 'test-room' },
          participant: { identity: '0x123' }
        } as unknown as WebhookEvent
      })

      it('should return true', () => {
        expect(isRoomEventValid(webhookEvent)).toBe(true)
      })
    })

    describe('and room is missing', () => {
      let webhookEvent: WebhookEvent

      beforeEach(() => {
        webhookEvent = {
          participant: { identity: '0x123' }
        } as unknown as WebhookEvent
      })

      it('should return false', () => {
        expect(isRoomEventValid(webhookEvent)).toBe(false)
      })
    })

    describe('and participant is missing', () => {
      let webhookEvent: WebhookEvent

      beforeEach(() => {
        webhookEvent = {
          room: { name: 'test-room' }
        } as unknown as WebhookEvent
      })

      it('should return false', () => {
        expect(isRoomEventValid(webhookEvent)).toBe(false)
      })
    })
  })
})
