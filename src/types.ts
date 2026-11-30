import type {
  IConfigComponent,
  ILoggerComponent,
  IBaseComponent,
  IMetricsComponent,
  ITracerComponent
} from '@well-known-components/interfaces'
import type { ICacheStorageComponent, IFetchComponent, IHttpServerComponent } from '@dcl/core-commons'
import { IAnalyticsComponent } from '@dcl/analytics-component'
import { DecentralandSignatureContext } from '@dcl/crypto-middleware'
import { metricDeclarations } from './metrics'
import { IDenyListComponent } from './adapters/denylist'
import { IPgComponent } from '@well-known-components/pg-component'
import { ICachedFetchComponent } from './types/fetch.type'
import { IPlacesComponent } from './types/places.type'
import { IWorldComponent } from './types/worlds.type'
import { ILandComponent } from './adapters/lands'
import { ISceneManager } from './types/scene-manager.type'
import { INamesComponent } from './types/names.type'
import { ISocialComponent } from './types/social.type'
import { IPlaceChecker, IStreamingChecker, IStreamingKeyChecker } from './types/checker.type'
import { ILivekitComponent } from './types/livekit.type'
import { INotifications } from './types/notification.type'
import { ISceneAdmins } from './types/scene.type'
import { IVoiceDBComponent, IPlayerConnectionDBComponent } from './adapters/db/types'
import { IVoiceComponent } from './logic/voice/types'
import { ISceneBansComponent } from './logic/scene-bans/types'
import { IRoomMetadataSyncComponent } from './logic/room-metadata-sync/types'
import { ICronJobComponent } from './logic/cron-job/types'
import { ILivekitWebhookComponent } from './logic/livekit-webhook'
import { ICastComponent } from './logic/cast'
import { AnalyticsEventPayload } from './types/analytics'
import { IContentClientComponent } from './types/content-client.type'
import { ISceneParticipantsComponent } from './adapters/scene-participants'
import { ISchemaValidatorComponent } from '@dcl/schema-validator-component'
import { IPublisherComponent } from '@dcl/sns-component'
import { IUserModerationComponent, IUserModerationDatabaseComponent } from './logic/user-moderation/types'
import { IModeratorComponent } from './logic/moderator'
import { IFeaturesComponent } from '@dcl/features-component'
import { INatsComponent } from './adapters/nats'
import { IPeerStateComponent } from './adapters/peer-state'
import { IKeyedQueueComponent } from './adapters/keyed-queue'
import { IBanRegistryComponent } from './adapters/ban-registry'
import { IAccessGateComponent } from './logic/access-gate'
import { IClusterSubscriberComponent } from './logic/cluster-subscriber/types'
import { ISceneRunnerComponent } from './logic/scene-runner/types'
import { ISceneRoomEventsComponent } from './logic/scene-room-events/types'

export type GlobalContext = {
  components: BaseComponents
}

export type BaseComponents = {
  social: ISocialComponent
  config: IConfigComponent
  tracer: ITracerComponent
  denyList: IDenyListComponent
  logs: ILoggerComponent
  server: IHttpServerComponent<GlobalContext>
  fetch: IFetchComponent
  metrics: IMetricsComponent<keyof typeof metricDeclarations>
  livekit: ILivekitComponent
  /** Serializes the LiveKit adapter's read-modify-write room-metadata updates per room. */
  roomMetadataQueue: IKeyedQueueComponent
  database: IPgComponent
  sceneAdminManager: ISceneAdminManager
  sceneBanManager: ISceneBanManager
  sceneBans: ISceneBansComponent
  roomMetadataSync: IRoomMetadataSyncComponent
  cache: ICacheStorageComponent
  sceneStreamAccessManager: ISceneStreamAccessManager
  cachedFetch: ICachedFetchComponent
  places: IPlacesComponent
  worlds: IWorldComponent
  lands: ILandComponent
  names: INamesComponent
  sceneManager: ISceneManager
  sceneAdmins: ISceneAdmins
  notifications: INotifications
  placesChecker: IPlaceChecker
  streamingTTLChecker: IStreamingChecker
  streamingKeyTTLChecker: IStreamingKeyChecker
  voiceDB: IVoiceDBComponent
  playerConnectionDb: IPlayerConnectionDBComponent
  voice: IVoiceComponent
  analytics: IAnalyticsComponent<AnalyticsEventPayload>
  publisher: IPublisherComponent
  livekitWebhook: ILivekitWebhookComponent
  voiceChatExpirationJob?: ICronJobComponent
  communityVoiceChatExpirationJob?: ICronJobComponent
  disabledPlacesBansRemovalJob?: ICronJobComponent
  contentClient: IContentClientComponent
  cast: ICastComponent
  schemaValidator: ISchemaValidatorComponent<GlobalContext>
  sceneParticipants: ISceneParticipantsComponent
  userModerationDb: IUserModerationDatabaseComponent
  userModeration: IUserModerationComponent
  moderator: IModeratorComponent
  features: IFeaturesComponent
  nats: INatsComponent
  peerState: IPeerStateComponent
  /**
   * The active platform bans in memory. It decorates `userModerationDb`: writes through that
   * component update it, and connection lookups are answered from it while it is loaded.
   */
  banRegistry: IBanRegistryComponent
  accessGate: IAccessGateComponent
  /** Serializes the cluster subscriber's work per wallet, cluster changes and connects alike. */
  clusterWalletQueue: IKeyedQueueComponent
  clusterSubscriber: IClusterSubscriberComponent
  /** Scene runner verdicts per deployment hash; no expiry, a hash's verdict never changes. */
  sceneRunnerCache: ICacheStorageComponent
  sceneRunner: ISceneRunnerComponent
  /** Orders the scene room event relay per room. */
  sceneRoomEventsQueue: IKeyedQueueComponent
  sceneRoomEvents: ISceneRoomEventsComponent
}

export type AppComponents = BaseComponents & {
  statusChecks: IBaseComponent
}

export type TestComponents = BaseComponents & {
  // createLocalFetchComponent from @dcl/test-helpers returns the @dcl/core-commons (native-fetch)
  // IFetchComponent, matching components.fetch.
  localFetch: IFetchComponent
  statusChecks: IBaseComponent
}

export type HandlerContextWithPath<
  ComponentNames extends keyof AppComponents,
  Path extends string = any
> = IHttpServerComponent.PathAwareContext<
  IHttpServerComponent.DefaultContext<{
    components: Pick<AppComponents, ComponentNames>
  }>,
  Path
> &
  DecentralandSignatureContext<any>

export type Context<Path extends string = any> = IHttpServerComponent.PathAwareContext<GlobalContext, Path>

export type Permissions = {
  cast: string[]
  mute: string[]
  canPublish?: boolean
  canSubscribe?: boolean
  canUpdateOwnMetadata?: boolean
}

export interface Land {
  name: string | null
  contractAddress: string
  tokenId: string
  category: 'estate' | 'parcel'
  description?: string
  price: string | null
  image: string
  x?: string
  y?: string
}

export interface Name {
  name: string
  contractAddress: string
  tokenId: string
  price: string
}

export interface NamesResponse {
  elements: Array<{
    name: string
    [key: string]: any
  }>
  totalAmount: number
  pageNum: string
  pageSize: string
}

export type RealmAuthMetadata = {
  hostname: string
  protocol: string
  serverName: string
}

export type AuthData = {
  identity: string
  sceneId?: string
  parcel: string
  realm: RealmAuthMetadata
  realmName: string
  isWorld: boolean
  // Device identifier sent by the client in the signed-fetch auth metadata. Optional:
  // older clients do not send it.
  deviceIdentifier?: string
}

export type SceneAdmin = {
  id: string
  place_id: string
  admin: string
  added_by: string
  created_at: number
  active: boolean
}

export type SceneStreamAccess = {
  id: string
  place_id: string
  streaming_key: string
  streaming_url: string
  ingress_id: string
  created_at: number | string
  active: boolean
  streaming: boolean
  streaming_start_time: number | string | null
  expiration_time?: string | number | null
  room_id?: string
  generated_by?: string
}

export interface AddSceneAdminInput {
  place_id: string
  admin: string
  added_by: string
}

export interface AddSceneStreamAccessInput {
  place_id: string
  streaming_url: string
  streaming_key: string
  ingress_id: string
  expiration_time?: number
  room_id?: string
  generated_by?: string
}

export type ListSceneAdminFilters = {
  place_id: string
  admin?: string
}

export interface ISceneAdminManager {
  addAdmin(input: AddSceneAdminInput): Promise<void>
  removeAdmin(placeId: string, adminAddress: string): Promise<void>
  listActiveAdmins(filters: ListSceneAdminFilters): Promise<SceneAdmin[]>
  isAdmin(placeId: string, address: string): Promise<boolean>
  getPlacesIdWithActiveAdmins(): Promise<string[]>
  removeAllAdminsByPlaceIds(placeIds: string[]): Promise<void>
}

export type StreamingStateSnapshot = Pick<SceneStreamAccess, 'id' | 'ingress_id' | 'streaming_start_time'> & {
  /** PostgreSQL bigint returned as text. Incremented for every ingress-started delivery. */
  streaming_state_version: string
}

export interface ISceneStreamAccessManager {
  addAccess(input: AddSceneStreamAccessInput): Promise<SceneStreamAccess>
  removeAccess(placeId: string): Promise<void>
  removeAccessByPlaceIds(placeIds: string[]): Promise<void>
  getAccess(placeId: string): Promise<SceneStreamAccess>
  getAccessByStreamingKey(streamingKey: string): Promise<SceneStreamAccess | null>
  /** World rooms may match legacy casing; Genesis content IDs must remain case-sensitive. */
  getAccessByRoomId(roomId: string, isWorldRoom?: boolean): Promise<SceneStreamAccess | null>
  getLatestAccessByPlaceId(placeId: string): Promise<SceneStreamAccess | null>
  getActiveIngressIds(placeId: string): Promise<string[]>
  getExpiredStreamingKeys(): Promise<Pick<SceneStreamAccess, 'id' | 'ingress_id' | 'place_id'>[]>
  /** Leases cleanup for five minutes, using a unique token to fence completion; retries wait ten minutes. */
  claimExpiredAccess(id: string, claimToken: string): Promise<boolean>
  /** Completes the current lease; returns true only for an expiry eligible for notification. */
  completeExpiredAccessCleanup(id: string, claimToken: string): Promise<boolean>
  /** Claims up to 20 old streaming flags for a bounded reconciliation pass; retries wait one minute. */
  getStreamingAccessesToReconcile(): Promise<StreamingStateSnapshot[]>
  /** Clears a confirmed stale flag only if this row's ingress, start timestamp, and version still match. */
  clearStaleStreamingState(snapshot: StreamingStateSnapshot): Promise<boolean>
  /** Records every start in the reconciliation version, preserving the TTL clock while already streaming. */
  startStreaming(ingressId: string): Promise<void>
  stopStreaming(ingressId: string): Promise<void>
  isStreaming(ingressId: string): Promise<boolean>
  getExpiredStreamAccesses(): Promise<Pick<SceneStreamAccess, 'streaming_start_time' | 'ingress_id' | 'place_id'>[]>
  killStreaming(ingressId: string): Promise<void>
}

export type SceneBan = {
  id: string
  place_id: string
  banned_address: string
  banned_by: string
  banned_at: number
}

export type SceneBanAddressWithName = {
  bannedAddress: string
  name: string
}

export type SceneBannedAddresses = {
  bannedAddresses: string[]
}

export interface AddSceneBanInput {
  placeId: string
  bannedAddress: string
  bannedBy: string
}

export type ListBannedAddressesOptions = {
  limit?: number
  offset?: number
}

export interface ISceneBanManager {
  addBan(input: AddSceneBanInput): Promise<void>
  removeBan(placeId: string, bannedAddress: string): Promise<void>
  countBannedAddresses(placeId: string): Promise<number>
  listBannedAddresses(placeId: string, options?: ListBannedAddressesOptions): Promise<string[]>
  isBanned(placeId: string, address: string): Promise<boolean>
  removeBansByPlaceIds(placeIds: string[]): Promise<void>
  getPlacesIdWithBans(): Promise<string[]>
}
