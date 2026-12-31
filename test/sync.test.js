"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const root = path.resolve(__dirname, "..");
const row = (n, available, committed=0, policy="DENY", sku="DY-"+n) => ({
  sku, available, committed, policy, item:"gid://shopify/InventoryItem/"+n, id:"gid://shopify/ProductVariant/"+n
});
function run(t, records, feed, options={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bike-sync-test-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const xml=path.join(dir,"feed.xml"), fixture=path.join(dir,"fixture.json"), calls=path.join(dir,"calls.ndjson"), state=path.join(dir,"state.json");
  fs.writeFileSync(xml,"<SHOP>"+Object.entries(feed).map(([sku,n])=>`<SHOPITEM><CODE>${sku}</CODE><STOCK_ITEM>${n}</STOCK_ITEM></SHOPITEM>`).join("")+"</SHOP>");
  fs.writeFileSync(fixture,JSON.stringify({records, conflict:options.conflict,effectiveVersion:options.effectiveVersion}));
  const proc=spawnSync(process.execPath,["--require",path.join(root,"test/mock-shopify.cjs"),path.join(root,"sync.js")],{
    env:{PATH:process.env.PATH,SHOPIFY_STORE_DOMAIN:"mock-shop.invalid",SHOPIFY_ADMIN_TOKEN:"test-only",FEED_FILE:xml,
      MIN_FEED_ITEMS:options.floor || "1", MOCK_FIXTURE:fixture, MOCK_CALLS:calls, FEED_STATE_FILE:state, ...options.env},
    encoding:"utf8", timeout:10000
  });
  const requests=fs.existsSync(calls)?fs.readFileSync(calls,"utf8").trim().split("\n").map(x=>JSON.parse(x)):[];
  return {proc,requests,mutations:requests.filter(x=>x.query.includes("inventorySetQuantities")),policy:requests.filter(x=>x.query.includes("productVariantsBulkUpdate")),state:fs.existsSync(state)};
}
test("sets only managed, changed feed quantities; subtracts commitments, floors zero, keeps scope", t=>{
  const r=run(t,[row(1,3,2),row(2,7,10),row(3,5),row(4,8),row(5,2,0,"CONTINUE","SADA-5")],{"DY-1":10,"DY-2":1,"DY-3":5,"SADA-5":9});
  assert.equal(r.proc.status,0,r.proc.stderr); assert.equal(r.mutations.length,1); assert.equal(r.policy.length,0);
  assert.deepEqual(r.mutations[0].variables.input.quantities.map(x=>[x.inventoryItemId,x.quantity,x.changeFromQuantity]),[[row(1,3).item,8,3],[row(2,7).item,0,7]]);
  assert.match(r.proc.stdout,/requested=2026-10, effective=2026-10/); assert.ok(r.state);
});
test("no stock mutation for unchanged stock; policy-only update stays supported",t=>{
  const r=run(t,[row(1,7,0,"CONTINUE"),row(2,3)],{"DY-1":7,"DY-2":3});
  assert.equal(r.proc.status,0,r.proc.stderr);assert.equal(r.mutations.length,0);assert.equal(r.policy.length,1);
  assert.deepEqual(r.policy[0].variables.variants,[{id:row(1,7).id,inventoryPolicy:"DENY"}]);
});
test("dry run performs reads but no mutations",t=>{
  const r=run(t,[row(1,1,0,"CONTINUE")],{"DY-1":4},{env:{DRY_RUN:"1"}});
  assert.equal(r.proc.status,0,r.proc.stderr);assert.equal(r.mutations.length,0);assert.equal(r.policy.length,0);assert.equal(r.state,false);
});
test("small/malformed feed aborts before any Shopify call",t=>{
  const r=run(t,[row(1,1)],{"DY-1":4},{floor:"10"});
  assert.equal(r.proc.status,1); assert.match(r.proc.stderr,/aborting without writes/);assert.equal(r.requests.length,0);assert.equal(r.state,false);
});
test("stale quantity fails without marking state or blind retry; next fresh run recomputes",t=>{
  const first=run(t,[row(1,4,0)],{"DY-1":10},{conflict:true});
  assert.equal(first.proc.status,1);assert.match(first.proc.stderr,/CHANGE_FROM_QUANTITY_STALE/);assert.equal(first.mutations.length,1);assert.equal(first.state,false);
  const next=run(t,[row(1,3,1)],{"DY-1":10});
  assert.equal(next.proc.status,0,next.proc.stderr);assert.equal(next.mutations[0].variables.input.quantities[0].quantity,9);assert.equal(next.mutations[0].variables.input.quantities[0].changeFromQuantity,3);
  assert.notEqual(first.mutations[0].variables.idempotencyKey,next.mutations[0].variables.idempotencyKey);
});
test("batches 251 writes into separate idempotency keys",t=>{
  const records=Array.from({length:251},(_,i)=>row(i,1));const feed=Object.fromEntries(records.map(x=>[x.sku,3]));
  const r=run(t,records,feed);
  assert.equal(r.proc.status,0,r.proc.stderr);assert.deepEqual(r.mutations.map(x=>x.variables.input.quantities.length),[250,1]);assert.notEqual(r.mutations[0].variables.idempotencyKey,r.mutations[1].variables.idempotencyKey);
});
test("missing location has explicit null compare field for legacy behavior",t=>{
  const r=run(t,[row(1,null)],{"DY-1":3});
  assert.equal(r.proc.status,0,r.proc.stderr);assert.equal(r.mutations[0].variables.input.quantities[0].changeFromQuantity,null);
});
