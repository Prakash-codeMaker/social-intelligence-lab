(() => {
  "use strict";
  const $ = (s, root=document) => root.querySelector(s);
  const $$ = (s, root=document) => Array.from(root.querySelectorAll(s));
  const state = { snapshot:null, brief:null, feeds:null, view:"overview", platform:"reddit", query:"", watchRules:loadRules(), lastRefresh:null, loading:false, errors:[] };
  const NAV_NAMES = {overview:"Overview",signals:"Intelligence cards",communities:"Trend explorer",sources:"Sources & data",watchlist:"Watch rules",methodology:"Methodology"};
  const SOURCE_INFO = [
    {key:"reddit",name:"Reddit",className:"reddit",glyph:"R",description:"Monthly aggregate discussion and sentiment by role group.",scope:"Monthly aggregates by role",period:"Nov 2022 – Apr 2026"},
    {key:"instagram",name:"Instagram",className:"instagram",glyph:"◎",description:"One-time creator/topic group summaries for educational Reels.",scope:"Views, comments and coded quality dimensions",period:"Feb – Oct 2026"},
    {key:"tiktok",name:"TikTok",className:"tiktok",glyph:"♪",description:"Search-surfaced niche engagement summaries.",scope:"Videos with at least 10,000 views",period:"Snapshot: 20 Jun 2026"}
  ];
  function loadRules(){ try { const x=JSON.parse(localStorage.getItem("sil_watch_rules")||"[]"); return Array.isArray(x)?x:[]; } catch { return []; } }
  function saveRules(){ localStorage.setItem("sil_watch_rules",JSON.stringify(state.watchRules)); }
  function esc(v){ return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
  function n(v){ const x=Number(v); return Number.isFinite(x)?x:0; }
  function fmt(v,d=0){ return n(v).toLocaleString("en-US",{maximumFractionDigits:d,minimumFractionDigits:d}); }
  function pct(v,d=1){ return (n(v)*100).toFixed(d)+"%"; }
  function shortNum(v){ const x=n(v); if(x>=1e6)return (x/1e6).toFixed(1)+"M"; if(x>=1e3)return (x/1e3).toFixed(x>=1e5?0:1)+"K"; return fmt(x); }
  function dateFmt(v){ if(!v)return "Not yet recorded"; const d=new Date(v); return Number.isNaN(d.getTime())?String(v):d.toLocaleString("en-IN",{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Kolkata"})+" IST"; }
  function toast(message){ const el=document.createElement("div"); el.className="toast"; el.textContent=message; $("#toastStack").appendChild(el); setTimeout(()=>el.remove(),3600); }
  async function fetchJson(url, options={}){ const r=await fetch(url,{...options,headers:{"Accept":"application/json",...(options.headers||{})}}); if(!r.ok)throw new Error(url+" returned HTTP "+r.status); return r.json(); }
  async function decodeSnapshot(envelope){
    if(!envelope?.payload || !envelope?.payload_sha256) throw new Error("Snapshot payload is missing");
    const binary=atob(envelope.payload), bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).map(x=>x.toString(16).padStart(2,"0")).join("");
    if(hash!==envelope.payload_sha256)throw new Error("Snapshot integrity check failed");
    if(typeof DecompressionStream==="undefined")throw new Error("This browser cannot decompress the research snapshot");
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    const body=await new Response(stream).text();
    return JSON.parse(body);
  }
  async function refreshData(silent=false){
    if(state.loading)return; state.loading=true;
    if(!silent){ $("#refreshButton").classList.add("spinning"); $("#statusNoticeText").textContent="Refreshing live feeds and verifying the research snapshot…"; }
    const [snapshotResult,briefResult,feedsResult]=await Promise.allSettled([
      fetchJson("/api/data",{cache:"no-store"}),
      fetchJson("/api/decision-brief",{cache:"no-store"}),
      fetchJson("/api/feeds-status",{cache:"no-store"})
    ]);
    state.errors=[];
    if(snapshotResult.status==="fulfilled"){
      try{state.snapshot=await decodeSnapshot(snapshotResult.value);}catch(e){state.errors.push("Snapshot: "+e.message);}
    }else state.errors.push("Snapshot: "+snapshotResult.reason.message);
    if(briefResult.status==="fulfilled")state.brief=briefResult.value;else state.errors.push("Decision Brief: "+briefResult.reason.message);
    if(feedsResult.status==="fulfilled")state.feeds=feedsResult.value;else state.errors.push("Feed status: "+feedsResult.reason.message);
    state.lastRefresh=new Date();state.loading=false;
    $("#refreshButton").classList.remove("spinning");
    renderAll();
    if(silent&&state.errors.length)toast("Some data could not be refreshed. See status notice.");
  }

  function setNotice(){
    const el=$("#statusNotice"), text=$("#statusNoticeText");
    if(state.errors.length){
      el.className="notice-strip warning";
      const allUnavailable=!state.snapshot&&!state.brief&&!state.feeds;
      text.textContent=allUnavailable
        ?"Research API unavailable in this preview. No historical or live values are being displayed."
        :state.errors.join(" · ");
      return;
    }
    const obs=n(state.brief?.observation_count), feeds=Array.isArray(state.feeds?.sources)?state.feeds.sources:[];
    const held=feeds.filter(s=>String(s.latest_run?.status||"").toLowerCase()==="policy_hold");
    const enabled=feeds.filter(s=>s.enabled);
    if(obs>0){el.className="notice-strip success";text.textContent=obs.toLocaleString()+" live aggregate observations currently retained. Historical snapshot remains separate.";}
    else if(held.length){
      const names=held.map(s=>s.platform).filter(Boolean);
      const subject=names.length>1?names.join(" and "):names[0]||"Live collection";
      const verb=names.length>1?" are":" is";
      el.className="notice-strip warning";text.textContent=subject+verb+" on hold under policy controls; no live observations have been recorded. The verified historical snapshot remains separate.";
    }else if(enabled.length){el.className="notice-strip";text.textContent="Live feeds are configured, but no live observations have been recorded yet. The verified historical snapshot remains separate.";}
    else{el.className="notice-strip warning";text.textContent="No live collectors are enabled. The verified historical snapshot remains available separately.";}
  }
  function updateHeader(){
    $("#breadcrumbCurrent").textContent=NAV_NAMES[state.view]||"Overview";
    $("#navSignalCount").textContent=fmt(state.brief?.signals?.length||0);
    const obs=n(state.brief?.observation_count), p=$("#livePill");
    const feeds=Array.isArray(state.feeds?.sources)?state.feeds.sources:[];
    const policyHold=feeds.some(s=>String(s.latest_run?.status||"").toLowerCase()==="policy_hold");
    const enabled=feeds.some(s=>s.enabled);
    const allUnavailable=!state.snapshot&&!state.brief&&!state.feeds&&state.errors.length>0;
    const label=allUnavailable?"API UNAVAILABLE":state.errors.length?"DATA CHECK":obs>0?"LIVE DATA":policyHold?"COLLECTION ON HOLD":enabled?"NO LIVE DATA":"COLLECTORS OFF";
    p.className="live-pill"+(state.errors.length||policyHold&&obs===0?" offline":obs===0?" loading":"");
    p.innerHTML='<span class="tiny-pulse"></span><span>'+label+'</span>';
    $("#footerUpdated").textContent="Last refresh "+(state.lastRefresh?state.lastRefresh.toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit"}):"—");
    setNotice();
  }
  function pageHead(title,sub,eyebrow="RESEARCH OVERVIEW",actions=""){
    return '<div class="page-head"><div><div class="eyebrow">'+esc(eyebrow)+'</div><h1>'+esc(title)+'</h1><p>'+esc(sub)+'</p></div><div class="page-actions">'+actions+'</div></div>';
  }
  function metric(label,value,sub,icon,accent=""){
    return '<article class="metric-card '+accent+'"><div class="metric-top"><span>'+esc(label)+'</span><span class="metric-icon">'+icon+'</span></div><div class="metric-value">'+esc(value)+'</div><div class="metric-sub">'+esc(sub)+'</div></article>';
  }
  function panel(title,subtitle,content,tag=""){
    return '<section class="panel"><div class="panel-head"><div><h2>'+esc(title)+'</h2>'+(subtitle?'<p>'+esc(subtitle)+'</p>':"")+'</div>'+(tag?'<span class="panel-tag">'+esc(tag)+'</span>':"")+'</div>'+content+'</section>';
  }
  function statusTag(ok,label){return '<span class="status-tag '+(ok?"":"pending")+'">'+esc(label)+'</span>';}
  function dataSeries(){return state.snapshot?.reddit_monthly||[];}
  function lineChart(rows,key,label,formatter=(v)=>String(v),minOverride=null,maxOverride=null){
    if(!rows.length)return '<div class="chart-empty">No series available in the verified snapshot.</div>';
    const W=720,H=230,L=44,R=12,T=12,B=33,values=rows.map(r=>n(r[key]));
    let min=minOverride===null?Math.min(...values):minOverride,max=maxOverride===null?Math.max(...values):maxOverride;
    if(min===max){min-=.05;max+=.05;} const pad=(max-min)*.12; min-=pad;max+=pad;
    const x=i=>L+(i/(Math.max(1,rows.length-1)))*(W-L-R), y=v=>T+(max-v)/(max-min)*(H-T-B);
    const pts=rows.map((r,i)=>[x(i),y(n(r[key]))]);
    const path=pts.map((p,i)=>(i?"L":"M")+p[0].toFixed(1)+" "+p[1].toFixed(1)).join(" ");
    const area=path+" L "+pts[pts.length-1][0]+" "+(H-B)+" L "+pts[0][0]+" "+(H-B)+" Z";
    const ticks=5,grid=[];for(let i=0;i<ticks;i++){const v=min+(max-min)*i/(ticks-1),yy=y(v);grid.push('<line class="chart-grid" x1="'+L+'" y1="'+yy+'" x2="'+(W-R)+'" y2="'+yy+'"/><text class="chart-label" x="'+(L-8)+'" y="'+(yy+3)+'" text-anchor="end">'+esc(formatter(v))+'</text>');}
    const labelIdx=[0,Math.floor((rows.length-1)/3),Math.floor(2*(rows.length-1)/3),rows.length-1];
    const xlabels=Array.from(new Set(labelIdx)).map(i=>'<text class="chart-label" x="'+x(i)+'" y="'+(H-9)+'" text-anchor="middle">'+esc(rows[i].month||"")+'</text>').join("");
    const dots=pts.filter((_,i)=>i===0||i===pts.length-1||i%6===0).map((p)=>'<circle class="chart-dot" cx="'+p[0]+'" cy="'+p[1]+'" r="3.2"/>').join("");
    return '<div class="chart-wrap"><svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(label)+'">'+
      '<defs><linearGradient id="chartFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#65b5e5" stop-opacity=".28"/><stop offset="1" stop-color="#65b5e5" stop-opacity="0"/></linearGradient></defs>'+
      grid.join("")+'<path class="chart-area" d="'+area+'"/><path class="chart-line" d="'+path+'"/>'+dots+xlabels+'</svg></div>';
  }
  function liveSourceBlock(){
    const sources=state.feeds?.sources||[];
    const enabled=sources.filter(s=>s.enabled).length;
    const observationCount=n(state.brief?.observation_count);
    const heldSources=sources.filter(s=>String(s.latest_run?.status||"").toLowerCase()==="policy_hold");
    const collectionLabel=observationCount>0?"OBSERVING":heldSources.length?"ON HOLD":enabled>0?"NO LIVE DATA":"DISABLED";
    const latest=state.brief?.latest_observation_at;
    let html='<div class="live-summary"><div><strong>Live collection layer</strong><small>'+enabled+' enabled public aggregate connectors · '+(latest?"latest observation "+dateFmt(latest):"no live observations recorded")+' · max retention 30 days</small></div>'+statusTag(observationCount>0,collectionLabel)+'</div>';
    if(!sources.length) return html+'<div class="empty-card"><div class="empty-icon">⌁</div><h3>Feed status unavailable</h3><p>Refresh the data connection to inspect collector status.</p></div>';
    for(const s of sources){const run=s.latest_run,runStatus=String(run?.status||"").toLowerCase(),runOk=["success","succeeded","no_enabled_queries"].includes(runStatus);html+='<div class="source-mini"><strong>'+esc(s.platform)+'</strong><small>'+(s.enabled?"Enabled":"Disabled")+' · '+(s.policy_status||"policy unverified")+' · latest run: '+(run?.status||"none")+'</small>'+statusTag(Boolean(run&&runOk),run?.status?String(run.status).replaceAll("_"," ").toUpperCase():"NO RUN")+'</div>';}
    return html;
  }
  function platformSummary(){
    if(!state.snapshot) return '<div class="empty-card"><div class="empty-icon">◫</div><h3>Historical snapshot not loaded</h3><p>The published research snapshot has not been verified in this session. Refresh the connection before interpreting platform summaries.</p><button class="btn ghost small" data-action="refresh">Retry snapshot ↻</button></div>';
    const d=state.snapshot||{}, r=d.reddit_monthly||[], ig=d.instagram||[], tt=d.tiktok||[];
    const last=r[r.length-1], sortedIG=ig.map(x=>n(x.median_views)).sort((a,b)=>a-b), medianIG=sortedIG.length?sortedIG[Math.floor(sortedIG.length/2)]:0;
    const sortedTT=tt.slice().sort((a,b)=>n(b.mean_engagement_rate)-n(a.mean_engagement_rate)), top=sortedTT[0];
    return '<div class="grid platform-grid">'+
      '<article class="panel platform-card"><div class="platform-head"><span class="platform-name"><span class="platform-logo reddit">R</span>Reddit</span><span class="panel-tag">Historical</span></div><div class="platform-value">'+(last?fmt(last.item_count):"—")+'</div><p>Items in latest monthly aggregate · '+(last?esc(last.month):"period unavailable")+'</p><div class="platform-footer"><span>'+r.length+' monthly periods</span><span>Sentiment by role ↗</span></div></article>'+
      '<article class="panel platform-card"><div class="platform-head"><span class="platform-name"><span class="platform-logo instagram">◎</span>Instagram</span><span class="panel-tag">Historical</span></div><div class="platform-value">'+shortNum(medianIG)+'</div><p>Median of group median views · 35 creator/topic groups</p><div class="platform-footer"><span>One-time snapshots</span><span>Explore groups ↗</span></div></article>'+
      '<article class="panel platform-card"><div class="platform-head"><span class="platform-name"><span class="platform-logo tiktok">♪</span>TikTok</span><span class="panel-tag">Historical</span></div><div class="platform-value">'+(top?pct(top.mean_engagement_rate):"—")+'</div><p>'+(top?esc(top.niche)+" has highest sampled mean engagement":"No niche data available")+'</p><div class="platform-footer"><span>'+tt.length+' niche summaries</span><span>Sampled videos ↗</span></div></article>'+
      '</div>';
  }
  function overview(){
    const d=state.snapshot||{}, c=d.counts||{}, brief=state.brief||{}, last=(d.reddit_monthly||[]).slice(-1)[0];
    const liveObs=n(brief.observation_count), active=n(brief.active_source_count);
    const actions='<button class="btn ghost" data-action="export">↓ Export research CSV</button><button class="btn primary" data-action="refresh">↻ Refresh data</button>';
    let html=pageHead("See what is changing. Understand why.","An evidence-led view across public social data, curated research snapshots and live aggregate collectors.","SOCIAL INTELLIGENCE WORKSPACE",actions);
    const snapshotValue=state.snapshot;
    html+='<div class="grid metric-grid">'+
      metric("Curated observations",snapshotValue?fmt(c.unified_observations||0):"—",snapshotValue?"Published historical benchmark · 3 platforms":"Verified snapshot not loaded","◫")+
      metric("Historical platforms",snapshotValue?fmt(c.platforms||0):"—",snapshotValue?"Reddit · Instagram · TikTok":"Verified snapshot not loaded","◎","accent-cyan")+
      metric("Live observations",state.brief?fmt(liveObs):"—",state.brief?"Retained live aggregate rows":"Decision Brief not loaded","⌁","accent-amber")+
      metric("Qualified live signals",state.brief?fmt((brief.signals||[]).length):"—",state.brief?"Evidence gates applied · source-specific":"Decision Brief not loaded","✳","accent-purple")+
      '</div>';
    html+='<section class="research-start panel" aria-labelledby="research-start-title"><div class="research-start-head"><div><span class="eyebrow">MAKE YOUR NEXT STEP COUNT</span><h2 id="research-start-title">A useful next step</h2><p>Choose a task. Each path stays within the data and evidence currently available in this workspace.</p></div><span class="research-start-tag">RESEARCH GUIDE</span></div><div class="research-start-grid">'+
      '<button type="button" data-view="communities"><span class="research-start-number">01 / EXPLORE</span><strong>Read the historical snapshots</strong><small>Understand each platform’s sampling frame before interpreting a pattern.</small><em>Explore research <b>↗</b></em></button>'+
      '<button type="button" data-view="sources"><span class="research-start-number">02 / VERIFY CONTEXT</span><strong>Inspect sources and limits</strong><small>Check provenance, dataset periods, licence notes and collection boundaries.</small><em>Review source records <b>↗</b></em></button>'+
      '<button type="button" data-view="watchlist"><span class="research-start-number">03 / TRACK LOCALLY</span><strong>Create a watch rule</strong><small>Set a source-specific threshold evaluated in this browser against the published snapshot.</small><em>Build a local watch rule <b>↗</b></em></button>'+
      '<button type="button" data-view="signals"><span class="research-start-number">04 / CHECK LIVE</span><strong>Review live evidence gates</strong><small>See whether a permitted collector has enough fresh, repeated data to qualify a signal.</small><em>Open the Decision Brief <b>↗</b></em></button>'+
      '</div><p class="research-start-note">Important: browser watch rules are not push alerts. Historical snapshots are not live feeds. A configured source is not evidence that collection is running.</p></section>';
    html+='<div class="grid overview-grid">'+
      panel("Reddit community sentiment","Monthly aggregate trend · Nov 2022 – Apr 2026",''
        +(state.snapshot?lineChart(dataSeries(),"mean_sentiment","Reddit mean sentiment",v=>n(v).toFixed(2),-.4,.05):'<div class="chart-empty">The verified historical snapshot is not loaded yet.</div>')
        +'<div class="chart-legend"><span><i class="legend-dot"></i>Mean sentiment score · source-specific scale</span><span>'+fmt(c.reddit_months||0)+' monthly periods</span></div>',"CURATED SNAPSHOT")+
      panel("Live collection health","Independent from the curated historical benchmark",liveSourceBlock(),"LIVE FEEDS")+
      '</div>';
    html+=platformSummary();
    const negatives=last?pct(last.pct_negative):"—";
    const trendSummary=last?"In "+last.month+", the Reddit aggregate represented "+fmt(last.item_count)+" analysis items. The monthly mean sentiment was "+n(last.mean_sentiment).toFixed(3)+" and the negative share was "+negatives+". This is a descriptive sample statistic, not a causal explanation or population estimate.":"The Reddit monthly aggregate series is not available.";
    const heldPlatforms=(state.feeds?.sources||[]).filter(s=>String(s.latest_run?.status||"").toLowerCase()==="policy_hold").map(s=>s.platform).filter(Boolean);
    const holdCopy=heldPlatforms.length>1?heldPlatforms.join(" and ")+" are on hold under policy controls":heldPlatforms.length===1?heldPlatforms[0]+" collection is on hold under policy controls":"Live collection is on hold under policy controls";
    const liveSummary=liveObs>0?"The live collectors have retained "+fmt(liveObs)+" aggregate observations. The Decision Brief only promotes a movement when its baseline, magnitude, sample and freshness checks pass.":heldPlatforms.length?holdCopy+"; no live observations have been recorded. No live movement or card is inferred from the historical snapshot.":"Live public-feed connectors are configured, but no retained live observations have been recorded yet. No live movement or card is being inferred from the historical snapshot.";
    html+='<div class="grid bottom-grid">'+
      panel("Research read-out","Descriptive context from the published snapshot",'<div class="insight-list"><div class="insight-item"><span class="insight-label">Community conversation</span><strong>Reddit · '+esc(last?.month||"No period")+'</strong><p>'+esc(trendSummary)+'</p></div><div class="insight-item"><span class="insight-label">Creator &amp; niche benchmarks</span><strong>Instagram and TikTok are separate samples</strong><p>Group-level view summaries and search-surfaced video engagement provide context, but their units and sampling frames are not directly comparable.</p></div></div>')+
      panel("Live intelligence status","What the live feed can and cannot say",'<div class="callout"><strong><span class="tiny-pulse"></span> Collection integrity is preserved</strong><p>'+esc(liveSummary)+'</p></div><div class="divider"></div><button class="btn ghost small" data-view="signals">Open intelligence cards ↗</button>')+
      '</div>';
    return html;
  }
  function signalsPage(){
    const b=state.brief||{}, signals=b.signals||[], sources=b.sources||[];
    let html=pageHead("Intelligence cards","Qualified movements from the live aggregate layer. Each card carries its own baseline, sample, source and caveats.","LIVE DECISION BRIEF",'<button class="btn ghost" data-action="refresh">↻ Refresh</button>');
    html+='<div class="grid metric-grid">'+metric("Live observations",fmt(b.observation_count||0),"Retained aggregate rows","⌁")+metric("Enabled sources",fmt(b.active_source_count||0),"Public search / trend endpoints","◎","accent-cyan")+metric("Qualified cards",fmt(signals.length),"Only signals passing evidence gates","✳","accent-purple")+metric("Evidence window",fmt(b.evidence_window_days||14)+" days","Current lookback window","◷","accent-amber")+'</div>';
    if(!signals.length){
      html+='<div class="empty-card"><div class="empty-icon">✳</div><h3>No decision-grade movement yet</h3><p>'+(esc(b.summary||"The live layer has not yet collected enough repeated observations to form a defensible baseline."))+'</p><p style="margin-top:8px">The historical Reddit, Instagram and TikTok snapshot is deliberately excluded from live signal generation. The next step is successful, repeated collection from the enabled feeds.</p><button class="btn primary" data-action="refresh">Check live feed status ↻</button></div>';
    } else {
      html+='<div class="grid" style="gap:12px">'+signals.map(s=>'<article class="panel"><div class="panel-head"><div><span class="eyebrow">'+esc(s.platform||"LIVE SOURCE")+' · '+esc(s.evidence_grade||"Exploratory")+'</span><h2 style="margin-top:5px;font-size:15px">'+esc(s.headline||s.title||"Observed movement")+'</h2><p>'+esc(s.summary||"Source-specific aggregate movement")+'</p></div><span class="panel-tag">'+esc(s.direction||"SIGNAL")+'</span></div><div class="grid metric-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))"><div><div class="metric-sub">Observed value</div><strong>'+esc(s.latest_value??"—")+'</strong></div><div><div class="metric-sub">Baseline</div><strong>'+esc(s.baseline_value??"—")+'</strong></div><div><div class="metric-sub">Change</div><strong>'+esc(s.change_pct??"—")+'</strong></div></div><p class="metric-sub">'+esc(s.interpretation||s.caveat||"Interpretation must remain limited to the observed public sample.")+'</p></article>').join("")+'</div>';
    }
    html+='<div class="grid section-grid" style="margin-top:14px">'+panel("Qualification rules","All checks must pass before a live card appears",'<div class="insight-list">'+(b.methodology?Object.entries(b.methodology).map(([k,v])=>'<div class="insight-item"><span class="insight-label">'+esc(k.replaceAll("_"," "))+'</span><p>'+esc(v)+'</p></div>').join(""):"No methodology payload returned.")+'</div>')+panel("Live source runs","Connector-level collection status",liveSourceBlock())+'</div>';
    return html;
  }
  function redditCommunity(){
    const rows=state.snapshot?.reddit||[], roles=["FACULTY","STUDENT","MIXED","UNKNOWN"];
    const byRole=roles.map(role=>{const rr=rows.filter(x=>x.role_group===role);const vals=rr.map(x=>n(x.mean_sentiment));return {role,avg:vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:0,points:rr.length};});
    const latest=state.snapshot?.reddit_monthly?.slice(-1)[0];
    return panel("Monthly discussion & sentiment by role","Role series are separately aggregated; mean sentiment is not a population poll.",'<div class="grid" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:15px"><div class="insight-item"><span class="insight-label">Latest period</span><strong>'+esc(latest?.month||"—")+'</strong><p>'+fmt(latest?.item_count||0)+' aggregate items</p></div><div class="insight-item"><span class="insight-label">Negative share</span><strong>'+pct(latest?.pct_negative||0)+'</strong><p>Latest available month</p></div><div class="insight-item"><span class="insight-label">Role series</span><strong>4 groups</strong><p>Faculty · student · mixed · unknown</p></div></div>'+lineChart(dataSeries(),"mean_sentiment","Reddit monthly mean sentiment",v=>n(v).toFixed(2),-.4,.05)+'<div class="chart-legend"><span><i class="legend-dot"></i>Monthly mean sentiment</span></div><div class="divider"></div><div class="bar-list">'+byRole.map(x=>'<div class="bar-row"><span class="bar-name">'+esc(x.role)+'</span><div class="bar-track"><div class="bar-fill" style="width:'+Math.max(2,Math.min(100,(x.avg+0.5)*100))+'%"></div></div><span class="bar-val">'+x.avg.toFixed(3)+'</span></div>').join("")+'</div>',"42 MONTHS");
  }
  function instagramCommunity(){
    const rows=state.snapshot?.instagram||[];
    const values=rows.map(x=>n(x.median_views)).sort((a,b)=>a-b), median=values.length?values[Math.floor(values.length/2)]:0;
    const creators=rows.filter(x=>x.group_level==="creator_group"), topics=rows.filter(x=>x.group_level!=="creator_group");
    const top=rows.slice().sort((a,b)=>n(b.mean_views)-n(a.mean_views)).slice(0,8), max=Math.max(1,...top.map(x=>n(x.mean_views)));
    return panel("Instagram Reels · creator and topic groups","One-time publisher snapshots; group codes are anonymised, and scores are single-coder assessments.",'<div class="grid" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:15px"><div class="insight-item"><span class="insight-label">Creator groups</span><strong>'+creators.length+'</strong><p>Publisher-coded groups</p></div><div class="insight-item"><span class="insight-label">Topic groups</span><strong>'+topics.length+'</strong><p>Grouped subject samples</p></div><div class="insight-item"><span class="insight-label">Group median views</span><strong>'+shortNum(median)+'</strong><p>Median of group medians</p></div></div><div class="bar-list">'+top.map(x=>'<div class="bar-row"><span class="bar-name">'+esc(x.group_key)+'</span><div class="bar-track"><div class="bar-fill" style="width:'+(n(x.mean_views)/max*100)+'%"></div></div><span class="bar-val">'+shortNum(x.mean_views)+'</span></div>').join("")+'</div><p class="table-note">Bars show group mean views, not an inferred platform-wide ranking. Group IDs are anonymous source labels.</p>',"35 GROUPS");
  }
  function tiktokCommunity(){
    const rows=state.snapshot?.tiktok||[], max=Math.max(1,...rows.map(x=>n(x.mean_engagement_rate)));
    return panel("TikTok · sampled niche engagement","Search-surfaced videos with at least 10,000 views; the source is not representative of all TikTok videos.",'<div class="bar-list">'+rows.slice().sort((a,b)=>n(b.mean_engagement_rate)-n(a.mean_engagement_rate)).map(x=>'<div class="bar-row"><span class="bar-name">'+esc(x.niche)+'</span><div class="bar-track"><div class="bar-fill" style="width:'+(n(x.mean_engagement_rate)/max*100)+'%"></div></div><span class="bar-val">'+pct(x.mean_engagement_rate)+'</span></div>').join("")+'</div><div class="divider"></div><div class="insight-item"><span class="insight-label">Sampling frame</span><strong>'+fmt(rows.reduce((a,b)=>a+n(b.sample_video_count),0))+' sampled videos</strong><p>13 niche summaries from a snapshot dated 20 June 2026. Engagement rates include saves in the source formula.</p></div>',"13 NICHES");
  }
  function communities(){
    const actions='<button class="btn ghost" data-action="export">↓ Export current platform</button>';
    let html=pageHead("Trend explorer","Explore each platform within its own sampling frame and metric definitions. Cross-platform scores are intentionally not blended.","CURATED RESEARCH SNAPSHOT",actions);
    if(!state.snapshot) return html+'<div class="empty-card"><div class="empty-icon">⌁</div><h3>Historical research is not loaded</h3><p>No verified platform snapshot is available right now. Retry the connection before treating an empty chart as a zero or a lack of activity.</p><button class="btn primary" data-action="refresh">Retry data connection ↻</button></div>';
    html+='<div class="tab-row">'+[
      ["reddit","Reddit · sentiment"],
      ["instagram","Instagram · creator groups"],
      ["tiktok","TikTok · niche engagement"]
    ].map(([k,l])=>'<button class="tab-button '+(state.platform===k?"active":"")+'" data-platform="'+k+'">'+l+'</button>').join("")+'</div>';
    html+='<div id="communityPanel">'+(state.platform==="reddit"?redditCommunity():state.platform==="instagram"?instagramCommunity():tiktokCommunity())+'</div>';
    html+='<div class="grid section-grid" style="margin-top:14px">'+panel("Interpretation guardrails","Use each platform's native evidence",'<ul class="method-list"><li>Reddit is a monthly aggregate of discussion items grouped by role.</li><li>Instagram is a one-time creator/topic snapshot, not a longitudinal panel.</li><li>TikTok includes videos that crossed a view threshold and is subject to search-surface bias.</li></ul>')+panel("Snapshot provenance","Data supplied by published datasets",'<p class="metric-sub">The figures shown on this page come from the verified research snapshot, not from the live Bluesky or Mastodon feed collectors.</p><button class="btn ghost small" data-view="sources">View source records ↗</button>')+'</div>';
    return html;
  }
  function sources(){
    const d=state.snapshot||{}, src=d.sources||[], feeds=state.feeds?.sources||[];
    let html=pageHead("Sources & data","A transparent inventory of the datasets, collection scope, licenses, recency and limitations behind each view.","DATA PROVENANCE",'<button class="btn ghost" data-action="export">↓ Export data</button>');
    html+='<div class="grid metric-grid">'+metric("Curated platforms",state.snapshot?fmt(d.counts?.platforms||0):"—",state.snapshot?"Historical benchmark datasets":"Snapshot not loaded","◎")+metric("Source aggregate rows",state.snapshot?fmt(d.counts?.source_aggregate_rows||0):"—",state.snapshot?"Rows in the published snapshot":"Snapshot not loaded","▤","accent-cyan")+metric("Unified observations",state.snapshot?fmt(d.counts?.unified_observations||0):"—",state.snapshot?"Curated normalized records":"Snapshot not loaded","◫","accent-purple")+metric("Live connectors",state.feeds?fmt(feeds.filter(x=>x.enabled).length):"—",state.feeds?"Enabled aggregate-only collectors":"Feed status not loaded","⌁","accent-amber")+'</div>';
    if(!state.snapshot) html+='<div class="empty-card"><div class="empty-icon">▤</div><h3>Published source inventory not loaded</h3><p>Feed availability may still appear below, but the historical dataset catalogue has not been verified.</p><button class="btn ghost small" data-action="refresh">Retry snapshot ↻</button></div>';
    html+='<div class="grid" style="gap:12px;margin-bottom:14px">'+src.map(s=>'<article class="panel source-card"><div class="panel-head"><div><div class="platform-name"><span class="platform-logo '+(s.platform==="Reddit"?"reddit":s.platform==="Instagram"?"instagram":"tiktok")+'">'+(s.platform==="Reddit"?"R":s.platform==="Instagram"?"◎":"♪")+'</span>'+esc(s.platform)+'</div><h3 style="margin-top:8px">'+esc(s.dataset)+'</h3></div><span class="panel-tag">'+esc(s.licence)+'</span></div><p>'+esc(s.scope)+'</p><div class="source-meta"><span>'+esc(s.period)+'</span><span>'+fmt(s.rows)+' aggregate rows</span><span>'+esc(s.represented)+'</span></div><a class="source-url" href="'+esc(s.url)+'" target="_blank" rel="noopener noreferrer">Open original dataset ↗</a></article>').join("")+'</div>';
    html+='<div class="grid section-grid">'+panel("Live collection connectors","Separate from the historical snapshot",feeds.length?feeds.map(s=>'<div class="source-mini"><strong>'+esc(s.platform)+'</strong><small>'+esc(s.source_id)+' · '+(s.enabled?"enabled":"disabled")+' · '+esc(s.policy_status||"policy status unavailable")+'</small>'+statusTag(Boolean(s.enabled&&s.policy_acknowledged),"POLICY "+(s.policy_acknowledged?"OK":"REVIEW"))+'</div>').join(""):'<p class="metric-sub">Live feed status is unavailable.</p>')+panel("Retention and privacy","Live collector rules",'<div class="insight-list"><div class="insight-item"><strong>Aggregate-only storage</strong><p>Live feeds persist normalized aggregates. Raw social content is not retained by these collectors.</p></div><div class="insight-item"><strong>30-day maximum retention</strong><p>Live feed aggregate observations are retained for no more than 30 days.</p></div><div class="insight-item"><strong>Policy acknowledgement required</strong><p>Collection is enabled only when the source has an acknowledged and dated policy review.</p></div></div>')+'</div>';
    return html;
  }
  const RULE_METRICS={
    tiktok:{label:"TikTok mean niche engagement",unit:"%",value:()=>{const a=state.snapshot?.tiktok||[];return a.length?a.reduce((s,x)=>s+n(x.mean_engagement_rate),0)/a.length*100:null;}},
    reddit:{label:"Reddit negative share · latest month",unit:"%",value:()=>{const a=state.snapshot?.reddit_monthly||[];return a.length?n(a[a.length-1].pct_negative)*100:null;}},
    instagram:{label:"Instagram median group views",unit:"views",value:()=>{const a=(state.snapshot?.instagram||[]).map(x=>n(x.median_views)).sort((a,b)=>a-b);return a.length?a[Math.floor(a.length/2)]:null;}}
  };
  function evaluateRule(rule){const def=RULE_METRICS[rule.metric],v=def?.value();if(v===null||v===undefined)return null;return {value:v,triggered:rule.operator==="above"?v>=n(rule.threshold):v<=n(rule.threshold)};}
  function watchlist(){
    let html=pageHead("Watch rules","Create browser-local thresholds against the latest published snapshot. These rules are evaluated when this workspace refreshes; they are not push notifications or background monitoring.","PERSONAL WATCHLIST");
    html+='<div class="grid section-grid">'+panel("Create a watch rule","Choose one source-specific metric",'<form id="ruleForm" class="rule-form"><div class="form-field"><label for="ruleMetric">Metric</label><select id="ruleMetric"><option value="tiktok">TikTok engagement</option><option value="reddit">Reddit negative share</option><option value="instagram">Instagram group views</option></select></div><div class="form-field"><label for="ruleOperator">Condition</label><select id="ruleOperator"><option value="above">At or above</option><option value="below">At or below</option></select></div><div class="form-field"><label for="ruleThreshold">Threshold</label><input id="ruleThreshold" type="number" min="0" step="any" required placeholder="e.g. 12"></div><button class="btn primary form-submit" type="submit">＋ Add rule</button></form><p class="table-note">Percentages are entered as whole percentage points (for example, 12 means 12%). Views are counts.</p>')+panel("How these rules work","Transparent, local evaluation",'<div class="insight-list"><div class="insight-item"><strong>Local to this browser</strong><p>Rules are saved in this browser storage. They are not sent to the server.</p></div><div class="insight-item"><strong>Snapshot-based</strong><p>Each rule evaluates the current published reference snapshot. It does not create a new live feed or track a platform continuously.</p></div><div class="insight-item"><strong>No cross-platform ranking</strong><p>Rules are evaluated only against their own source-specific metric and units.</p></div></div>')+'</div>';
    html+='<section class="panel" style="margin-top:14px"><div class="panel-head"><div><h2>Your rules</h2><p>Saved in this browser · '+state.watchRules.length+' configured</p></div><button class="btn ghost small" data-action="clear-rules">Clear all</button></div><div class="rule-list">'+(state.watchRules.length?state.watchRules.map(rule=>{const def=RULE_METRICS[rule.metric],e=evaluateRule(rule);return '<div class="rule-item"><span class="platform-logo '+rule.metric+'">'+(rule.metric==="reddit"?"R":rule.metric==="instagram"?"◎":"♪")+'</span><div><strong>'+esc(def?.label||rule.metric)+' '+(rule.operator==="above"?"≥":"≤")+' '+fmt(rule.threshold,1)+(def?.unit==="%"?"%":"")+'</strong><small>Current snapshot: '+(e?fmt(e.value,2)+(def?.unit==="%"?"%":""):"unavailable")+'</small></div><span class="rule-state" style="'+(e?.triggered?"border-color:#82594a;background:#35271f;color:#ecc08c":"")+'">'+(e?.triggered?"THRESHOLD MET":"WATCHING")+'</span><button class="btn ghost small" data-remove-rule="'+esc(rule.id)+'">Remove</button></div>';}).join(""):'<div class="rule-empty">No local watch rules yet. Add one above to evaluate a source-specific threshold.</div>')+'</div></section>';
    return html;
  }
  function methodology(){
    const metrics=state.snapshot?.metrics||[];
    let html=pageHead("Methodology & limitations","The collection model separates public aggregate observations from curated historical datasets, and keeps each metric inside its own comparison scope.","EVIDENCE GOVERNANCE");
    html+='<div class="grid method-grid">'+
      panel("Live signal qualification","Current Decision Brief rules",'<ul><li>Baseline: median of up to the seven preceding same-series daily observations.</li><li>At least three baseline periods are required.</li><li>Movement threshold: absolute change of at least 30% from the recent median.</li><li>Where reported, sample size must be at least 20.</li><li>Latest observation must be no older than 48 hours.</li><li>No pooling across platform, source, metric, unit, segment or data scope.</li><li>Evidence grades are exploratory or suggestive, not calibrated probabilities.</li></ul>')+
      panel("Historical benchmark snapshot","Three published datasets, kept as separate lenses",'<ul><li>Reddit: monthly-by-role aggregates over the published Nov 2022–Apr 2026 period.</li><li>Instagram: one-time creator/topic group snapshots from Feb–Oct 2026.</li><li>TikTok: search-surfaced videos with at least 10,000 views, snapshot dated 20 Jun 2026.</li><li>The snapshot is not a live feed, and its 922 observations are not added to live feed counts.</li></ul>')+
      panel("Privacy and source governance","Current live collector policy",'<ul><li>Public APIs and aggregate endpoints only.</li><li>Raw social content is not persisted by the live collector.</li><li>Live observations have a maximum 30-day retention.</li><li>Collection requires enabled and dated policy acknowledgement.</li><li>Source terms and review dates must remain attached to collector configuration.</li></ul>')+
      panel("Known limitations","Do not over-interpret a sample",'<ul><li>Public search and tag trend samples do not represent all platform activity or the general population.</li><li>Sample movement does not equal total demand, sentiment, market size or willingness to pay.</li><li>Current collectors do not establish purchase intent or causality.</li><li>Independent-source confirmation is not currently assessed by the first live release.</li><li>Instagram coded-quality dimensions are subjective single-coder labels, not ground truth.</li></ul>')+
      '</div>';
    html+='<section class="panel" style="margin-top:14px"><div class="panel-head"><div><h2>Metric dictionary</h2><p>Definitions and comparison scopes from the published snapshot.</p></div><span class="panel-tag">'+metrics.length+' METRICS</span></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Metric</th><th>Unit</th><th>Comparison scope</th><th>Cross-platform</th></tr></thead><tbody>'+metrics.map(m=>'<tr><td><strong>'+esc(m.metric_label)+'</strong><br><span class="muted-cell">'+esc(m.metric_key)+'</span></td><td>'+esc(m.unit)+'</td><td>'+esc(m.comparison_scope)+'<br><span class="muted-cell">'+esc(m.warning||"")+'</span></td><td>'+(n(m.cross_platform_comparable)===1?"Yes":"No")+'</td></tr>').join("")+'</tbody></table></div></section>';
    return html;
  }
  function filterCurrentView(){
    const q=state.query.trim().toLowerCase();
    const candidates=$$$("#pageContent .metric-card,#pageContent .platform-card,#pageContent .insight-item,#pageContent .source-card,#pageContent .source-mini,#pageContent .bar-row,#pageContent .data-table tbody tr,#pageContent .empty-card");
    let visible=0;
    candidates.forEach(el=>{const match=!q||el.textContent.toLowerCase().includes(q);el.classList.toggle("hidden",!match);if(match)visible++;});
    const existing=$("#searchNoResults");if(existing)existing.remove();
    if(q&&visible===0){const note=document.createElement("div");note.id="searchNoResults";note.className="empty-card";note.innerHTML='<div class="empty-icon">⌕</div><h3>No matching research found</h3><p>Try a platform name, metric, source or topic.</p>';$("#pageContent").appendChild(note);}
  }
  function researchApiUnavailable(){
    const details=state.errors.length
      ?'<ul class="api-unavailable-errors">'+state.errors.map(error=>'<li>'+esc(error)+'</li>').join("")+'</ul>'
      :'<p>No verified response was received from the research service.</p>';
    return '<section class="api-unavailable">'+
      '<div class="api-unavailable-hero">'+
        '<div class="api-unavailable-top"><span class="api-unavailable-kicker">RESEARCH WORKSPACE / PREVIEW STATUS</span><span class="api-unavailable-pill"><i></i> API UNAVAILABLE</span></div>'+
        '<h1>Research data is not connected in this preview.</h1>'+
        '<p>This preview is serving the frontend, but it has not received a verified research snapshot or feed-status response. We are not substituting zeros, synthetic numbers or unverified claims.</p>'+
      '</div>'+
      '<div class="api-unavailable-grid">'+
        '<article><span>01 / HISTORICAL SNAPSHOT</span><strong>Not loaded</strong><small>No verified dataset was received.</small></article>'+
        '<article><span>02 / DECISION BRIEF</span><strong>Not loaded</strong><small>No qualified live insights are available.</small></article>'+
        '<article><span>03 / FEED STATUS</span><strong>Not loaded</strong><small>Collector health cannot be verified.</small></article>'+
      '</div>'+
      '<div class="api-unavailable-explainer"><div><span class="eyebrow">NO UNVERIFIED NUMBERS</span><h2>The workspace will stay honest until its data connection is available.</h2><p>You can still inspect the product workflow with the clearly-labelled fictional sample, or validate your own export locally without uploading it.</p></div><div class="api-unavailable-actions"><button class="btn primary" data-action="refresh">Retry the connection ↻</button><a class="btn ghost" href="/demo.html">Explore the fictional sample ↗</a><a class="btn ghost" href="/csv-preflight.html">Run the CSV readiness audit ↗</a></div></div>'+
      '<details class="api-unavailable-details"><summary>Technical diagnostics</summary>'+details+'</details>'+
    '</section>';
  }
  function renderAll(){
    updateHeader();
    const root=$("#pageContent");
    const renderers={overview,signals:signalsPage,communities,sources,watchlist,methodology};
    const allUnavailable=!state.snapshot&&!state.brief&&!state.feeds&&state.errors.length>0;
    root.innerHTML=allUnavailable&&state.view!=="methodology"
      ?researchApiUnavailable()
      :(renderers[state.view]||overview)();
    $$$(".nav-item").forEach(el=>el.classList.toggle("active",el.dataset.view===state.view));
    filterCurrentView();
  }
  function csvEscape(v){const s=String(v??"");return '"'+s.replace(/"/g,'""')+'"';}
  function downloadCsv(rows,filename){
    if(!rows?.length){toast("No rows available to export.");return;}
    const headers=Array.from(new Set(rows.flatMap(r=>Object.keys(r)))), content=[headers.map(csvEscape).join(","),...rows.map(r=>headers.map(k=>csvEscape(r[k])).join(","))].join("\r\n");
    const blob=new Blob(["\uFEFF"+content],{type:"text/csv;charset=utf-8"}),url=URL.createObjectURL(blob),a=document.createElement("a");
    a.href=url;a.download=filename;a.click();URL.revokeObjectURL(url);toast("CSV export prepared.");
  }
  function exportCurrent(){
    const s=state.snapshot;if(!s){toast("Research snapshot is not available.");return;}
    if(state.view==="communities"&&state.platform==="reddit")downloadCsv(s.reddit_monthly||[],"reddit-monthly-aggregate.csv");
    else if(state.view==="communities"&&state.platform==="instagram")downloadCsv(s.instagram||[],"instagram-group-benchmark.csv");
    else if(state.view==="communities"&&state.platform==="tiktok")downloadCsv(s.tiktok||[],"tiktok-niche-benchmark.csv");
    else{
      const rows=[
        ...(s.reddit_monthly||[]).map(x=>({platform:"Reddit",period:x.month,group:"All",sample_count:x.item_count,mean_sentiment:x.mean_sentiment,negative_share:x.pct_negative})),
        ...(s.tiktok||[]).map(x=>({platform:"TikTok",period:"2026-06-20 snapshot",group:x.niche,sample_count:x.sample_video_count,mean_engagement_rate:x.mean_engagement_rate,median_engagement_rate:x.median_engagement_rate})),
        ...(s.instagram||[]).map(x=>({platform:"Instagram",period:"2026 publisher snapshot",group:x.group_key,group_level:x.group_level,sample_count:x.sample_count,mean_views:x.mean_views,median_views:x.median_views,mean_comments:x.mean_comments}))
      ];
      downloadCsv(rows,"social-intelligence-research-snapshot.csv");
    }
  }
  function onClick(e){
    const nav=e.target.closest("[data-view], [data-view-link]"); if(nav){e.preventDefault();state.view=nav.dataset.view||nav.dataset.viewLink;state.query="";$("#globalSearch").value="";renderAll();if(innerWidth<850)$("#sidebar").classList.remove("open");return;}
    const tab=e.target.closest("[data-platform]");if(tab){state.platform=tab.dataset.platform;renderAll();return;}
    const action=e.target.closest("[data-action]")?.dataset.action;
    if(action==="refresh"){refreshData();return;}
    if(action==="export"){exportCurrent();return;}
    if(action==="clear-rules"){state.watchRules=[];saveRules();renderAll();toast("Local watch rules cleared.");return;}
    const remove=e.target.closest("[data-remove-rule]");if(remove){state.watchRules=state.watchRules.filter(r=>r.id!==remove.dataset.removeRule);saveRules();renderAll();toast("Watch rule removed.");return;}
  }
  function onSubmit(e){
    if(e.target.id!=="ruleForm")return;e.preventDefault();
    const metric=$("#ruleMetric").value,operator=$("#ruleOperator").value,threshold=Number($("#ruleThreshold").value);
    if(!Number.isFinite(threshold)||threshold<0){toast("Enter a non-negative threshold.");return;}
    const def=RULE_METRICS[metric];if(!def){toast("Choose a supported metric.");return;}
    state.watchRules.unshift({id:crypto.randomUUID?crypto.randomUUID():String(Date.now()),metric,operator,threshold,createdAt:new Date().toISOString()});
    saveRules();renderAll();toast("Watch rule saved in this browser.");
  }
  document.addEventListener("click",onClick);
  document.addEventListener("submit",onSubmit);
  $("#globalSearch").addEventListener("input",e=>{state.query=e.target.value;filterCurrentView();});
  $("#refreshButton").addEventListener("click",()=>refreshData());
  $("#dismissNotice").addEventListener("click",()=>$("#statusNotice").classList.add("hidden"));
  document.addEventListener("keydown",e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();$("#globalSearch").focus();}if(e.key==="Escape"){$("#globalSearch").blur();}});
  refreshData();
  setInterval(()=>refreshData(true),120000);
})();