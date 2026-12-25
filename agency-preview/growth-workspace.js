(() => {
  "use strict";
  const STORAGE_KEY = "sil.growth-decision-plan.v1";
  const form = document.getElementById("growthForm");
  const $ = (id) => document.getElementById(id);
  const fields = ["client","objective","metric","unit","baseline","target","periodStart","periodEnd","source","evidencePeriod","observation","interpretation","limitations","action","hypothesis","owner","actionStatus","dueDate","reviewDate","actual","measuredAt","confounders","outcomeNotes"];
  const labels = {
    increase_qualified_leads:"Increase qualified leads",
    improve_conversion:"Improve conversion rate",
    increase_orders:"Increase orders or purchases",
    reduce_acquisition_cost:"Reduce acquisition cost",
    improve_retention:"Improve customer retention",
    improve_discovery:"Improve relevant brand discovery",
    other:"Other / exploratory"
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    }[ch]));
  }
  function getData() {
    const data = {};
    for (const name of fields) data[name] = form.elements.namedItem(name)?.value ?? "";
    return {
      schema:"sil/growth-decision-plan/0.1",
      savedAt:new Date().toISOString(),
      storageBoundary:"This record was prepared in the browser-only SIL Growth Decision Workspace prototype. It is not an authenticated SIL account record.",
      fields:data
    };
  }
  function setData(record) {
    const values = record?.fields;
    if (!values || typeof values !== "object") return;
    for (const name of fields) {
      const element = form.elements.namedItem(name);
      if (element && typeof values[name] === "string") element.value = values[name];
    }
  }
  function readStored() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const record = JSON.parse(raw);
      if (record?.schema !== "sil/growth-decision-plan/0.1") return false;
      setData(record);
      return true;
    } catch {
      $("saveState").textContent = "Browser storage unavailable";
      return false;
    }
  }
  function save() {
    try {
      const record = getData();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
      $("saveState").textContent = "Saved in this browser";
      $("savedAt").textContent = "Saved " + new Date(record.savedAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
      return true;
    } catch {
      $("saveState").textContent = "Could not save in this browser";
      return false;
    }
  }
  function formatValue(value, unit) {
    if (value === "" || value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
    const n = Number(value);
    if (unit === "currency") return "₹" + n.toLocaleString("en-IN",{maximumFractionDigits:2});
    if (unit === "percent") return n.toLocaleString("en-IN",{maximumFractionDigits:2}) + "%";
    return n.toLocaleString("en-IN",{maximumFractionDigits:2});
  }
  function dateRange(start,end) {
    if (start && end) return start + " to " + end;
    if (start || end) return (start || "start not set") + " – " + (end || "end not set");
    return "Baseline period not set";
  }
  function completion(data) {
    const f=data.fields;
    return [
      Boolean(f.client.trim() && f.objective && f.metric.trim() && f.baseline !== ""),
      Boolean(f.source && f.observation.trim()),
      Boolean(f.action.trim() && f.hypothesis.trim() && f.owner.trim()),
      Boolean(f.actual !== "" && f.measuredAt)
    ].filter(Boolean).length;
  }
  function render() {
    const data=getData();
    const f=data.fields;
    $("previewClient").textContent=f.client.trim() || "Your client / brand";
    $("previewGoal").textContent=labels[f.objective] || "Define the business goal";
    $("previewMetric").textContent=f.metric.trim() || "Primary KPI";
    $("previewBaseline").textContent="Baseline " + formatValue(f.baseline,f.unit);
    $("previewTarget").textContent=f.target === "" ? "Target not set" : "Target " + formatValue(f.target,f.unit);
    $("previewEvidence").textContent=f.observation.trim()
      ? (f.source ? f.source + ": " : "") + f.observation.trim()
      : "No observation recorded yet.";
    $("previewAction").textContent=f.action.trim()
      ? f.action.trim() + (f.hypothesis.trim() ? " Hypothesis: " + f.hypothesis.trim() : "")
      : "No action planned yet.";
    $("previewOwner").textContent=[f.owner.trim(),f.dueDate ? "Due " + f.dueDate : "",f.reviewDate ? "Review " + f.reviewDate : ""].filter(Boolean).join(" · ") || "No owner or review date set.";
    $("previewOutcome").textContent=f.actual !== ""
      ? formatValue(f.actual,f.unit) + (f.measuredAt ? " on " + f.measuredAt : "") + (f.outcomeNotes.trim() ? " · " + f.outcomeNotes.trim() : "")
      : "Not measured yet.";
    const count=completion(data);
    $("completionText").textContent=count + " / 4";
    $("completionBar").style.width=(count*25)+"%";
    const baseline=Number(f.baseline);
    const actual=Number(f.actual);
    const canCompare=f.baseline !== "" && f.actual !== "" && Number.isFinite(baseline) && Number.isFinite(actual);
    const lowerBetter=["reduce_acquisition_cost"].includes(f.objective);
    const delta=canCompare ? actual-baseline : null;
    const percent=canCompare && baseline !== 0 ? (delta/Math.abs(baseline))*100 : null;
    let readout;
    if (!canCompare) {
      readout={label:"Outcome not recorded",detail:"Add an observed KPI value to calculate the descriptive change."};
    } else {
      const sign=delta>0?"+":delta<0?"−":"";
      const change=percent===null ? "Percentage change unavailable because the baseline is zero." : sign+Math.abs(percent).toFixed(1)+"% relative to baseline.";
      const relation=delta===0 ? "The KPI is unchanged." : (lowerBetter ? (delta<0?"The KPI moved in the desired direction.":"The KPI moved away from the desired direction.") : (delta>0?"The KPI moved in the desired direction.":"The KPI moved away from the desired direction."));
      let targetText="";
      if (f.target !== "" && Number.isFinite(Number(f.target))) {
        const reached=lowerBetter ? actual<=Number(f.target) : actual>=Number(f.target);
        targetText=reached ? " Target reached." : " Target not reached.";
      }
      const deltaLabel=f.unit==="percent" ? sign+Math.abs(delta).toLocaleString("en-IN",{maximumFractionDigits:2})+" percentage points" : sign+formatValue(Math.abs(delta),f.unit);
      readout={label:"Descriptive change: "+deltaLabel,detail:change+" "+relation+targetText};
    }
    $("outcomeReadout").innerHTML="<span>"+escapeHtml(readout.label)+"</span><strong>"+escapeHtml(readout.detail)+"</strong>";
    $("previewGuardrail").textContent=f.limitations.trim() || (f.confounders.trim() ? "Other factors recorded: "+f.confounders.trim() : "Keep the observation, interpretation and outcome separate. An apparent KPI movement is not automatically caused by the recommended action.");
  }
  function download() {
    const data=getData();
    const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const anchor=document.createElement("a");
    const slug=(data.fields.client || "client").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"") || "client";
    anchor.href=url;
    anchor.download="sil-growth-decision-"+slug+".json";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    $("saveState").textContent="Decision record exported";
  }

  form.addEventListener("input",()=>{render();save();});
  form.addEventListener("change",()=>{render();save();});
  $("exportButton").addEventListener("click",()=>{save();download();});
  $("printButton").addEventListener("click",()=>window.print());
  $("resetButton").addEventListener("click",()=>{
    if (!window.confirm("Clear this browser's saved Growth Decision Workspace plan? This cannot be undone.")) return;
    form.reset();
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    $("saveState").textContent="Local plan cleared";
    $("savedAt").textContent="Browser-only draft";
    render();
  });

  const restored = readStored();
  render();
  if (restored) $("saveState").textContent="Saved in this browser";
})();