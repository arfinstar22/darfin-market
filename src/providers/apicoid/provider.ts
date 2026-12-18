import { CacheKeys } from "../../cache/cache-keys.js";
import type { CacheService } from "../../cache/redis.js";
import type { AssetSearchResult, Candle, ChartRange, MarketTicker } from "../../types/market.js";
import type { ProviderStatus } from "../../types/provider.js";
import { circuitBreaker } from "../../utils/circuit-breaker.js";
import { nowIsoUtc } from "../../utils/dates.js";
import { toDecimalString } from "../../utils/decimal.js";
import { ProviderError } from "../../utils/errors.js";
import type { StockMarketProvider, StockQuoteQuery } from "../interfaces/stock-provider.js";
import { ApiCoIdClient } from "./client.js";
import type { ApiCoIdInstrument } from "./schemas.js";

const INSTRUMENTS_CACHE_KEY = "apicoid:idx:instruments";
// shortcut: 30 min quote cache + 24 h chart cache keep the 500 hits/month free
// tier usable. Lower these if the Api.co.id plan grows.
const INSTRUMENTS_TTL_SECONDS = 1800;
const DAILY_TTL_SECONDS = 86_400;

const RANGE_DAYS: Record<ChartRange, number> = {
  "1d": 7,
  "7d": 10,
  "30d": 35,
  "90d": 95,
};

interface InstrumentsSnapshot {
  items: ApiCoIdInstrument[];
  asOf?: string;
}

export class ApiCoIdIdxProvider implements StockMarketProvider {
  readonly name = "apicoid" as const;

  constructor(
    private readonly cache: CacheService,
    private readonly client: ApiCoIdClient = new ApiCoIdClient(),
  ) {}

  isConfigured(): boolean {
    return this.client.isConfigured();
  }

  supportsMarket(market: "IDX" | "US" | "GLOBAL"): boolean {
    return market === "IDX";
  }

  private async getInstrumentsSnapshot(): Promise<InstrumentsSnapshot> {
    const cached = await this.cache.get<InstrumentsSnapshot>(INSTRUMENTS_CACHE_KEY);
    if (cached && !cached.isStale) {
      return cached.value;
    }

    if (!circuitBreaker.canExecute(this.name)) {
      if (cached) return cached.value;
      throw new ProviderError(this.name, "Circuit breaker open");
    }

    try {
      const { instruments, asOf, latencyMs } = await this.client.getInstruments();
      circuitBreaker.recordSuccess(this.name, latencyMs);
      const snapshot: InstrumentsSnapshot = { items: instruments, asOf };
      await this.cache.set(
        INSTRUMENTS_CACHE_KEY,
        snapshot,
        INSTRUMENTS_TTL_SECONDS,
        INSTRUMENTS_TTL_SECONDS * 4,
      );
      return snapshot;
    } catch (error) {
      circuitBreaker.recordFailure(
        this.name,
        error instanceof ProviderError ? String(error.statusCode ?? error.code) : "ERR",
      );
      if (cached) return cached.value;
      throw error;
    }
  }

  private toTicker(
    item: ApiCoIdInstrument,
    fetchedAt: string,
    asOf?: string,
    fromStaleCache = false,
  ): MarketTicker | null {
    if (item.last === null || item.last === undefined || item.last <= 0) return null;
    const sym = item.symbol.trim().toUpperCase();

    return {
      provider: this.name,
      assetClass: "stock",
      assetId: `${sym}:IDX`,
      symbol: sym,
      name: item.name,
      exchange: "IDX",
      quoteCurrency: "IDR",
      price: toDecimalString(item.last),
      change24hPercent:
        item.change_pct !== null && item.change_pct !== undefined
          ? toDecimalString(item.change_pct)
          : undefined,
      marketCap:
        item.market_cap !== null && item.market_cap !== undefined
          ? toDecimalString(item.market_cap)
          : undefined,
      dataFeedType: "delayed_or_eod",
      sourceLabel: "Sumber: Api.co.id (IDX) — EOD/delayed",
      sourceUpdatedAt: asOf ? new Date(asOf).toISOString() : undefined,
      fetchedAt,
      isStale: fromStaleCache,
      fromStaleCache,
    };
  }

  async getBatchQuotes(symbols: string[]): Promise<Map<string, MarketTicker>> {
    const result = new Map<string, MarketTicker>();
    if (!this.isConfigured() || symbols.length === 0) return result;

    const clean = Array.from(
      new Set(symbols.map((s) => s.trim().toUpperCase().replace(".JK", "").replace(":IDX", ""))),
    );
    const snapshot = await this.getInstrumentsSnapshot();
    const bySymbol = new Map(snapshot.items.map((item) => [item.symbol.trim().toUpperCase(), item]));
    const fetchedAt = nowIsoUtc();

    for (const sym of clean) {
      const item = bySymbol.get(sym);
      if (!item) continue;
      const ticker = this.toTicker(item, fetchedAt, snapshot.asOf);
      if (ticker) result.set(sym, ticker);
    }
    return result;
  }

  async getQuote(query: StockQuoteQuery): Promise<MarketTicker | null> {
    if (!this.isConfigured()) return null;
    const sym = query.symbol.trim().toUpperCase().replace(".JK", "").replace(":IDX", "");
    const batch = await this.getBatchQuotes([sym]);
    return batch.get(sym) ?? null;
  }

  async searchStocks(query: string, limit = 8): Promise<AssetSearchResult[]> {
    if (!this.isConfigured()) return [];
    const clean = query.trim().toUpperCase();
    if (!clean) return [];

    try {
      const snapshot = await this.getInstrumentsSnapshot();
      return snapshot.items
        .filter(
          (item) =>
            item.symbol.toUpperCase().includes(clean) || item.name.toUpperCase().includes(clean),
        )
        .slice(0, limit)
        .map((item) => ({
          provider: this.name,
          assetClass: "stock" as const,
          assetId: `${item.symbol.toUpperCase()}:IDX`,
          symbol: item.symbol.toUpperCase(),
          name: item.name,
          exchange: "IDX",
          market: "IDX" as const,
          currency: "IDR",
        }));
    } catch {
      return [];
    }
  }

  async getHistoricalCandles(query: StockQuoteQuery, range: ChartRange): Promise<Candle[]> {
    if (!this.isConfigured()) return [];
    const sym = query.symbol.trim().toUpperCase().replace(".JK", "").replace(":IDX", "");
    const key = CacheKeys.stockSeries(this.name, sym, range);
    const cached = await this.cache.get<Candle[]>(key);
    if (cached && !cached.isStale) {
      return cached.value;
    }

    if (!circuitBreaker.canExecute(this.name)) {
      return cached ? cached.value : [];
    }

    try {
      const { bars, latencyMs } = await this.client.getDailyBars(sym);
      circuitBreaker.recordSuccess(this.name, latencyMs);

      const sinceMs = Date.now() - RANGE_DAYS[range] * 86_400_000;
      const candles: Candle[] = bars
        .filter((bar) => bar.close > 0)
        .map((bar) => ({
          timestamp: new Date(`${bar.date.slice(0, 10)}T00:00:00+07:00`).toISOString(),
          open: toDecimalString(bar.open),
          high: toDecimalString(bar.high),
          low: toDecimalString(bar.low),
          close: toDecimalString(bar.close),
          volume:
            bar.volume !== null && bar.volume !== undefined
              ? toDecimalString(bar.volume)
              : undefined,
        }))
        .filter((candle) => Date.parse(candle.timestamp) >= sinceMs)
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

      await this.cache.set(key, candles, DAILY_TTL_SECONDS, DAILY_TTL_SECONDS * 3);
      return candles;
    } catch (error) {
      circuitBreaker.recordFailure(
        this.name,
        error instanceof ProviderError ? String(error.statusCode ?? error.code) : "ERR",
      );
      return cached ? cached.value : [];
    }
  }

  getProviderStatus(): ProviderStatus {
    if (!this.isConfigured()) {
      return {
        provider: this.name,
        status: "unconfigured",
        configured: false,
        detail: "Set API_CO_ID_KEY untuk saham Indonesia (IDX) - gratis 500 hit/bulan di api.co.id",
      };
    }
    const snap = circuitBreaker.getSnapshot(this.name);
    return {
      provider: this.name,
      status: snap.state,
      configured: true,
      lastSuccessAt: snap.lastSuccessAt,
      lastErrorAt: snap.lastErrorAt,
      lastErrorCode: snap.lastErrorCode,
      latencyMs: snap.latencyMs,
      detail: "Api.co.id IDX - EOD/delayed, free tier 500 hit/bulan",
    };
  }
}
