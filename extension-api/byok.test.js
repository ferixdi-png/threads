import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MODELS, buildRequest, extractText, kieRequest, seal, unseal } from "./byok.js";

test("all model requests keep instructions and a fixed Kie endpoint", () => {
  for (const id of Object.keys(MODELS)) {
    const request = buildRequest(id, "INSTRUCTIONS", "POST");
    assert.equal(new URL(request.url).origin, "https://api.kie.ai");
    assert.equal(request.body.stream, false);
    assert.match(JSON.stringify(request.body), /INSTRUCTIONS/);
    assert.match(JSON.stringify(request.body), /POST/);
  }
  assert.equal(Object.keys(MODELS).length,39);
  assert.throws(() => buildRequest("constructor", "", ""));
});
test("response adapters ignore thinking and normalize text", () => {
  for (const id of ["deepseek-v4-1-flash", "gpt-6-1-terra"]) {
    assert.equal(extractText(id, {status:"completed",output:[
      {type:"reasoning",summary:[{text:"not output"}]},
      {type:"message",role:"assistant",content:[{type:"output_text",text:"OK"}]}
    ]}),"OK");
  }
  assert.equal(extractText("gemini-4-hydrogen",{choices:[{finish_reason:"stop",message:{content:"OK"}}]}),"OK");
  assert.equal(extractText("claude-haiku-5-5",{stop_reason:"end_turn",content:[{type:"thinking",thinking:"ignore"},{type:"text",text:"OK"}]}),"OK");
  assert.throws(()=>extractText("deepseek-v4-1-flash",{status:"incomplete",output:[]}));
  assert.throws(()=>extractText("claude-haiku-5-5",{content:[]}));
});
test("AES-GCM secrets are owner-bound, authenticated, and randomized", () => {
  const secret=crypto.randomBytes(32);
  const key="mock-secret-123";
  const encrypted=seal(key,secret,"license:a");
  assert.ok(!encrypted.includes(key));
  assert.notEqual(encrypted,seal(key,secret,"license:a"));
  assert.equal(unseal(encrypted,secret,"license:a"),key);
  assert.throws(()=>unseal(encrypted,secret,"license:b"));
  assert.throws(()=>unseal(encrypted,crypto.randomBytes(32),"license:a"));
  const parts=encrypted.split(".");
  parts[3]=Buffer.from("tampered").toString("base64url");
  assert.throws(()=>unseal(parts.join("."),secret,"license:a"));
});
test("Kie HTTP 200 errors are handled without leaking keys or repeating", async () => {
  let calls=0;
  await assert.rejects(kieRequest("https://api.kie.ai/openai/v1/responses","mock-secret",{},async(url,options)=>{
    calls++;
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.Authorization,"Bearer mock-secret");
    return new Response(JSON.stringify({code:402,msg:"mock-secret"}),{status:200});
  }),e=>e.message.includes("недостаточно кредитов")&&!e.message.includes("mock-secret"));
  assert.equal(calls,1);
});
test("external URLs rejected before any API call", async () => {
  let calls=0;
  await assert.rejects(kieRequest("https://example.com","mock-secret",{},async()=>{calls++;}));
  assert.equal(calls,0);
});

test("every registry model normalizes its own protocol",()=>{
  for(const [id,m] of Object.entries(MODELS)){
    const sample=m.protocol==="responses"?{status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"OK"}]}]}:m.protocol==="completions"?{choices:[{finish_reason:"stop",message:{content:"OK"}}]}:{stop_reason:"end_turn",content:[{type:"text",text:"OK"}]};
    assert.equal(extractText(id,sample),"OK",id);
  }
});


test("settings sessions and generation are independent, with owner-scoped usage counters", async () => {
  const {default: express}=await import("express");
  const {default: jwt}=await import("jsonwebtoken");
  const {installByok}=await import("./byok.js");
  const secret=crypto.randomBytes(32);
  const signingKey=crypto.createHmac("sha256",secret).update("ferixdi-byok-session-v1").digest();
  const prevEnabled=process.env.BYOK_ENABLED,prevKey=process.env.BYOK_ENCRYPTION_KEY;
  process.env.BYOK_ENABLED="true";process.env.BYOK_ENCRYPTION_KEY=secret.toString("hex");
  const telegram=crypto.createHash("sha256").update("12345").digest("hex"), installation="b".repeat(64);
  const row={encrypted_key:seal("fake-secret",secret,installation+":"+telegram),model_id:"deepseek-v4-1-flash",telegram_user_hash:telegram};
  const writes=[],schemas=[];let failWrite=false,match=true;
  const pool={async query(q,values){
    if(typeof q==="object"){if(failWrite)throw Error("db error");writes.push(q);return {rowCount:1}}
    if(q.startsWith("CREATE TABLE")){schemas.push(q);return {}}
    if(q.startsWith("SELECT s.encrypted_key,s.model_id"))return {rows:match?[row]:[]};
    if(q.startsWith("SELECT l.installation_hash,l.activated_at")) {
      assert.match(q,/u.telegram_user_hash=l.telegram_user_hash/);
      return {rows:values[0]===telegram?[{installation_hash:installation,activated_at:new Date(),model_id:row.model_id,success_count:"2",error_count:"1",last_result:"ok"}]:[]};
    }
    if(q.startsWith("SELECT l.installation_hash FROM"))return {rowCount:values[0]===installation&&values[1]===telegram?1:0};
    if(q.startsWith("SELECT 1 FROM"))return {rowCount:1};
    if(q.startsWith("INSERT INTO byok_login_replay"))return {rowCount:1};
    if(q.startsWith("DELETE FROM byok_login_replay"))return {rowCount:0};
    throw Error("unexpected query: "+q);
  }};
  const app=express();app.use(express.json());
  const byok=installByok({app,pool,validTelegramLogin:()=>true,telegramBotUsername:"mock_bot",publicUrl:"https://example.com"});
  await byok.init(pool);
  assert.ok(schemas.some(s=>s.includes("PRIMARY KEY(installation_hash,telegram_user_hash)")));
  const server=app.listen(0,"127.0.0.1");await new Promise(r=>server.once("listening",r));
  const realFetch=globalThis.fetch;
  const url="http://127.0.0.1:"+server.address().port;
  const now=Math.floor(Date.now()/1000);
  const signed=(options={},claims={})=>jwt.sign({sub:telegram,...claims},signingKey,{algorithm:"HS256",audience:"ferixdi-byok",expiresIn:1800,...options});
  const cookie=token=>"ferixdi_byok="+token;
  const get=(path,token)=>realFetch(url+path,{headers:token?{cookie:cookie(token)}:{}});
  const post=(path,token,body,cookieOverride)=>realFetch(url+path,{method:"POST",headers:{cookie:cookieOverride||cookie(token),origin:"https://example.com","content-type":"application/json"},body:JSON.stringify(body)});
  try{
    const loginPage=await get("/settings");const state=loginPage.headers.getSetCookie()[0].match(/ferixdi_byok_state=([^;]+)/)[1];
    const login=await post("/settings/login",null,{state,user:{id:12345,hash:"mock"}},"ferixdi_byok_state="+state);
    assert.equal(login.status,200);
    const newCookie=login.headers.getSetCookie().find(x=>x.startsWith("ferixdi_byok="));
    assert.match(newCookie,/Max-Age=604800/);assert.match(newCookie,/HttpOnly/);assert.match(newCookie,/Secure/);assert.match(newCookie,/SameSite=Strict/);
    const token=newCookie.match(/ferixdi_byok=([^;]+)/)[1];
    const page=await get("/settings",token);const html=await page.text();assert.match(html,/Работа личного API/);
    const script=html.match(/<script nonce='[^']+'>([\s\S]*?)<\/script>/)[1];assert.doesNotThrow(()=>new Function(script));
    const data=await get("/settings/data",token);assert.equal(data.status,200);assert.equal(data.headers.getSetCookie().length,0);assert.equal((await data.json()).licenses[0].stats.total,3);
    const legacy=await get("/settings/data",signed());assert.match(legacy.headers.getSetCookie()[0],/Max-Age=604800/);
    const rolling=await get("/settings/data",signed({expiresIn:2*86400},{authAt:now-5*86400}));assert.match(rolling.headers.getSetCookie()[0],/Max-Age=604800/);
    const cutoff=await get("/settings/data",signed({expiresIn:1800},{authAt:now-30*86400}));assert.equal(cutoff.status,401);
    const expired=signed({expiresIn:-1});
    assert.equal((await post("/settings/balance",expired,{installation})).status,401);
    assert.equal((await get("/settings/data")).status,401);
    const other=await get("/settings/data",signed({}, {sub:"a".repeat(64)}));assert.deepEqual((await other.json()).licenses,[]);
    const logout=await post("/settings/logout",signed(),{});assert.equal(logout.headers.getSetCookie().length,1);assert.match(logout.headers.getSetCookie()[0],/^ferixdi_byok=;/);
    // No web session, even after logout or expiry, is needed for generation.
    globalThis.fetch=async()=>new Response(JSON.stringify({output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"OK"}]}]}));
    assert.equal((await byok.generate(installation,{instructions:"PRIVATE",input:"POST"})).status,200);
    assert.deepEqual(writes[0].values,[installation,telegram,1,0,row.model_id,"ok"]);
    assert.doesNotMatch(JSON.stringify(writes),/fake-secret|PRIVATE|POST/);
    globalThis.fetch=async()=>new Response(JSON.stringify({code:402}));
    await assert.rejects(byok.generate(installation,{}),/недостаточно кредитов/);
    assert.deepEqual(writes[1].values,[installation,telegram,0,1,row.model_id,"error"]);
    failWrite=true;globalThis.fetch=async()=>new Response(JSON.stringify({output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"OK"}]}]}));
    assert.equal((await byok.generate(installation,{})).status,200);
    match=false;assert.equal(await byok.generate(installation,{}),null);
  }finally{
    globalThis.fetch=realFetch;await new Promise(r=>server.close(r));
    if(prevEnabled===undefined)delete process.env.BYOK_ENABLED;else process.env.BYOK_ENABLED=prevEnabled;
    if(prevKey===undefined)delete process.env.BYOK_ENCRYPTION_KEY;else process.env.BYOK_ENCRYPTION_KEY=prevKey;
  }
});
