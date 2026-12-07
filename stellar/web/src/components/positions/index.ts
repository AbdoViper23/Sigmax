/**
 * Position views, shared by the public profile, the vault page and the leader's studio (whose open
 * trade card, `components/studio/OpenTradeCard.tsx`, is built from `parts`).
 *
 * - `VaultPositionCard` ({ position, held?, actions?, headingLevel? }): one vault trade.
 * - `FinishedTradesTable` ({ positions, perspective: "leader" | "vault", heading?, label?,
 *   description?, empty?, initial?, limit? }): finished trades only.
 * - `PositionsBoundary` ({ query, loadingLabel?, errorTitle?, unavailable?, onUnauthorized?, children }):
 *   loading / 503 / error / data for a positions query.
 * - `NoOpenTrades`, `NoFinishedTrades`, `StillReading`: empty and indexing states.
 * - `PctText`, `PriceText`, `ResultText`, `DateText`: the figures, for custom layouts.
 *
 * Data: `lib/positions.ts` (types, `useLeaderPositions`, `useVaultPositions`, formatters).
 */

export { FinishedTradesTable, type FinishedPerspective, type FinishedTradesTableProps } from "./FinishedTradesTable";
export { DateText, PctText, PriceText, ResultText } from "./parts";
export { NoFinishedTrades, NoOpenTrades, PositionsBoundary, StillReading } from "./PositionStates";
export { VaultPositionCard, type VaultPositionCardProps } from "./VaultPositionCard";
export { ResultChart } from "./ResultChart";
