import { COLD_ANCHOR_SHARDS, COLD_ANCHOR_SHARD_KEYS } from "../../lib/cold-anchor-shards.ts";

export const prerender = true;

export function getStaticPaths() {
  return COLD_ANCHOR_SHARD_KEYS.map((shard) => ({ params: { shard } }));
}

export function GET({ params }: { params: { shard: string } }): Response {
  return new Response(JSON.stringify(COLD_ANCHOR_SHARDS[params.shard] ?? {}), {
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
    },
  });
}
