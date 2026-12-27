// Prints the OpenAPI document of this checkout, without a server or a ledger.
import { openApi } from "../src/openapi.ts";
import { operations } from "../src/routes/operation.ts";
import { testApp } from "../src/test_support.ts";
import { version } from "../package.json";

console.log(JSON.stringify(openApi(operations(testApp().app), version), null, 2));
