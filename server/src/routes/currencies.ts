import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { currencyDigits } from "../ledger/currencies.ts";
import { registerContracts } from "./_fields.ts";

const currencyResponse = z.strictObject({
  code: z.string(),
  minorDigits: z.number().int().describe("Decimal scale of this currency's minor units."),
  frozen: z.boolean().describe("True when the ledger already holds this scale for good. False means the first amount written in this currency freezes it."),
});

export const currenciesRouter = new Hono<AppEnv>();

currenciesRouter.get("/:code", (c) => {
  const code = c.req.param("code");
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new DomainError("code must be an uppercase ISO 4217 code such as USD", 400, "validation_failed");
  }
  const config = c.get("config");
  const plan = { code: config.defaultCurrency, minorDigits: config.currencyMinorDigits };
  return c.json(currencyDigits(c.get("db"), plan, code) satisfies z.input<typeof currencyResponse>);
});

registerContracts("/api/v1/currencies", {
  "GET /:code": { summary: "Read a currency's decimal scale",
    description: "Returns the scale a currency has in this ledger, or the one it would get on first use. Clients parse amounts in a currency the ledger has not met yet with this scale instead of asking Intl.",
    responses: { 200: currencyResponse } },
});
