const buckets=new Map();
module.exports=function allowed(id){const now=Date.now(), limit=Math.max(1,Number(process.env.REQUESTS_PER_MINUTE)||5), old=(buckets.get(id)||[]).filter(t=>now-t<60000); if(old.length>=limit){buckets.set(id,old);return false;} old.push(now);buckets.set(id,old);return true;};
