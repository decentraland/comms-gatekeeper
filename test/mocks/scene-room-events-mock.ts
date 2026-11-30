import { ISceneRoomEventsComponent } from '../../src/logic/scene-room-events/types'

export const createSceneRoomEventsMockedComponent = (
  overrides?: Partial<jest.Mocked<ISceneRoomEventsComponent>>
): jest.Mocked<ISceneRoomEventsComponent> => {
  return {
    handleParticipantChange: jest.fn(),
    openStream: jest.fn(),
    ...overrides
  }
}
