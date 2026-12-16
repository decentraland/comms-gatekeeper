// Shared contract vectors for comms-gatekeeper and worlds-content-server.
// With overlapping prefixes a world-wide ENS room ends at .eth. A scene appends its entity ID.
export const worldRooms = [
  { room: 'world-env-example.dcl.eth', worldName: 'example.dcl.eth' },
  { room: 'world-env-scene-room-my-world.eth', worldName: 'scene-room-my-world.eth' },
  { room: 'world-env-scene-room-example.dcl.eth-bafkscene', worldName: 'example.dcl.eth', sceneId: 'bafkscene' },
  {
    room: 'world-env-scene-room-scene-room-my-world.eth-bafkscene',
    worldName: 'scene-room-my-world.eth',
    sceneId: 'bafkscene'
  }
]
