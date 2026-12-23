import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { makeBotStateStore } from "./d1-state.mjs";
import { handleIndexRequest } from "./github-index-worker.mjs";
import { makeIndexClient, writeSnapshot } from "../scripts/d1-github-index.mjs";

test("signed D1 contributor snapshots are durable and incomplete replacements leave the prior generation intact",async()=>{
  const sql = new DatabaseSync(":memory:");
  const db = {
    prepare(query) {
      const stmt = sql.prepare(query);
      return {run:()=>stmt.run(),bind:(...args)=>({
        first:()=>stmt.get(...args),
        run:()=>({meta:stmt.run(...args)})
      })};
    },
    batch:async statements=>statements.map(s=>s.run())
  };
  let time = Date.now();
  const now = ()=>time;
  const store = makeBotStateStore(db,now);
  const secret = "example-012345678901234567890";
  const request = (url,opts)=>handleIndexRequest(new Request(url,opts),{store,secret,now,equal:(a,b)=>a===b});
  const client = makeIndexClient({endpoint:"https://example.org/telegram/notify",secret,now,request});
  const kind = "contributors";
  const row = {number:4,login:"sam",issues:2,prs:1,merged:0,feedback:0,commits:1,codes:1};
  await writeSnapshot(client,kind,[row],time,time);
  const {head} = await client(kind,{action:"head"});
  time += 7200000;
  await writeSnapshot(client,kind,[row],time,time);
  assert.deepEqual((await client(kind,{action:"head"})).head,head);
  assert.deepEqual((await client(kind,{action:"chunk",generation:head.generation,index:0})).rows,[row]);
  await assert.rejects(client(kind,{action:"commit",generation:crypto.randomUUID(),count:1,since:time,fullAt:time}));
  assert.deepEqual((await client(kind,{action:"head"})).head,head);
  await assert.rejects(writeSnapshot(client,kind,[{...row,body:"private"}],time,time));
  await writeSnapshot(client,kind,[{...row,issues:3}],time,time);
  await assert.rejects(client(kind,{action:"chunk",generation:head.generation,index:0}),/404/);
  assert.equal(sql.prepare("SELECT count(*) n FROM bot_state").get().n,2);
  const latest = (await client(kind,{action:"head"})).head;
  sql.prepare("DELETE FROM bot_state WHERE key=?").run("github-index:v1:contributors:"+latest.generation+":0");
  await writeSnapshot(client,kind,[{...row,issues:3}],time,time);
  const repaired = (await client(kind,{action:"head"})).head;
  assert.notEqual(repaired.generation,latest.generation);
  assert.deepEqual((await client(kind,{action:"chunk",generation:repaired.generation,index:0})).rows,[{...row,issues:3}]);
  sql.close();
});
