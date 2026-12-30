import {repository} from "./space";

const endpoint="/api/mory-auth";
const flowKey="mory.oauth.pending";
export type AppConfig={client_id:string;slug:string};
const encode=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
export async function getAppConfig():Promise<AppConfig|null>{
  try{
    const response=await fetch(endpoint,{cache:"no-store",redirect:"error"});
    if(!response.ok||!response.headers.get("content-type")?.includes("application/json"))return null;
    const config=await response.json();
    return config?.client_id && /^[a-z0-9-]+$/i.test(config.slug)?config:null;
  }catch{return null;}
}
export async function authorize(repo:string,config:AppConfig){
  const verifier=encode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge=encode(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier))));
  const state=encode(crypto.getRandomValues(new Uint8Array(32)));
  sessionStorage.setItem(flowKey,JSON.stringify({state,verifier,repo,created:Date.now()}));
  const params=new URLSearchParams({state,code_challenge:challenge,code_challenge_method:"S256",
    client_id:config.client_id,redirect_uri:location.origin+"/"});
  location.assign("https://github.com/login/oauth/authorize?"+params);
}
export async function completeAuthorization(params:URLSearchParams){
  const saved=JSON.parse(sessionStorage.getItem(flowKey)||"null");
  sessionStorage.removeItem(flowKey);
  if(!saved?.state||params.get("state")!==saved.state||!params.get("code")||
    Date.now()-saved.created>600000||!saved.repo||saved.repo!==repository(saved.repo))throw Error("auth");
  const res=await fetch(endpoint,{method:"POST",redirect:"error",cache:"no-store",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({code:params.get("code"),verifier:saved.verifier})});
  if(!res.ok)throw Error("auth");
  const {access_token}=await res.json();
  if(!/^ghu_[a-zA-Z0-9_]+$/.test(access_token))throw Error("auth");
  return {repo:saved.repo as string,access_token:access_token as string};
}
