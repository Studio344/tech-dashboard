// The table is web/redirects/entry-id-redirects.data.ts. web/functions is part
// of the Publisher fingerprint (worker/publisher-contract.json), so a table kept
// here would force a Worker rollout every time it is refreshed.
export { ENTRY_ID_REDIRECTS_DATA } from "../../redirects/entry-id-redirects.data.ts";
