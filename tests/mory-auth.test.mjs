import { test } from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../apps/web/functions/api/mory-auth.js";

const origin="https://mory.example";
const env={MORY_ORIGIN:origin,MORY_CLIENT_ID:"example",MORY_APP_SLUG:"demo",MORY_CLIENT_SECRET:"test-only-secret"};
function request(method="GET",source=origin,verifier="a".repeat(43)){
  return new Request(origin+"/api/mory-auth",{method,headers:{origin:source,"content-type":"application/json"},
    body:method==="GET"?undefined:JSON.stringify({code:"test-authorization",verifier})});
}
test("App discovery is optional and does not return the client secret",async()=>{
  assert.equal((await onRequest({request:request(),env:{}})).status,404);
  const res=await onRequest({request:request(),env});
  assert.deepEqual(await res.json(),{client_id:"example",slug:"demo"});
  assert.equal(res.headers.get("cache-control"),"no-store");
});
test("OAuth rejects cross-origin requests and malformed PKCE before exchanging the code",async()=>{
  assert.equal((await onRequest({request:request("POST","https://other.example"),env})).status,403);
  assert.equal((await onRequest({request:request("POST",origin,"bad"),env})).status,400);
});
test("OAuth exchanges a single-use code with a fixed redirect and omits refresh credentials",async t=>{
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,"https://github.com/login/oauth/access_token");
    const body=JSON.parse(init.body);
    assert.equal(body.redirect_uri,origin+"/");
    assert.equal(body.code_verifier,"a".repeat(43));
    return Response.json({access_token:"ghu_mock",refresh_token:"unused"});
  });
  const res=await onRequest({request:request("POST"),env});
  assert.deepEqual(await res.json(),{access_token:"ghu_mock"});
});
