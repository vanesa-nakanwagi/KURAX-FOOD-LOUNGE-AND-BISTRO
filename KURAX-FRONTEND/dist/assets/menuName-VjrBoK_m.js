function a(e){return typeof e!="string"?"":e.toLocaleLowerCase().replace(new RegExp("(^|[\\s'-])(\\p{L})","gu"),(o,r,t)=>`${r}${t.toLocaleUpperCase()}`)}export{a as f};
