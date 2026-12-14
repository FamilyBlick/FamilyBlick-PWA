'use strict';
// Only the public project key is distributed. Session tokens never enter Web Storage or the service worker cache.
class FBApi {
 constructor(config){if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(config.url)||!config.key.startsWith('sb_publishable_'))throw Error('Ungültige Serverkonfiguration');this.config=config;this.session=null;this.user=null;this.refreshing=null;this.generation=0;this.mfa=false;}
 async request(path,{method='GET',body,auth=true,allowMfa=false,headers={}}={}){
  if(!/^\/(auth|rest|functions)\/v1\//.test(path)||path.includes('://'))throw Error('Unzulässige Anfrage');
  const gen=this.generation;
  if(auth){if(!this.session)throw Error('Bitte anmelden.');if(this.mfa&&!allowMfa)throw Error('Zweiten Faktor bestätigen.');if(!allowMfa)await this.fresh();}
  if(gen!==this.generation)throw Error('Sitzung beendet.');
  const h={apikey:this.config.key,Accept:'application/json','Content-Type':'application/json',...headers};if(auth)h.Authorization='Bearer '+this.session.access_token;
  let response;try{response=await fetch(this.config.url+path,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)});}catch{throw Error('Server nicht erreichbar. Bitte Verbindung prüfen.');}
  if(gen!==this.generation)throw Error('Sitzung beendet.');
  if(!response.ok){const e=Error(response.status===401?'Sitzung ungültig oder Anmeldung fehlgeschlagen.':response.status===403?'Keine Berechtigung.':`Serveranfrage fehlgeschlagen (${response.status}).`);e.status=response.status;throw e;}
  const raw=await response.text();return raw?JSON.parse(raw):null;
 }
 accept(data){if(!data?.access_token||!data?.refresh_token)throw Error('Keine aktive Sitzung erhalten.');this.session={access_token:data.access_token,refresh_token:data.refresh_token,expires:Date.now()+1000*(Number(data.expires_in)||3600)};if(data.user)this.user=data.user;}
 assurance(){try{return JSON.parse(atob(this.session.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).aal;}catch{return '';}}
 async identity(){this.user=await this.request('/auth/v1/user',{allowMfa:true});this.mfa=(this.user.factors||[]).some(f=>f.status==='verified')&&this.assurance()!=='aal2';return this.user;}
 async login(email,password){this.clear();const result=await this.request('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password},auth:false});this.accept(result);await this.identity();return {user:this.user,mfa:this.mfa};}
 async verify(factor,code){if(!/^[0-9]{6}$/.test(code)||!this.user.factors.some(f=>f.id===factor&&f.status==='verified'))throw Error('Ungültiger Bestätigungscode.');const base='/auth/v1/factors/'+encodeURIComponent(factor);const c=await this.request(base+'/challenge',{method:'POST',body:{},allowMfa:true});const result=await this.request(base+'/verify',{method:'POST',body:{challenge_id:c.id,code},allowMfa:true});this.accept(result);await this.identity();if(this.mfa)throw Error('Zweiter Faktor nicht bestätigt.');}
 async fresh(){if(!this.session)throw Error('Sitzung beendet.');if(this.session.expires>Date.now()+60000)return;if(!this.refreshing){const gen=this.generation;this.refreshing=(async()=>{try{const result=await this.request('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:this.session.refresh_token},auth:false});if(gen!==this.generation)throw Error('Sitzung beendet.');this.accept(result);await this.identity();if(this.mfa)throw Error('Zweiten Faktor erneut bestätigen.');}catch(e){if(gen===this.generation)this.clear();throw e;}finally{if(gen===this.generation)this.refreshing=null;}})();}await this.refreshing;}
 clear(){this.generation++;this.session=null;this.user=null;this.refreshing=null;this.mfa=false;}
 async logout(){try{if(this.session)await this.request('/auth/v1/logout?scope=local',{method:'POST',allowMfa:true});}finally{this.clear();}}
 rpc(name,body={}){if(!/^[a-z0-9_]+$/.test(name))throw Error('Ungültige Funktion');return this.request('/rest/v1/rpc/'+name,{method:'POST',body});}
 async context(){const [rights,rooms,profiles]=await Promise.all([this.rpc('fb_profile_access'),this.request('/rest/v1/families?select=id,name&order=created_at.desc'),this.request('/rest/v1/profiles?select=id,display_name&id=eq.'+encodeURIComponent(this.user.id))]);if(typeof rights?.child!=='boolean'||!Array.isArray(rooms))throw Error('Profilrechte konnten nicht geprüft werden.');return {child:rights.child,rooms,name:profiles?.[0]?.display_name||'Familienmitglied'};}
 async pages(table,filters,select){let cursor='',rows=[];for(let i=0;i<200;i++){const path='/rest/v1/'+table+'?select='+select+'&'+filters+'&order=id.asc&limit=100'+(cursor?'&id=gt.'+encodeURIComponent(cursor):'');const page=await this.request(path);if(!Array.isArray(page))throw Error('Unerwartete Datenantwort.');rows.push(...page);if(page.length<100)return rows;if(!page.at(-1)?.id||page.at(-1).id===cursor)throw Error('Seitenwechsel fehlgeschlagen.');cursor=page.at(-1).id;}throw Error('Zu viele Einträge für diese Ansicht.');}
 shared(room,kind){return this.pages('fb_shared_items','family_id=eq.'+encodeURIComponent(room)+'&kind=eq.'+encodeURIComponent(kind)+'&deleted=eq.false','id,payload,updated_at,deleted');}
 private(kind){return this.pages('fb_private_items','kind=eq.'+encodeURIComponent(kind)+'&deleted=eq.false','id,owner_id,kind,payload,created_at,deleted');}
 async saveShared(room,kind,row,original){if(original){const latest=await this.request('/rest/v1/fb_shared_items?select=id,payload,updated_at,deleted&family_id=eq.'+encodeURIComponent(room)+'&kind=eq.'+encodeURIComponent(kind)+'&id=eq.'+encodeURIComponent(row.id));if(latest?.length!==1||latest[0].deleted||latest[0].updated_at!==original.updated_at)throw Error('Dieser Eintrag wurde inzwischen geändert. Bitte aktualisieren.');}return this.rpc('fb_save_shared_item',{p_family_id:room,p_kind:kind,p_id:row.id,p_payload:{...row.payload,id:row.id},p_deleted:false});}
 favorites(room,changes={}){return this.rpc('fb152_recipe_favorites',{p_family_id:room,p_actor:this.user.id,p_changes:changes});}
 notify(room,kind,id,event){return this.request('/functions/v1/familyblick-list-push',{method:'POST',body:{family_id:room,kind,item_id:id,event,deferred152:true}});}
}
window.FBApi=FBApi;
