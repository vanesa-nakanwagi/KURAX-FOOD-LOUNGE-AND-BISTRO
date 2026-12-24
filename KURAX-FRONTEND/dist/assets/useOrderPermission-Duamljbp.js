import{c as r}from"./createLucideIcon-B7ygvYHj.js";import{r as n,A as l}from"./index-C4jOCfdp.js";/**
 * @license lucide-react v0.562.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const d=[["rect",{width:"18",height:"11",x:"3",y:"11",rx:"2",ry:"2",key:"1w4ew1"}],["path",{d:"M7 11V7a5 5 0 0 1 10 0v4",key:"fwvmzm"}]],h=r("lock",d);/**
 * @license lucide-react v0.562.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const m=[["line",{x1:"10",x2:"14",y1:"2",y2:"2",key:"14vaq8"}],["line",{x1:"12",x2:"15",y1:"14",y2:"11",key:"17fdiu"}],["circle",{cx:"12",cy:"14",r:"8",key:"1e1u0o"}]],p=r("timer",m);function x(e){const[f,i]=n.useState(!1);return n.useEffect(()=>{let t=!0,a;const c=async()=>{try{if(!(e!=null&&e.id)||!(e!=null&&e.token)){t&&i(!1);return}const o=await fetch(`${l}/api/staff/permission/${e.id}`,{headers:{Authorization:`Bearer ${e.token}`}});if(!o.ok){t&&i(!1);return}const s=await o.json();t&&i(s.is_granted===!0)}catch(o){t&&(i(!1),console.error("Order permission check failed:",o))}finally{t&&(a=setTimeout(c,3e3))}};return i(!1),c(),()=>{t=!1,clearTimeout(a)}},[e==null?void 0:e.id,e==null?void 0:e.token]),f}export{h as L,p as T,x as u};
