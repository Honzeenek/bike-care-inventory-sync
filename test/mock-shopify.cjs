"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const fixture = JSON.parse(fs.readFileSync(process.env.MOCK_FIXTURE, "utf8"));
let page = 0;
const record = (payload) => fs.appendFileSync(process.env.MOCK_CALLS, JSON.stringify(payload) + "\n");
const reply = (data) => new Response(JSON.stringify({data}), {
  headers: {"Content-Type": "application/json", "X-Shopify-API-Version": fixture.effectiveVersion || "2026-10"},
});
global.fetch = async (url, opts) => {
  assert.equal(url, "https://mock-shop.invalid/admin/api/2026-10/graphql.json");
  const {query, variables} = JSON.parse(opts.body);
  record({query, variables});
  if (query.includes("query($cursor")) {
    const all = fixture.records;
    const batch = all.slice(page * 250, ++page * 250);
    return reply({productVariants: {edges: batch.map(r => ({node:{
      id: r.id, sku:r.sku, product:{id:r.productId || "gid://shopify/Product/1"}, inventoryPolicy:r.policy || "DENY",
      inventoryItem:{id:r.item, tracked:true, inventoryLevel:r.available === null ? null : {
        quantities:[{name:"available",quantity:r.available},{name:"committed",quantity:r.committed || 0}]
      }}
    }})),pageInfo:{hasNextPage:page*250<all.length,endCursor: String(page)}}});
  }
  if (query.includes("inventorySetQuantities")) {
    assert.match(query, /@idempotent\(key: \$idempotencyKey\)/);
    assert.match(variables.idempotencyKey, /^[0-9a-f-]{36}$/);
    assert.equal("ignoreCompareQuantity" in variables.input,false);
    for(const q of variables.input.quantities) assert.ok(Object.hasOwn(q,"changeFromQuantity"));
    return reply({inventorySetQuantities:{userErrors:fixture.conflict ? [{field:["input","quantities","0","changeFromQuantity"],message:"CHANGE_FROM_QUANTITY_STALE"}]:[]}});
  }
  if (query.includes("productVariantsBulkUpdate")) return reply({productVariantsBulkUpdate:{userErrors:[]}});
  throw Error("Unexpected operation: " + query);
};
