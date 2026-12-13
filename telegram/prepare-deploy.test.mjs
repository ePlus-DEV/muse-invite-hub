import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareWorkerConfig } from "./prepare-deploy.mjs";

const source = readFileSync(new URL("./wrangler.toml",import.meta.url),"utf8");
const sha = "a".repeat(40);
const dbId = "123e4567-e89b-12d3-a456-426614174000";

test("Worker deploy preparation preserves script identity and requires only D1",()=>{
  const prepared = prepareWorkerConfig(source,{databaseId:dbId,revision:sha});
  assert.match(prepared,/^name = "muse-invite-hub-telegram"$/m);
  assert.match(prepared,/^main = "worker.mjs"$/m);
  assert.doesNotMatch(prepared,/BOT_STATE|kv_namespaces/);
  assert.match(prepared,/^BUILD_SHA = "a{40}"$/m);
  assert.equal((prepared.match(/^\[vars\]$/gm)||[]).length,1);
  assert.match(prepared,/^binding = "BOT_DB"$/m);
  assert.match(prepared,/^database_name = "muse-invite-hub-bot-db"$/m);
  assert.match(prepared,/^database_id = "123e4567-e89b-12d3-a456-426614174000"$/m);
  assert.doesNotMatch(prepared,/REPLACE_WITH_D1_DATABASE_ID/);
});

test("reject legacy bindings and invalid revisions",()=>{
  assert.throws(()=>prepareWorkerConfig(source+"\n[[kv_namespaces]]",{databaseId:dbId,revision:sha}),/legacy KV/);
  assert.throws(()=>prepareWorkerConfig(source,{databaseId:dbId,revision:"main"}),/Git commit SHA/);
  assert.throws(()=>prepareWorkerConfig(source.replace("muse-invite-hub-telegram","other-worker"),{
    revision:sha
  }),/Unexpected Wrangler/);
});

test("fail closed for missing or invalid D1 database ID",()=>{
  for(const db of [undefined,"","INVALID","b".repeat(32)]) {
    assert.throws(()=>prepareWorkerConfig(source,
      {databaseId:db,revision:sha}),/MUSE_BOT_DB_ID/);
  }
  assert.throws(()=>prepareWorkerConfig(
    source.replace('binding = "BOT_DB"','binding = "OTHER_DB"'),
    {databaseId:dbId,revision:sha}),/exactly one BOT_DB/);
});

test("never silently switch an existing BOT_DB database",()=>{
  const withDb=source.replace("REPLACE_WITH_D1_DATABASE_ID",dbId);
  assert.match(prepareWorkerConfig(withDb,{revision:sha}),
    /^database_id = "123e4567-e89b-12d3-a456-426614174000"$/m);
  assert.throws(()=>prepareWorkerConfig(withDb,{
    
    databaseId:"123e4567-e89b-12d3-a456-426614174001",revision:sha
  }),/Refusing to change an existing BOT_DB/);
});
