import{c as m}from"./createLucideIcon-BdmTA9uV.js";/**
 * @license lucide-react v0.562.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const _=[["path",{d:"M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5",key:"mvr1a0"}]],u=m("heart",_);/**
 * @license lucide-react v0.562.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const a=[["path",{d:"m16 2-2.3 2.3a3 3 0 0 0 0 4.2l1.8 1.8a3 3 0 0 0 4.2 0L22 8",key:"n7qcjb"}],["path",{d:"M15 15 3.3 3.3a4.2 4.2 0 0 0 0 6l7.3 7.3c.7.7 2 .7 2.8 0L15 15Zm0 0 7 7",key:"d0u48b"}],["path",{d:"m2.1 21.8 6.4-6.3",key:"yn04lh"}],["path",{d:"m19 5-7 7",key:"194lzd"}]],p=m("utensils-crossed",a),d=[{type:"shot",suffix:"Shot",inventoryField:"shot_inventory_item_id",volumeField:"shot_volume_ml",priceField:"shot_price"},{type:"wine_glass",suffix:"Wine Glass",inventoryField:"wine_inventory_item_id",volumeField:"wine_glass_volume_ml",priceField:"wine_glass_price"}];function v(n={}){const e=Number(n.bottle_volume_ml);if(Number.isFinite(e)&&e>0)return e;const i=String(n.item_name||n.name||"").match(/(\d+(?:[.,]\d+)?)\s*(millilit(?:er|re)s?|ml|lit(?:er|re)s?|l)\b/i);if(!i)return 0;const t=Number(i[1].replace(",","."));return!Number.isFinite(t)||t<=0?0:Math.round(t*(/^(?:ml|millilit)/i.test(i[2])?1:1e3))}function y(n=[]){return n.flatMap(e=>{if(!e||typeof e!="object")return[];const o=e.inventory_item_id??e.shot_inventory_item_id??e.wine_inventory_item_id??null,i=[{...e,inventory_item_id:o}];return d.forEach(t=>{const s=Number(o??e[t.inventoryField]),l=Number(e[t.volumeField]),r=Number(e[t.priceField]);!Number.isInteger(s)||s<=0||!Number.isFinite(l)||l<=0||!Number.isFinite(r)||r<=0||i.push({...e,id:`${e.id}:${t.type}`,menu_item_id:Number(e.id),menu_name:e.name,name:`${e.name} (${t.suffix})`,list_price:r,price:r,promotion_active:!1,serving_type:t.type,serving_volume_ml:l,inventory_item_id:s})}),i})}export{u as H,p as U,y as e,v as p};
