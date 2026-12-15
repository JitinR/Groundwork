import { drawingKey } from "./localDrawing";

// One session in memory, including manual versions. No reads of the existing guest library.
export function temporaryStore():Storage {
  const map = new Map<string,string>();
  return {
    get length(){return map.size;},
    key:index=>[...map.keys()][index]??null,
    getItem:key=>map.get(key)??null,
    setItem:(key,value)=>{map.set(key,value);},
    removeItem:key=>{map.delete(key);},clear:()=>map.clear()
  };
}

export async function clearGuestDrawing(store:Storage,expected:string|null,dirty:boolean,locks?:Pick<LockManager,"request">) {
  const clear=()=>{
    if(dirty || !expected || store.getItem(drawingKey)!==expected)
      throw Error("Drawing has unsaved changes or changed in another tab. Keep a copy and reload first.");
    store.removeItem(drawingKey);
    if (store.getItem(drawingKey)!==null) throw Error("The browser drawing could not be removed.");
  };
  if(locks) await locks.request(drawingKey,clear);
  else clear();
}

export function privacyRequest(){
  return {reference:crypto.randomUUID(),preparedAt:new Date().toISOString(),status:"Draft, not submitted",
    request:"Please review and confirm erasure of my account data. Record any required retention and its expiry.",
    reconciliation:["Server records","Shares and issued copies","Offline queue and drafts","Guest versions","Downloads","Backups"].map(scope=>({scope,state:"Pending verification"}))};
}
