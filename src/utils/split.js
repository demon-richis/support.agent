module.exports=function split(text,limit=1900){const s=String(text||'');const out=[];for(let i=0;i<s.length;i+=limit)out.push(s.slice(i,i+limit));return out.length?out:['(No response.)'];};
