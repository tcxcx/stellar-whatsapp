import type { MerchantChargeRecord, MerchantChargeStatus } from '@stellar-whatsapp/db';
import type { SupportedLanguageCode } from '@stellar-whatsapp/i18n';
import { MAX_QR_UTF8_BYTES, renderQrSvg } from '@stellar-whatsapp/harness';
import { checkoutCopy } from './copy';

const css = `
@font-face{font-family:Manrope;src:url(/wallet/fonts/manrope.woff2) format("woff2");font-display:swap;font-weight:400 800}
@font-face{font-family:Bitcount;src:url(/wallet/fonts/bitcountsingle.woff2) format("woff2");font-display:swap;font-weight:200 600}
*{box-sizing:border-box}
[hidden]{display:none!important}
html{color-scheme:dark;background:#070510}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:clamp(12px,3vw,36px);
  font:500 15px/1.5 Manrope,system-ui,sans-serif;color:#fbf9ff;
  background:radial-gradient(ellipse 88% 120% at -10% -4%,#c5a5ff 0%,#7332f4 32%,#380984 53%,transparent 86%),radial-gradient(ellipse at 90% 105%,#30145c,transparent 47%),#060311}
main{position:relative;isolation:isolate;width:min(100%,420px);min-width:0;
  padding:clamp(18px,5vw,32px);text-align:center;border-radius:38px;overflow:hidden;
  background:linear-gradient(165deg,#492890ac,#110a22ed 44%,#1b1039e6 84%,#6022df73);
  box-shadow:0 34px 80px #06021065,inset 0 0 42px #875ce938,inset 0 0 0 1px #e2d5ff47}
main:before{position:absolute;content:'';inset:0;z-index:-1;
  background:radial-gradient(ellipse 60% 24% at 50% 0%,#ac84ff43,transparent),radial-gradient(ellipse 86% 18% at 50% 110%,#a577ff92,transparent)}
header{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-bottom:18px}
header img{width:114px;max-width:44%;height:43px;object-fit:contain}
header span{color:#dfd1fd;font-size:12px}
h1{font-size:clamp(19px,5vw,23px);letter-spacing:-.04em;line-height:1.32;margin:0 0 5px}
p,dl{margin:0}
h1,p,dd,.merchant{overflow-wrap:anywhere}
.detail,.merchant,dt,small{font-size:13px;color:#cec4e1}
.merchant{display:block;margin:0 0 4px}
.amount{font:425 clamp(36px,9vw,50px)/1.02 Bitcount,monospace;overflow-wrap:anywhere;color:white;letter-spacing:-.045em;margin:14px 0 18px;font-variant-numeric:tabular-nums}
.amount.long{font-size:clamp(24px,6vw,34px)}
.qr{width:clamp(162px,24svh,224px);max-width:100%;padding:9px;margin:10px auto 8px;background:white;border-radius:24px;box-shadow:0 4px 28px #9e77ff3d}
.qr svg{display:block;width:100%;height:auto}
.code{font:450 36px/1.18 Bitcount,monospace;letter-spacing:.035em}
dl{padding:13px 0;border-block:1px solid #ece3ff20;margin:18px 0;font-size:13px}
dl div{display:flex;justify-content:space-between;align-items:baseline;gap:16px}
dl div+div{margin-top:6px}
dd{margin:0;text-align:end;color:#eee9fc}
label{display:block;color:#e6dcff;font-size:13px;margin:16px 0}
input,button,a{font:inherit;color:inherit;border:0}
input{display:block;margin-top:6px;width:100%;text-align:center;padding:10px 15px;background:#0b071777;border-radius:17px;box-shadow:inset 0 0 0 1px #b5a5fa45;font-size:24px}
button,a{cursor:pointer;text-decoration:none;touch-action:manipulation;min-height:44px;border-radius:30px;background:none;display:inline-flex;align-items:center;justify-content:center;gap:12px;padding-inline:10px;transition:transform .16s ease-out,background-color .16s ease-out}
a:active,button:active{transform:scale(.975)}
a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #cbb6ff;outline-offset:4px}
.cta{width:100%;min-height:55px;font-size:16px;font-weight:750;color:#190842;background:#ece5ff;box-shadow:inset 0 1px 1px #fff,0 0 26px #9963f646}
.cta:after{content:'→';font:23px/1 system-ui}
[dir=rtl] .cta:after{transform:scaleX(-1)}
.actions{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;margin-top:6px;font-size:13px;gap:2px}
.actions a,.actions button{color:#d9c9ff}
#status,#error{margin-block:10px;font-size:14px}
#error{color:#ffcdcc}
#status[data-state=paid]{color:#cbf8df;font-weight:700}
#check{background:#fff1;font-size:14px;padding-inline:20px}
@media(hover:hover){.cta:hover{background:white}.actions :is(a,button):hover,#check:hover{background:#fff1}}
@media(prefers-reduced-motion:reduce){button,a{transition:none}button:active,a:active{transform:none}}
`;

function shell(lang: SupportedLanguageCode, title: string, body: string) {
  return `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#120827"><meta name="robots" content="noindex,nofollow">
  <link rel="icon" href="/favicon.ico" sizes="any">
  <title>${escapeMerchantHtml(title)} · Pasillo</title><style>${css}</style></head><body>${body}</body></html>`;
}

function merchantHeader(mode: string) {
  return `<header><img src="/wallet/media/brand.svg" alt="Pasillo" width="114" height="43"><span>${mode}</span></header>`;
}

export function merchantQrPayload(charge: MerchantChargeRecord) {
  return charge.metadata['destination']?.toString().startsWith('C') ||
    new TextEncoder().encode(charge.stellarUri).length > MAX_QR_UTF8_BYTES
    ? charge.payUrl
    : charge.stellarUri;
}

export function renderMerchantNotFoundPageHtml(
  _chargeId: string,
  lang: SupportedLanguageCode = 'es'
) {
  const words = checkoutCopy(lang);
  return shell(
    lang,
    words.missing,
    `<main>${merchantHeader('POS')}<h1>${words.missing}</h1><p>${words.verify}</p></main>`
  );
}

export function renderMerchantCheckoutPageHtml(input: RenderMerchantCheckoutPageInput) {
  const { charge, effectiveStatus, remainingSeconds, lang = 'es' } = input;
  const words = checkoutCopy(lang);
  const esc = escapeMerchantHtml;
  const qr = renderQrSvg(merchantQrPayload(charge), { sizePx: 224, label: words.scan });
  const canPay = effectiveStatus === 'open';
  const hidden = canPay ? '' : 'hidden';
  const external = charge.metadata['destination']?.toString().startsWith('G')
    ? charge.stellarUri
    : null;
  const path = input.pasillo ? '/wallet/#charge?id=' + encodeURIComponent(charge.id) : null;
  const validCharge = charge.fixedAmount
    ? charge.amountCents !== null && charge.amountCents > 0
    : true;
  if (!validCharge || (!path && !external)) return renderMerchantNotFoundPageHtml(charge.id, lang);
  const row = (label: string, value?: string | null) =>
    value ? `<div><dt>${label}</dt><dd dir="auto">${esc(value)}</dd></div>` : '';
  const amount =
    charge.fixedAmount && charge.amountCents
      ? formatMerchantMoney(charge.amountCents, charge.currency)
      : null;
  const cfg = safeJsonForInlineScript({
    path,
    external,
    payUrl: charge.payUrl,
    words,
    remainingSeconds,
    status: effectiveStatus,
    statusEndpoint: '/v1/merchant/charges/' + encodeURIComponent(charge.id),
  });
  return shell(
    lang,
    charge.concept,
    `<main>
   ${merchantHeader(words[charge.mode])}
   ${input.merchantName ? `<bdi class="merchant">${esc(input.merchantName)}</bdi>` : ''}
   <h1 dir="auto">${esc(charge.concept)}</h1>
   ${charge.detail ? `<p dir="auto" class="detail">${esc(charge.detail)}</p>` : ''}
   ${amount ? `<p class="amount${amount.length > 13 ? ' long' : ''}" dir="ltr">${esc(amount)}</p>` : ''}
   <section id="pay" ${hidden}>
     <div class="qr">${qr}</div><small>${words.scan}</small>
     ${charge.mode === 'payment_code' && charge.paymentCode ? `<div dir="ltr" class="code">${esc(charge.paymentCode)}</div><small id="expiry">${formatCountdown(remainingSeconds ?? 0)}</small>` : ''}
     ${!amount ? `<label for="amount-input">${words.amount} · ${esc(charge.currency)}<input dir="ltr" type="text" inputmode="decimal" autocomplete="off" maxlength="16" id="amount-input" placeholder="0.00"></label>` : ''}
   </section>
   <dl>${row(words.branch, charge.branchId)}${row(words.register, charge.registerId)}${row(words.reference, charge.id)}</dl>
   <p role="status" id="status" data-state="${effectiveStatus}" ${canPay ? 'hidden' : ''}>${canPay ? '' : words[effectiveStatus]}</p>
   <p id="error" role="alert" hidden></p>
   <section id="controls" ${hidden}>
     ${path ? `<a id="pasillo" class="cta" ${canPay ? 'href="' + esc(path) + '"' : ''}>${words.pay}</a>` : ''}
     <div class="actions">
       ${external ? `<a id="wallet-link" ${canPay ? 'href="' + esc(external) + '"' : ''}>${words.external}</a>` : ''}
       <button id="copy" type="button">${words.copy}</button>
     </div>
   </section>
   <button type="button" id="check" hidden>${words.check}</button>
 </main>
 <script>
 (function(){
   const cfg=${cfg};
   const words=cfg.words;
   const byId=id=>document.getElementById(id);
   const status=byId('status'),error=byId('error'),check=byId('check'),input=byId('amount-input');
   const pasillo=byId('pasillo'),external=byId('wallet-link');
   let rev=0,socket,expiry;
   function tell(text){error.hidden=!text;error.textContent=text||'';}
   function note(text){status.hidden=!text;status.textContent=text||'';}
   function amount(){
     const raw=input?.value.trim()||'';
     if(!raw)return null;
     const normalized=raw.replace(/[٠-٩]/g,d=>String(d.charCodeAt(0)-1632)).replace(/[۰-۹]/g,d=>String(d.charCodeAt(0)-1776)).replace(/[٫,]/,'.');
     if(!/^\\d{1,10}(?:\\.\\d{1,2})?$/.test(normalized))return false;
     const parts=normalized.split('.');
     const cents=Number(parts[0])*100+Number((parts[1]||'').padEnd(2,'0'));
     return cents>0?cents:false;
   }
   function update(){
     const cents=amount();
     const valid=cfg.status==='open'&&cents!==false;
     if(pasillo)pasillo.href=cfg.path+(cents?'&amountCents='+cents:'');
     if(external)external.href=cfg.external+(cents?'&amount='+(cents/100).toFixed(2):'');
     if(!valid)for(const link of [pasillo,external])link?.removeAttribute('href');
     if(input)input.setAttribute('aria-invalid',String(cents===false));
     tell(cents===false?words.enter:null);
   }
   function render(value,remaining){
     if(!Object.prototype.hasOwnProperty.call(words,value))throw Error();
     cfg.status=value;
     const open=value==='open';
     byId('controls').hidden=byId('pay').hidden=!open;
     status.dataset.state=value;
     update();
     note(!open||!check.hidden?words[value]:null);
     clearTimeout(expiry);
     if(open&&typeof remaining==='number'){
       const until=new Date(Date.now()+remaining*1000);
       if(byId('expiry'))byId('expiry').textContent=words.until+' '+until.toLocaleTimeString(document.documentElement.lang);
       expiry=setTimeout(function(){rev++;render('expired');},Math.max(0,remaining*1000));
     }
   }
   function offline(){check.hidden=false;tell(words.offline);}
   async function refresh(){
     const ticket=++rev;
     try{
       const res=await fetch(cfg.statusEndpoint,{cache:'no-store',redirect:'error'});
       const data=res.ok&&await res.json();
       if(ticket!==rev)return;
       if(!data?.ok)throw Error();
       render(data.status,data.remainingSeconds);
     }catch{if(ticket===rev)offline();}
   }
   function listen(){
     if(socket&&socket.readyState<2)return;
     try{
       const url=new URL(cfg.statusEndpoint+'/events',location.origin);
       url.protocol=url.protocol==='https:'?'wss:':'ws:';
       const ws=socket=new WebSocket(url);
       ws.onmessage=function(e){
         if(ws!==socket)return;
         if(e.data==='ready'||e.data==='changed'){check.hidden=true;refresh();}
       };
       ws.onclose=()=>{if(ws===socket)offline()};
     }catch{offline();}
   }
   byId('copy').onclick=async function(){
     if(cfg.status!=='open')return;
     try{
       await navigator.clipboard.writeText(cfg.payUrl);
       if(cfg.status==='open')note(words.copied);
     }catch{tell(words.copyFailure);}
   };
   input?.addEventListener('input',update);
   check.onclick=()=>{refresh();listen();};
   window.addEventListener('pagehide',()=>{const old=socket;socket=null;old?.close();});
   window.addEventListener('pageshow',e=>{if(e.persisted)listen();});
   window.addEventListener('online',listen);
   render(cfg.status,cfg.remainingSeconds);
   listen();
 })();
 </script>`
  );
}

export function escapeMerchantHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function formatMerchantMoney(amountCents: number, currency: string): string {
  const code = currency.trim().toUpperCase() || 'USD';
  const symbol = code === 'EUR' ? '€' : '$';
  const safeCents = Math.max(0, Math.round(amountCents));
  return `${symbol}${(safeCents / 100).toFixed(2)} ${code}`;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface RenderMerchantCheckoutPageInput {
  readonly charge: MerchantChargeRecord;
  readonly pasillo?: boolean;
  readonly merchantName?: string | null;
  readonly lang?: SupportedLanguageCode;
  readonly effectiveStatus: MerchantChargeStatus;
  readonly remainingSeconds: number | null;
}
