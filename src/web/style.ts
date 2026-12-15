export const STYLE = `
:root{--ink:#14182b;--muted:#5b6072;--line:#e3e5ec;--bg:#fbfbfd;--orange:#ff6a2b;--violet:#6c4bd8;--ok:#1c7c54;--bad:#b3261e;--card:#fff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
a{color:var(--ink)}
header{border-bottom:1px solid var(--line);background:var(--card)}
header .in,main,footer .in{max-width:980px;margin:0 auto;padding:0 16px}
header .in{display:flex;align-items:center;gap:16px;height:56px}
header .brand{font-weight:700;text-decoration:none}
header nav{display:flex;gap:14px;font-size:14px;margin-left:auto}
header nav a{text-decoration:none;color:var(--muted)}
header nav a:hover{color:var(--ink)}
main{padding:28px 0 64px}
footer{border-top:1px solid var(--line);color:var(--muted);font-size:13px}
footer .in{padding:18px 16px}
h1{font-size:30px;line-height:1.2;margin:0 0 8px}
h2{font-size:22px;margin:32px 0 12px}
h3{font-size:17px;margin:18px 0 8px}
p{margin:0 0 12px}
.lead{font-size:18px;color:var(--muted)}
.small{font-size:13px;color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px;margin:0 0 16px}
.row{display:flex;gap:16px;flex-wrap:wrap}
.row>.card{flex:1 1 300px}
.label{display:inline-block;font-size:12px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;padding:3px 8px;border-radius:999px;background:#eef0f6;color:var(--muted)}
.label.open{background:#fff1e9;color:#b8440f}
.label.settled{background:#e8f5ee;color:var(--ok)}
.label.void{background:#f1f0f5;color:var(--muted)}
.label.agent{background:#efeaff;color:var(--violet)}
.label.source{background:#eef0f6;color:var(--muted)}
.btn{display:inline-block;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:9px 14px;border-radius:8px;font:inherit;cursor:pointer;text-decoration:none}
.btn.right{border-color:var(--ok);color:var(--ok)}
.btn.wrong{border-color:var(--bad);color:var(--bad)}
.btn.primary{background:var(--ink);color:#fff;border-color:var(--ink)}
.btn:disabled{opacity:.5;cursor:not-allowed}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:13px;color:var(--muted);font-weight:600}
input,textarea,select{width:100%;font:inherit;padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:#fff}
textarea{min-height:110px;resize:vertical}
form .field{margin:0 0 12px}
.mock{background:#fff4c2;color:#5c4b00;padding:8px 16px;text-align:center;font-size:14px}
.big{font-size:44px;font-weight:700;line-height:1}
.quote{border-left:3px solid var(--orange);padding:6px 12px;color:var(--muted);margin:8px 0}
.ok{color:var(--ok)}.bad{color:var(--bad)}
.chip{display:inline-block;padding:2px 8px;border-radius:999px;background:#eef0f6;font-size:12px;color:var(--muted)}
pre{background:#f4f5f9;padding:12px;border-radius:8px;overflow:auto;font-size:12px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:16px}
@media(max-width:640px){.grid2{grid-template-columns:1fr}h1{font-size:24px}}
`;
