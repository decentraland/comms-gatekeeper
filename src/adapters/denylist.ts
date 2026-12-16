import { AppComponents } from '../types'

export type IDenyListComponent = {
  isDenylisted: (identity: string) => Promise<boolean>
}

export async function createDenyListComponent(
  components: Pick<AppComponents, 'config' | 'cachedFetch' | 'logs'>
): Promise<IDenyListComponent> {
  const { config, cachedFetch, logs } = components
  const logger = logs.getLogger('DenyList-component')

  type DenyList = { users: { wallet: string }[] }
  const denyListCache = cachedFetch.cache<DenyList>()
  // The HTTP cache controls freshness. Index each returned snapshot only once.
  const walletsBySnapshot = new WeakMap<DenyList, Set<string>>()
  const denylistUrl = await config.requireString('DENYLIST_JSON_URL')

  async function fetchDenylistedWallets(): Promise<Set<string>> {
    const cachedDenylist = await denyListCache.fetch(denylistUrl)

    if (cachedDenylist?.users && Array.isArray(cachedDenylist?.users)) {
      let wallets = walletsBySnapshot.get(cachedDenylist)
      if (!wallets) {
        wallets = new Set(cachedDenylist.users.map((user) => user.wallet.toLowerCase()))
        walletsBySnapshot.set(cachedDenylist, wallets)
      }
      return wallets
    }

    // Fail open on a missing/malformed payload (return an empty set) to preserve availability,
    // consistent with the fetch-failure path. The stale-cache-on-rejection fetcher backing this
    // component keeps serving the last good list across transient upstream errors.
    logger.warn(`Failed get the deny list, did not get an array of users`)
    return new Set()
  }

  async function isDenylisted(identity: string): Promise<boolean> {
    const denyList = await fetchDenylistedWallets()
    return denyList.has(identity.toLowerCase())
  }

  return {
    isDenylisted
  }
}
