/**
 * Sites that may receive the booker's email and phone with "biktrix-booking:booked" (the Hive links a visitor's
 * ad click to the person who books). Exact origins only: the message carries personal data, so it is never sent
 * with targetOrigin "*". Every other host still gets the bare { type } message, as before.
 */
export const CONTACT_ORIGINS = ["https://www.biktrix.ca", "https://biktrix.ca"] as const;

/** How long the booked message waits for the confirmation page to put the contact details in the DOM. */
export const CONTACT_WAIT_MS = 3000;

/**
 * Inside the website embed (an iframe from /embed.js): hide our header and tell the parent page how tall the
 * content is, so the frame grows and is shown (only once there is something in <main>, so the frame never appears
 * blank), and tell it when the customer moves to a new step (form, confirmation, error) so it can scroll the
 * frame back into view. When a booking is made (the confirmation page, ?ok=booked) it also sends
 * "biktrix-booking:booked", so the host page can fire its own ad conversion (e.g. Meta Schedule). On biktrix.ca
 * (CONTACT_ORIGINS) that message also carries the booker's `email` and `phone` (null when not given), read from the
 * confirmation page's hidden [data-booked-contact] element and posted to that exact origin only; anywhere else it
 * is the bare { type } to "*", as before. Plain inline script, not a React component, so it runs as the HTML
 * arrives instead of after the page's JavaScript has downloaded and started (saves a few hundred ms on a first
 * visit). Does nothing on the full page. Never logs the contact details.
 */
export const FRAME_SIZER = `(function(){if(window.parent===window)return;var d=document.documentElement;d.classList.add("in-embed");var seg=location.pathname.split("/");if(seg[1]==="book"&&seg[2]!=="m"&&seg[3])d.classList.add("embed-one-type");
function send(m){window.parent.postMessage(m,"*");}
var last=0;function post(){var m=document.querySelector("main");if(!m||!m.firstElementChild)return;var h=Math.ceil(document.body.getBoundingClientRect().height);if(h!==last){last=h;send({type:"biktrix-booking:height",height:h});}}
post();if(window.ResizeObserver)new ResizeObserver(post).observe(document.body);document.addEventListener("DOMContentLoaded",post);window.addEventListener("load",post);
var at=location.pathname+location.search;function step(u){var x=new URL(u,location.href),q=x.searchParams,was=new URL(at,location.href);if(x.pathname+x.search===at)return;at=x.pathname+x.search;
if(x.pathname!==was.pathname||q.get("confirm")||q.get("error")||q.get("ok"))send({type:"biktrix-booking:step"});booked(x);}
var OK=${JSON.stringify(CONTACT_ORIGINS)};
function host(){var a=location.ancestorOrigins;if(a&&a.length)return a[0];try{var r=document.referrer?new URL(document.referrer).origin:"";if(r&&r!==location.origin)return r;}catch(_){}return null;}
function report(el){var o=host(),i;if(!el||(o&&OK.indexOf(o)<0)){send({type:"biktrix-booking:booked"});return;}
var m={type:"biktrix-booking:booked",email:el.getAttribute("data-email")||null,phone:el.getAttribute("data-phone")||null};
if(o){window.parent.postMessage(m,o);return;}for(i=0;i<OK.length;i++)window.parent.postMessage(m,OK[i]);}
function booked(x){if(x.pathname.indexOf("/book/m/")!==0||new URLSearchParams(x.search).get("ok")!=="booked")return;var t0=Date.now();
(function look(){var el=document.querySelector("[data-booked-contact]");if(el||Date.now()-t0>=${CONTACT_WAIT_MS})report(el);else setTimeout(look,50);})();}
booked(location);
["pushState","replaceState"].forEach(function(k){var o=history[k];history[k]=function(s,t,u){var r=o.apply(this,arguments);if(u!=null)try{step(String(u));}catch(_){}return r;};});
window.addEventListener("popstate",function(){step(location.href);});})();`;
