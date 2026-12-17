import { isNotificationKey } from "./notifications.mjs";
/* D1 delivery markers. Retries after a failed marker write can repeat delivery. */
export function makeWorkerNotifyState(store) {
  const marker = (id,code) => "notify:sent:"+id+":"+code;
  return {
    pageSize: 3,
    // Freeze the compact catalog across pages. Only the signed first page
    // reads Pages. Never finish a partial scan against a different catalog.
    async saveSnapshot(sha,keys) {
      await store.put("notify:snapshot:"+sha,JSON.stringify(keys),{expirationTtl:3600});
    },
    async loadSnapshot(sha) {
      const value=await store.get("notify:snapshot:"+sha);
      if(!value)throw Error("Notification snapshot expired");
      return JSON.parse(value);
    },
    async pendingCodes(id,codes) {
      const seen = await store.existingKeys(codes.map(code=>marker(id,code)));
      return codes.filter(code=>!seen.has(marker(id,code)));
    },
    async markDelivered(id,codes) {
      if (!codes.every(isNotificationKey)) throw Error("Invalid delivery marker");
      await store.markDelivered(codes.map(code=>marker(id,code)));
    },
    async getBaseline(){
      const value=await store.get("notify:baseline");
      return value===null?null:JSON.parse(value);
    },
    async setBaseline(codes){await store.put("notify:baseline",JSON.stringify(codes));},
    async listProfiles(cursor,limit){
      const page=await store.list({prefix:"profile:",limit,cursor});
      const profiles=[];
      for(const item of page.keys) {
        const id=item.name.slice("profile:".length);
        if(!/^\d{1,18}$/.test(id)||!Number.isSafeInteger(Number(id)))continue;
        const raw=await store.get(item.name);
        if(!raw)continue;
        profiles.push({chatId:Number(id),profile:JSON.parse(raw)});
      }
      return {profiles,cursor:page.list_complete?null:page.cursor};
    },
    async getDigest(id){
      const raw=await store.get("notify:digest:"+id);
      if(!raw)return null;
      try {
        const value=JSON.parse(raw);
        return Number.isSafeInteger(value.messageId)&&value.messageId>0&&
          Number.isSafeInteger(value.at)&&value.at>0&&
          Array.isArray(value.codes)&&value.codes.length<=25&&
          value.codes.every(isNotificationKey)
          ? value:null;
      } catch {return null;}
    },
    async setDigest(id,digest){
      await store.put("notify:digest:"+id,JSON.stringify(digest),{
        expirationTtl:3600
      });
    },
    async wasSent(id,code){return await store.get("notify:sent:"+id+":"+code)!==null;},
    async markSent(id,code){await store.put("notify:sent:"+id+":"+code,"1");}
  };
}
