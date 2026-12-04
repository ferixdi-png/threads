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
