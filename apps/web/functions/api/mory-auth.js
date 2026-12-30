// Optional Cloudflare Pages Function. No secrets in the static site.
export async function onRequest({request,env}) {
  const {MORY_CLIENT_ID:client_id,MORY_CLIENT_SECRET:client_secret,MORY_APP_SLUG:slug,MORY_ORIGIN:origin}=env;
  const reply=(body,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
  if(!client_id || !client_secret || !slug || new URL(request.url).origin!==origin || !origin.startsWith("https://"))
    return reply({},404);
  if(request.method==="GET")return reply({client_id,slug});
  if(request.method!=="POST" || request.headers.get("origin")!==origin ||
    request.headers.get("content-type")!=="application/json")return reply({},403);
  try{
    const {code,verifier}=await request.json();
    if(!/^[a-zA-Z0-9_-]{8,200}$/.test(code||"") || !/^[a-zA-Z0-9_-]{43}$/.test(verifier||""))return reply({},400);
    const result=await fetch("https://github.com/login/oauth/access_token",{
      method:"POST",redirect:"error",headers:{Accept:"application/json","Content-Type":"application/json"},
      body:JSON.stringify({client_id,client_secret,code,code_verifier:verifier,redirect_uri:origin+"/"})
    });
    const {access_token}=await result.json();
    if(!result.ok || !access_token?.startsWith("ghu_"))return reply({},401);
    return reply({access_token});
  }catch{return reply({},502);}
}
