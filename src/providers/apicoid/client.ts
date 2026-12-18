import { env } from "../../config/env.js";
import { ProviderError } from "../../utils/errors.js";
import { fetchJsonWithRetry } from "../../utils/http.js";
import {
  apiCoIdDailyResponseSchema,
  apiCoIdInstrumentsResponseSchema,
  type ApiCoIdDailyBar,
  type ApiCoIdInstrument,
} from "./schemas.js";

export class ApiCoIdClient {
  constructor(
    private readonly apiKey: string | undefined = env.API_CO_ID_KEY,
    private readonly baseUrl: string = env.API_CO_ID_BASE_URL,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  private getHeaders(): Record<string, string> {
    if (!this.apiKey) {
      throw new ProviderError(
        "apicoid",
        "API_CO_ID_KEY not configured",
        401,
        false,
        "Provider saham Indonesia (Api.co.id) belum dikonfigurasi.",
      );
    }
    return { "x-api-co-id": this.apiKey };
  }

  async getInstruments(index = "IHSG", limit = 1000) {
    const params = new URLSearchParams({ index, limit: String(limit) });
    const { data, latencyMs } = await fetchJsonWithRetry(
      `${this.baseUrl}/idx/v2/instruments?${params.toString()}`,
      { provider: "apicoid", headers: this.getHeaders() },
    );
    const parsed = apiCoIdInstrumentsResponseSchema.parse(data);
    if (!parsed.is_success) {
      throw new ProviderError("apicoid", parsed.message ?? "Gagal mengambil daftar instrumen IDX", 400, false);
    }
    const instruments: ApiCoIdInstrument[] = parsed.data.data;
    const asOf = parsed.data.meta?.as_of;
    return { instruments, asOf, latencyMs };
  }

  async getDailyBars(symbol: string) {
    const sym = encodeURIComponent(symbol.trim().toUpperCase().replace(".JK", "").replace(":IDX", ""));
    const { data, latencyMs } = await fetchJsonWithRetry(
      `${this.baseUrl}/idx/v2/chart/daily/${sym}`,
      { provider: "apicoid", headers: this.getHeaders() },
    );
    const parsed = apiCoIdDailyResponseSchema.parse(data);
    if (!parsed.is_success) {
      throw new ProviderError("apicoid", parsed.message ?? "Gagal mengambil data harian IDX", 400, false);
    }
    const bars: ApiCoIdDailyBar[] = parsed.data.data;
    const asOf = parsed.data.meta?.as_of;
    return { bars, asOf, latencyMs };
  }
}
