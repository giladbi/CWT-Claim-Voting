// CrowdWisdom.tech look (2026-12-15): same tokens as the crowdwisdom.tech website (app/globals.css):
// white page, #111 ink, pastel fills behind black text, 14px card radius, Poppins body, Space Mono headlines.
// Pastels are only backgrounds; every status also has a word, never colour alone.
export const FONTS_HREF =
  "https://fonts.googleapis.com/css2?family=Poppins:wght@400;600&family=Space+Mono:wght@400;700&display=swap";

export const STYLE = `
:root{color-scheme:light;--bg:#ffffff;--surface:#f6f6f4;--line:#e3e3e0;--ink:#111111;--muted:#5f5f5f;--link:#4f35c9;
--ok:#1d7a52;--mixed:#8f5f05;--bad:#b8392f;--lav:#cbbcff;--sun:#f7d774;--pink:#f6b8e2;--sky:#b4dcf6;--mint:#a9e5c3;--peach:#ffc9a8;--card:#f6f6f4}
*{box-sizing:border-box}
html{background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 Poppins,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;-webkit-font-smoothing:antialiased;overflow-x:hidden}
a{color:inherit}
main a:not(.btn):not(.chip){color:var(--link);text-underline-offset:4px;text-decoration:none}
main a:not(.btn):not(.chip):hover{text-decoration:underline}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px;border-radius:4px}
.in{max-width:1200px;margin:0 auto;padding:0 16px}
@media(min-width:768px){.in{padding:0 24px}}
h1,h2,.big,.display{font-family:"Space Mono",ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:400;letter-spacing:-.02em}
h1{font-size:34px;line-height:1.15;margin:0 0 10px}
h2{font-size:24px;line-height:1.2;margin:40px 0 14px}
h3{font-size:17px;font-weight:600;margin:16px 0 8px}
p{margin:0 0 12px}
.lead{font-size:18px;color:var(--muted);max-width:760px}
.small{font-size:13px;color:var(--muted)}
.eyebrow{font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.12em;color:var(--muted);margin:0 0 8px}
.num,table td,table th,.big{font-variant-numeric:tabular-nums}

/* header: same shape as crowdwisdom.tech */
header{border-bottom:1px solid var(--line);background:var(--bg)}
header .in{display:flex;align-items:center;justify-content:space-between;gap:12px;height:64px}
.logo{display:flex;align-items:center;gap:8px;text-decoration:none;white-space:nowrap;min-width:0}
.logo .word{font-weight:600;font-size:18px;letter-spacing:-.01em}
.logo .tech{margin-left:2px;border-radius:6px;background:var(--lav);padding:0 6px}
.logo .sub{font-size:12px;font-weight:600;border:1px solid var(--line);border-radius:999px;padding:2px 10px;color:var(--muted)}
header nav{display:flex;align-items:center;gap:2px;font-size:14px;white-space:nowrap}
header nav a{text-decoration:none;color:var(--muted);padding:8px 10px;border-radius:14px}
header nav a:hover{color:var(--ink)}
header nav a.me{display:inline-flex;align-items:center;gap:6px;color:var(--ink);border:1px solid var(--line);border-radius:999px;padding:4px 12px 4px 4px;margin-left:6px}
header nav a.me .av{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:999px;background:var(--peach);font-size:12px;font-weight:600}
header nav a.join{color:var(--ink);border:1px solid var(--line);border-radius:999px;padding:6px 14px;margin-left:6px;font-weight:600}
.logo{flex-shrink:0}
@media(max-width:640px){.logo .word{font-size:14px}.logo .sub,header nav .wide{display:none}header nav a{padding:8px 6px;font-size:13px}header nav a.me{padding:3px;margin-left:4px}header nav a.me .h{display:none}header nav a.join{padding:5px 10px;margin-left:4px}header nav a:not(.me):not(.join){padding:8px 4px}header nav .signout{padding:0 0 0 6px!important;font-size:12px!important}header .in{gap:6px}}

main{max-width:1200px;margin:0 auto;padding:40px 16px 64px}
@media(min-width:768px){main{padding:48px 24px 80px}}

/* footer: same 3 columns as crowdwisdom.tech */
footer{margin-top:48px;border-top:1px solid var(--line);color:var(--muted);font-size:14px}
footer .cols{display:grid;gap:28px;padding-top:44px;padding-bottom:44px}
@media(min-width:768px){footer .cols{grid-template-columns:6fr 3fr 3fr;padding-top:48px;padding-bottom:48px}}
footer .cols a{display:block;color:var(--muted);text-decoration:none;margin:0 0 8px}
footer .cols a:hover{color:var(--ink)}
footer .brandline{font-weight:600;color:var(--ink);margin:0 0 8px}
footer .cols p a{display:inline;text-decoration:underline;margin:0}

/* cards and stat tiles */
.card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:20px;margin:0 0 16px;min-width:0;overflow-wrap:anywhere}
.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px;margin:24px 0}
.row>.card{margin:0}
.row>.card .big{font-size:44px;line-height:1;margin-bottom:10px}
.row>.card:nth-child(5n+1){background:var(--lav);border-color:transparent}
.row>.card:nth-child(5n+2){background:var(--sun);border-color:transparent}
.row>.card:nth-child(5n+3){background:var(--mint);border-color:transparent}
.row>.card:nth-child(5n+4){background:var(--sky);border-color:transparent}
.row>.card:nth-child(5n+5){background:var(--pink);border-color:transparent}
.row>.card .small{color:var(--ink);font-size:14px}
.big{font-size:40px;font-weight:700;line-height:1}

/* pills */
.label,.chip{display:inline-flex;align-items:center;border-radius:999px;padding:2px 12px;font-size:13px;font-weight:600;background:var(--surface);color:var(--ink);border:1px solid var(--line)}
.label.open{background:var(--sun);border-color:transparent}
.label.settled{background:var(--mint);border-color:transparent}
.label.void{background:var(--surface)}
.label.agent{background:var(--lav);border-color:transparent}
.label.source{background:var(--sky);border-color:transparent}

/* buttons: black like crowdwisdom.tech; Right / Wrong carry the word and a pastel fill */
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border-radius:14px;border:1px solid var(--line);background:var(--bg);color:var(--ink);font:600 14px/1 Poppins,system-ui,sans-serif;cursor:pointer;text-decoration:none;transition:opacity .15s,border-color .15s}
.btn:hover{border-color:var(--muted)}
.btn.primary{background:var(--ink);color:#fff;border-color:var(--ink)}
.btn.primary:hover{opacity:.9}
.btn.right{background:var(--mint);border-color:transparent}
.btn.wrong{background:var(--pink);border-color:transparent}
.btn:disabled{opacity:.5;cursor:not-allowed}

/* tables never push the page sideways */
table{width:100%;border-collapse:collapse;font-size:14px;display:block;overflow-x:auto}
@media(min-width:641px){table{display:table}}
th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.06em}

/* forms */
input,textarea,select{width:100%;font:inherit;padding:11px 14px;border:1px solid var(--line);border-radius:14px;background:var(--surface);color:var(--ink)}
input:focus,textarea:focus,select:focus{outline:2px solid var(--ink);outline-offset:1px}
input[type=radio],input[type=checkbox]{width:auto}
textarea{min-height:120px;resize:vertical}
form .field{margin:0 0 14px}
label{font-size:14px}

.mock{background:var(--sun);color:var(--ink);padding:8px 16px;text-align:center;font-size:14px;font-weight:600}
.quote{border-left:3px solid var(--lav);padding:6px 14px;color:var(--muted);margin:10px 0;font-style:italic}
.ok{color:var(--ok)}.bad{color:var(--bad)}
pre{background:var(--surface);border:1px solid var(--line);padding:14px;border-radius:14px;overflow:auto;font-size:12px;font-family:"Space Mono",ui-monospace,monospace}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
img,svg,iframe{max-width:100%}
@media(max-width:640px){.grid2{grid-template-columns:1fr}h1{font-size:26px}h2{font-size:21px}.row{grid-template-columns:1fr 1fr;gap:10px}.row:has(table){grid-template-columns:1fr}.row>.card{padding:14px}.row>.card .big{font-size:30px;margin-bottom:6px}.row>.card .small{font-size:13px;margin:0}}
`;
