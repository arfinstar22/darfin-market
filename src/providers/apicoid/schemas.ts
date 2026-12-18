import { z } from "zod";

const metaSchema = z
  .object({
    count: z.number().optional(),
    cursor: z.string().nullable().optional(),
    as_of: z.string().optional(),
  })
  .optional();

export const apiCoIdInstrumentSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  sector: z.string().nullable().optional(),
  subsector: z.string().nullable().optional(),
  board: z.string().nullable().optional(),
  listing_date: z.string().nullable().optional(),
  shares_outstanding: z.number().nullable().optional(),
  indexes: z.array(z.string()).optional(),
  last: z.number().nullable().optional(),
  change_pct: z.number().nullable().optional(),
  market_cap: z.number().nullable().optional(),
});
export type ApiCoIdInstrument = z.infer<typeof apiCoIdInstrumentSchema>;

export const apiCoIdInstrumentsResponseSchema = z.object({
  is_success: z.boolean(),
  message: z.string().optional(),
  data: z.object({
    message: z.string().optional(),
    data: z.array(apiCoIdInstrumentSchema),
    meta: metaSchema,
  }),
});

export const apiCoIdInstrumentResponseSchema = z.object({
  is_success: z.boolean(),
  message: z.string().optional(),
  data: z.object({
    message: z.string().optional(),
    data: apiCoIdInstrumentSchema,
    meta: metaSchema,
  }),
});

export const apiCoIdDailyBarSchema = z.object({
  date: z.string(),
  unix_date: z.number().optional(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().nullable().optional(),
  value: z.number().nullable().optional(),
});
export type ApiCoIdDailyBar = z.infer<typeof apiCoIdDailyBarSchema>;

export const apiCoIdDailyResponseSchema = z.object({
  is_success: z.boolean(),
  message: z.string().optional(),
  data: z.object({
    message: z.string().optional(),
    data: z.array(apiCoIdDailyBarSchema),
    meta: metaSchema,
  }),
});
