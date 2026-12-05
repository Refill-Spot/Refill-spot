import { z } from "zod";

export const menuTariffSchema = z
  .object({
    from: z.string().date(),
    until: z.string().date().optional(),
    sourceUrl: z.string().url().startsWith("https://"),
  })
  .refine((p) => !p.until || p.until >= p.from);
