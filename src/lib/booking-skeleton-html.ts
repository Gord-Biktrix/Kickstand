/**
 * The booking card's loading outline, as plain HTML + CSS so it can go anywhere: inside the website embed code
 * (shows before embed.js has even loaded), in embed.js, and as the booking page's own loading screen. It has the
 * same shape and height as the real card at each of its three layouts (booking-calendar-picker.tsx): stacked
 * below 520px, a strip over calendar | times from 520px, three columns from 896px. So when the calendar arrives
 * it lands in the same space and the page doesn't move. Heights were measured from the real page (test ride);
 * if the card's layout changes, re-measure and update them here. On a phone the real height also depends on how
 * many times the first open day has, so there it is a close guess (two rows of times).
 *
 * SKELETON_VERSION goes up whenever the markup or CSS changes: embed.js swaps an older copy pasted on a website
 * for the current one. The CSS must stay free of the character pairs Shopify rejects in a template (two curly
 * brackets together, or a curly bracket next to a percent sign); `safe` below keeps closing brackets apart and
 * tests/embed.test.ts checks the result.
 */
export const SKELETON_VERSION = "2";

const safe = (css: string) => css.replace(/\}(?=\})/g, "} ").replace(/\{(?=\{)/g, "{ ");

const CSS = safe(`.bkx-sk{container-type:inline-size;box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',sans-serif}
.bkx-sk.bkx-pad{padding:24px 0}
.bkx-sk *{box-sizing:border-box}
.bkx-b{background:linear-gradient(90deg,#eeece9 25%,#f7f6f4 50%,#eeece9 75%);background-size:200% 100%;animation:bkx-sh 1.4s linear infinite;border-radius:6px}
.bkx-t{background:linear-gradient(90deg,#fde7d8 25%,#fef3ec 50%,#fde7d8 75%);background-size:200% 100%;animation:bkx-sh 1.4s linear infinite}
@keyframes bkx-sh{to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.bkx-b,.bkx-t{animation:none}}
.bkx-link{margin-bottom:7px}
.bkx-card{border:1px solid #e7e5e4;border-radius:16px;background:#fff;display:grid;overflow:hidden;box-shadow:0 1px 2px rgba(0,0,0,.05)}
.bkx-info{height:231px;padding:16px;border-bottom:1px solid #e7e5e4;overflow:hidden}
.bkx-cal{height:552px;padding:16px;overflow:hidden}
.bkx-times{display:none;padding:20px;overflow:hidden}
@container (min-width:520px){.bkx-card{grid-template-columns:minmax(0,1fr) 200px}.bkx-info{grid-column:1/-1;height:163px;padding:20px 24px}.bkx-cal{height:402px;padding:20px}.bkx-times{display:block;height:402px;border-left:1px solid #e7e5e4}}
@container (min-width:896px){.bkx-card{grid-template-columns:minmax(240px,300px) minmax(0,1fr) 220px}.bkx-info{grid-column:auto;height:540px;padding:24px;border-bottom:0;border-right:1px solid #e7e5e4}.bkx-cal,.bkx-times{height:540px;padding:24px}}
.bkx-grid{display:grid;grid-template-columns:repeat(7,1fr);row-gap:6px;max-width:384px;margin:20px auto 0}
.bkx-dot{width:40px;height:40px;border-radius:50%;justify-self:center}
.bkx-slot{height:44px;border-radius:8px;margin-top:8px}
.bkx-msg{margin:16px 0 0;font-size:13px;color:#78716c}`);

const bar = (w: string, h: number, mt = 0, extra = "") => `<div class="bkx-b" style="width:${w};height:${h}px;margin-top:${mt}px${extra}"></div>`;

function body(link: boolean): string {
  let dots = "";
  for (let i = 0; i < 35; i++) dots += `<span class="bkx-dot ${i % 7 > 1 && i > 13 && i < 33 ? "bkx-t" : "bkx-b"}"></span>`;
  let slots = "";
  for (let i = 0; i < 6; i++) slots += `<div class="bkx-b bkx-slot"></div>`;
  return (
    (link ? `<div class="bkx-b bkx-link" style="width:150px;height:17px"></div>` : "") +
    `<div class="bkx-card">` +
    `<div class="bkx-info">${bar("110px", 12)}${bar("160px", 26, 10)}${bar("90px", 12, 14)}${bar("220px", 12, 10)}${bar("85%", 12, 18)}</div>` +
    `<div class="bkx-cal">${bar("170px", 18)}${bar("140px", 16, 22, ";margin-left:auto;margin-right:auto")}<div class="bkx-grid">${dots}</div><p class="bkx-msg">Loading available times…</p></div>` +
    `<div class="bkx-times">${bar("140px", 16, 4)}<div style="height:6px"></div>${slots}</div>` +
    `</div>`
  );
}

const open = (pad: boolean) => `<div class="bkx-sk${pad ? " bkx-pad" : ""}" data-v="${SKELETON_VERSION}" role="status" aria-label="Loading available times"><style>${CSS}</style>`;

/** For the website: with the page padding the booking frame has around the card (and no "all types" link, which an embed of one type hides). */
export const EMBED_SKELETON = `${open(true)}${body(false)}</div>`;

/** For the booking page's own loading screen (the page already has its padding). */
export const PAGE_SKELETON = `${open(false)}${body(true)}</div>`;
