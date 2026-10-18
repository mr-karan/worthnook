import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { REFUSAL_REASONS } from "../statements/extract/types.ts";
import { readStatementUpload } from "../statements/upload.ts";
import { registerContracts } from "./_fields.ts";

const uploadForm = z.strictObject({
  accountId: z.string().min(1).max(256),
  file: z.instanceof(File).meta({ type: "string", format: "binary", description: "One PDF, CSV or XLSX statement, at most 10 MB." }),
  password: z.string().min(1).max(256).optional()
    .meta({ description: "The PDF's password. Used for this request only; never stored or logged." }),
});

const money = z.number().int();
const nullableMoney = money.nullable();
const categorySource = z.enum(["rule", "learned", "dictionary", "history", "model", "none"]);
const source = z.number().int().describe("The row or line number in the file, or the page of a scan.");

const uploadResponse = z.strictObject({
  accountId: z.string(),
  currency: z.string(),
  source: z.enum(["text", "images"]).describe("text: rows grounded against the extracted text. images: rows read from page images of a scan, all unverified."),
  rows: z.array(z.discriminatedUnion("status", [
    z.strictObject({
      status: z.enum(["new", "card_payment", "recorded", "possible_duplicate"])
        .describe("new and card_payment are missing from the ledger and can be booked. recorded is already in it. possible_duplicate may be."),
      line: z.strictObject({
        lineId: z.string(), importedId: z.string(), date: z.string(), amountCents: money,
        payee: z.string().nullable(), notes: z.string().nullable(),
      }).describe("Send every line unchanged to /import/confirm, with the selected lineIds."),
      source,
      description: z.string(),
      balanceCents: nullableMoney,
      reference: z.string().nullable(),
      verified: z.boolean().describe("False when no extracted text confirms the row. Show it to a person before booking."),
      categoryId: z.string().nullable(),
      categorySource,
      transactionIds: z.array(z.string()).describe("The ledger rows a recorded row is, or a possible duplicate may be. Empty otherwise."),
      bookable: z.boolean(),
      selectedByDefault: z.boolean().describe("New and verified: selected before the person changes anything."),
    }),
    z.strictObject({
      status: z.literal("refused"),
      source,
      description: z.string().describe("The text the server read on that line."),
      reason: z.enum(REFUSAL_REASONS),
      refusal: z.string().describe("Why the server refused the line, for a person."),
      bookable: z.literal(false),
      selectedByDefault: z.literal(false),
    }),
  ])).describe("Every line the model read, in file order."),
  balanceCheck: z.strictObject({
    openingBalanceCents: nullableMoney,
    closingBalanceCents: nullableMoney,
    netCents: money,
    status: z.enum(["agrees", "differs", "unknown"]),
    differenceCents: money,
  }),
});

export const importStatementsRouter = new Hono<AppEnv>();

importStatementsRouter.post("/statements", async (c) => {
  if (!c.req.header("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    throw new DomainError("Send the statement as multipart/form-data.", 415, "unsupported_media_type");
  }
  const form = uploadForm.parse(await c.req.parseBody());
  const file = { name: form.file.name, bytes: new Uint8Array(await form.file.arrayBuffer()) };
  const result = await readStatementUpload(c.get("db"), c.get("config"), form.accountId, file, form.password);
  return c.json(result satisfies z.input<typeof uploadResponse>);
});

registerContracts("/api/v1/import", {
  "POST /statements": {
    summary: "Read a statement file into rows",
    description: "Reads one PDF, CSV or XLSX statement for one account. The file becomes raw text or a raw cell grid, and the configured model finds the rows in it. A row whose amount, balance or date is not written on the line it cites, or whose sign the running balance contradicts, comes back as a refused row with the reason, not repaired. A PDF with no text layer is rendered to page images (at most 10 pages) and its rows come back unverified. The rows are reconciled against the ledger like /import/reconcile, and each row carries its status, whether it can be booked, whether it starts selected, and a suggested category. A balance check comes with them. Nothing is written and the file is not kept. Book rows with /import/confirm.",
    body: uploadForm,
    bodyMediaType: "multipart/form-data",
    responses: { 200: uploadResponse },
    errors: {
      413: { description: "The file or statement is too large.", codes: ["file_too_large", "statement_too_long"] },
      415: { description: "The body is not multipart, or the file is not a PDF, CSV or XLSX.", codes: ["unsupported_media_type", "unsupported_file_type"] },
      422: { description: "The file cannot be read: an empty file, a wrong or missing PDF password, or a damaged file.", codes: ["empty_file", "password_required", "password_incorrect", "unreadable_file"] },
      503: { description: "AI is not configured, and every statement is read by the model.", codes: ["ai_not_configured"] },
    },
  },
});
