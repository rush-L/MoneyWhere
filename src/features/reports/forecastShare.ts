import type { Minor } from '../../domain/finance'
import { combineForecast, type ForecastHorizon, type ForecastReport, type ForecastStatus, type ForecastWalletInput } from './forecast'
import type { MyWalletSchedule } from './forecastSchedule'
import type { WalletReport } from './report'
import { equalShare } from './share'

/**
 * *My share* of the Forecast (spec 13.1 report 18): the user's own forecast, from each wallet's `forecastMine` inputs and `myWalletSchedule`, summed by the same
 * combineForecast as whole wallets (no second formula). Pure.
 */

/**
 * A wallet's reserved-funds lines and card minimums as the user's equal share (the funds are the wallet's money: spec 13.1 report 18, *My share*). Loading flags and a
 * missing (null) funds or minimums stay as they are.
 */
export function shareStatus(s: ForecastStatus | undefined, n: number): ForecastStatus {
  if (!s) return {}
  const eq = (v: Minor): Minor => equalShare(v, n).share
  const out: ForecastStatus = { ...s }
  if (s.funds) out.funds = { ...s.funds, reservedNow: eq(s.funds.reservedNow), months: s.funds.months.map((m) => ({ ...m, reserving: eq(m.reserving), planned: eq(m.planned) })) }
  if (s.cardMinimums) out.cardMinimums = new Map([...s.cardMinimums].map(([id, v]) => [id, eq(v)]))
  return out
}

export interface MyForecast {
  /** The user's forecast over the wallets that could be included (Use my budgets never applies). */
  forecast: ForecastReport
  /** Wallets with a whole forecast but no *My share* inputs: named and left out, never counted in full. (Wallets with no whole forecast are in `forecast.omitted`.) */
  omitted: string[]
  /** Included Shared Log wallets shared by more than one member: named with the rounding note. */
  equal: { name: string; members: number }[]
  /** Included Split wallets with a recurring split that no longer adds up: the user's share as saved is used. */
  needsUpdate: string[]
  /** Included Split wallets with a rule whose template isn't saved on this device: counted as an equal share. */
  templateUnknown: string[]
  /** How many wallets are included in `forecast` with *My share* inputs. */
  included: number
  /** No wallet is left although some had a whole forecast: the Forecast's message, never the whole wallet. */
  none: boolean
}

/**
 * The user's Forecast over the selected wallets. A wallet without a whole forecast is passed on as it is (combineForecast names it); one with a whole forecast but no
 * `forecastMine` is left out and listed in `omitted`. Each included wallet's recurring items come from `mySchedules` (null = history only, as for whole wallets).
 */
export function combineMyForecast(
  reports: readonly WalletReport[],
  mySchedules: Readonly<Record<string, MyWalletSchedule | null>>,
  status: Readonly<Record<string, ForecastStatus>>,
  now: Date,
  options: { horizon?: ForecastHorizon } = {},
): MyForecast {
  const inputs: ForecastWalletInput[] = []
  const omitted: string[] = []
  const equal: MyForecast['equal'] = []
  const needsUpdate: string[] = []
  const templateUnknown: string[] = []
  let someWhole = false
  let included = 0
  for (const r of reports) {
    const id = r.wallet.id
    if (!r.forecast) {
      inputs.push({ id, name: r.wallet.name, forecast: null })
      continue
    }
    someWhole = true
    const mine = r.forecastMine
    if (!mine) {
      omitted.push(r.wallet.name)
      continue
    }
    included++
    const my = mySchedules[id] ?? null
    inputs.push({ id, name: r.wallet.name, forecast: mine.forecast, schedule: my?.schedule ?? null, ...shareStatus(status[id], mine.memberCount) })
    if (mine.mode === 'shared_log' && mine.memberCount > 1) equal.push({ name: r.wallet.name, members: mine.memberCount })
    if (my?.needsUpdate) needsUpdate.push(r.wallet.name)
    if (my?.templateUnknown) templateUnknown.push(r.wallet.name)
  }
  return {
    forecast: combineForecast(inputs, now, { horizon: options.horizon, useBudgets: false }),
    omitted,
    equal,
    needsUpdate,
    templateUnknown,
    included,
    none: someWhole && included === 0,
  }
}
