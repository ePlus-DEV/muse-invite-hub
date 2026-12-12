import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareWorkerConfig } from "./prepare-deploy.mjs";

const source = readFileSync(new URL("./wrangler.toml",import.meta.url),"utf8");
const sha = "a".repeat(40);
const id = "b".repeat(32);
const dbId = "123e4567-e89b-12d3-a456-426614174000";

test("Worker deploy preparation preserves script identity and pins existing KV",()=>{
  const prepared = prepareWorkerConfig(source,{namespaceId:id,databaseId:dbId,revision:sha});
  assert.match(prepared,/^name = "muse-invite-hub-telegram"$/m);
  assert.match(prepared,/^main = "worker.mjs"$/m);
  assert.match(prepared,/^binding = "BOT_STATE"$/m);
  assert.match(prepared,/^id = "b{32}"$/m);
  assert.match(prepared,/^BUILD_SHA = "a{40}"$/m);
  assert.equal((prepared.match(/^\[vars\]$/gm)||[]).length,1);
  assert.doesNotMatch(prepared,/^id = "REPLACE_WITH_KV_NAMESPACE_ID"$/m);
  assert.match(prepared,/^binding = "BOT_DB"$/m);
  assert.match(prepared,/^database_name = "muse-invite-hub-bot-db"$/m);
  assert.match(prepared,/^database_id = "123e4567-e89b-12d3-a456-426614174000"$/m);
  assert.doesNotMatch(prepared,/REPLACE_WITH_D1_DATABASE_ID/);
});

test("fail closed for missing or invalid KV namespace and source revision",()=>{
  for(const kv of [undefined,"","INVALID", "0".repeat(31)]) {
    assert.throws(()=>prepareWorkerConfig(source,{namespaceId:kv,databaseId:dbId,revision:sha}),/EXISTING 32-hex/);
  }
  assert.throws(()=>prepareWorkerConfig(source,{namespaceId:id,databaseId:dbId,revision:"main"}),/Git commit SHA/);
  assert.throws(()=>prepareWorkerConfig(source.replace("muse-invite-hub-telegram","other-worker"),{
    namespaceId:id,revision:sha
  }),/Unexpected Wrangler/);
});

test("never silently switch an existing BOT_STATE namespace",()=>{
  const withId=source.replace("REPLACE_WITH_KV_NAMESPACE_ID",id);
  assert.match(prepareWorkerConfig(withId,{databaseId:dbId,revision:sha}),/^id = "b{32}"$/m);
  assert.throws(()=>prepareWorkerConfig(withId,{
    namespaceId:"c".repeat(32),databaseId:dbId,revision:sha
  }),/Refusing to change/);
  assert.throws(()=>prepareWorkerConfig(withId.replace('binding = "BOT_STATE"','binding = "OTHER"'),{
    databaseId:dbId,revision:sha
  }),/exactly one BOT_STATE/);
});

test("fail closed for missing or invalid D1 database ID",()=>{
  for(const db of [undefined,"","INVALID","b".repeat(32)]) {
    assert.throws(()=>prepareWorkerConfig(source,
      {namespaceId:id,databaseId:db,revision:sha}),/MUSE_BOT_DB_ID/);
  }
  assert.throws(()=>prepareWorkerConfig(
    source.replace('binding = "BOT_DB"','binding = "OTHER_DB"'),
    {namespaceId:id,databaseId:dbId,revision:sha}),/exactly one BOT_DB/);
});

test("never silently switch an existing BOT_DB database",()=>{
  const withDb=source.replace("REPLACE_WITH_D1_DATABASE_ID",dbId);
  assert.match(prepareWorkerConfig(withDb,{namespaceId:id,revision:sha}),
    /^database_id = "123e4567-e89b-12d3-a456-426614174000"$/m);
  assert.throws(()=>prepareWorkerConfig(withDb,{
    namespaceId:id,
    databaseId:"123e4567-e89b-12d3-a456-426614174001",revision:sha
  }),/Refusing to change an existing BOT_DB/);
});
