function parseCSV(text) {
  if (typeof text !== "string") throw new TypeError("CSV content must be text.");
  if (text.length > 5 * 1024 * 1024) throw new Error("CSV files are limited to 5 MB in this beta.");
  if (text.includes("\0")) throw new Error("The CSV contains a null byte. Export it as plain UTF-8 CSV and try again.");

  const rows = [];
  const lineNumbers = [];
  let row = [];
  let field = "";
  let quoted = false;
  let afterQuote = false;
  let physicalLine = 1;
  let rowStartLine = 1;

  const finishField = () => {
    row.push(field);
    field = "";
    afterQuote = false;
  };
  const finishRow = () => {
    finishField();
    rows.push(row);
    lineNumbers.push(rowStartLine);
    row = [];
    physicalLine++;
    rowStartLine = physicalLine;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else if (c === "\r" || c === "\n") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        field += "\n";
        physicalLine++;
      } else {
        field += c;
      }
      continue;
    }

    if (afterQuote) {
      if (c === ",") {
        finishField();
      } else if (c === "\r" || c === "\n") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        finishRow();
      } else if (c === " " || c === "\t") {
        // Permit harmless horizontal whitespace between a closing quote and delimiter.
      } else {
        throw new Error("The CSV contains characters after a closing quote. Put the entire field inside double quotes.");
      }
      continue;
    }

    if (c === '"') {
      if (field.length !== 0) {
        throw new Error("The CSV contains a quote inside an unquoted field. Put the entire field inside double quotes.");
      }
      quoted = true;
    } else if (c === ",") {
      finishField();
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      finishRow();
    } else {
      field += c;
    }
  }

  if (quoted) throw new Error("The CSV contains an unclosed quote.");
  if (field.length || row.length || afterQuote) {
    finishField();
    rows.push(row);
    lineNumbers.push(rowStartLine);
  }

  const headers = (rows.shift() || []).map((header, index) =>
    (index === 0 ? header.replace(/^\uFEFF/, "") : header).trim().toLowerCase()
  );
  if (!headers.length || headers.some(header => !header)) {
    throw new Error("CSV header row is missing or contains an empty column name.");
  }
  if (headers.length > 64) throw new Error("CSV files may contain no more than 64 columns.");
  if (new Set(headers).size !== headers.length) {
    throw new Error("CSV contains duplicate column names. Keep each header unique.");
  }

  const dataLineNumbers = lineNumbers.slice(1);
  const records = [];
  const recordLineNumbers = [];
  rows.forEach((row, index) => {
    if (!row.some(value => String(value).trim() !== "")) return;
    const line = dataLineNumbers[index] ?? index + 2;
    if (row.length > headers.length) {
      throw new Error("CSV row " + line + " contains more values than the header.");
    }
    const item = Object.create(null);
    headers.forEach((header, column) => {
      item[header] = String(row[column] ?? "").trim();
    });
    records.push(item);
    recordLineNumbers.push(line);
  });
  Object.defineProperty(records, "headers", { value: headers, enumerable: false });
  Object.defineProperty(records, "lineNumbers", { value: recordLineNumbers, enumerable: false });
  return records;
}
function val(row,...keys) { for(const key of keys){if(row[key]!==undefined&&row[key]!=="")return row[key];} return ""; }
function validDate(s) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d=new Date(s+"T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0,10)===s;
}
async function sha256(value) {
  const bytes=new TextEncoder().encode(value);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
}
function quantile(values, fraction) {
  if (!values.length) return 0;
  const position=(values.length-1)*fraction;
  const lower=Math.floor(position), upper=Math.ceil(position);
  if(lower===upper) return values[lower];
  return values[lower]+(values[upper]-values[lower])*(position-lower);
}
export function parseCsvText(text) { return parseCSV(text); }

export async function prepareCsvImport(csvText,dataset,{metrics=[],organization,workspace}={}) {
  const rawRows=parseCSV(csvText);
  if(!rawRows.length) throw new Error("The CSV has no data rows.");
  if(rawRows.length>2000) throw new Error("This beta supports up to 2,000 rows per import.");
  if(!dataset?.dataset_id||!organization?.org_id||!workspace?.workspace_id) throw new Error("Select a valid dataset and workspace.");
  const metricKeys=new Set(metrics.map(m=>m.metric_key));
  const knownColumns=new Set(["platform","platform_name","entity_type","entity_name","brand","creator","topic","entity_key","topic_key","metric_key","metric_value","value","metric_unit","unit","period_start","date","period_end","observed_at","sample_size","data_scope","scope","source_reference","collection_method","source_record_number","source_permitted_uses_note"]);
  const unknownColumns=(rawRows.headers||[]).filter(header=>!knownColumns.has(header));
  const rawContentColumns=unknownColumns.filter(header=>/(caption|comment|post.?text|raw.?text|message|password|access.?token|email)/i.test(header));
  const entityTypes=new Set(["brand","product","creator","topic","campaign","content_group","audience_segment","other"]);
  const prepared=[],errors=[],seenFingerprints=new Set(),reviewRows=[],rejectedRows=[],metadataRows=[];
  let duplicateRowsInFile=0,missingSourceReference=0,missingSampleSize=0,defaultedObservedAt=0;
  let longReportingPeriods=0,futureReportingPeriods=0,observationBeforePeriod=0,observationAfterPeriod=0,syntheticDemoRows=0;
  const today=new Date().toISOString().slice(0,10);
  for(let i=0;i<rawRows.length;i++){
    const row=rawRows[i],line=rawRows.lineNumbers?.[i]??i+2;
    const platform=val(row,"platform","platform_name").toLowerCase();
    const entityType=(val(row,"entity_type")||"other").toLowerCase();
    const entityName=val(row,"entity_name","brand","creator","topic");
    const metricKey=val(row,"metric_key");
    const metricRaw=val(row,"metric_value","value");
    const metricValue=metricRaw===""?Number.NaN:Number(metricRaw);
    const metricUnit=val(row,"metric_unit","unit");
    const start=val(row,"period_start","date"),end=val(row,"period_end","date");
    const rawDataScope=val(row,"data_scope","scope");
    const sourceReference=val(row,"source_reference");
    const sourceCollectionMethod=val(row,"collection_method");
    const sourceRecordNumberRaw=val(row,"source_record_number");
    const sourcePermittedUsesNote=val(row,"source_permitted_uses_note");
    const sourceRecordNumber=sourceRecordNumberRaw?Number(sourceRecordNumberRaw):null;
    const isSyntheticDemo=rawDataScope.toLowerCase()==="synthetic_demo_only"
      || /^SYNTHETIC-DEMO-NOT-REAL/i.test(sourceReference);
    const dataScope=isSyntheticDemo?"synthetic_demo_only":rawDataScope.toLowerCase();
    const problems=[],problemFields=[];
    if(!platform){problems.push("platform is required");problemFields.push("platform");}
    if(!entityName){problems.push("entity_name is required");problemFields.push("entity_name");}
    if(!entityTypes.has(entityType)){problems.push("entity_type must be a supported value");problemFields.push("entity_type");}
    if(!metricKeys.has(metricKey)){problems.push("metric_key must match a known workspace definition");problemFields.push("metric_key");}
    if(!Number.isFinite(metricValue)){problems.push("metric_value must be numeric");problemFields.push("metric_value");}
    if(!metricUnit){problems.push("metric_unit is required");problemFields.push("metric_unit");}
    if(!validDate(start)){problems.push("period_start must be a real YYYY-MM-DD date");problemFields.push("period_start");}
    if(!validDate(end)){problems.push("period_end must be a real YYYY-MM-DD date");problemFields.push("period_end");}
    if(validDate(start)&&validDate(end)&&end<start){problems.push("period_end cannot precede period_start");problemFields.push("period_start","period_end");}
    if(!dataScope){problems.push("data_scope is required");problemFields.push("data_scope");}
    if(entityName.length>180){problems.push("entity_name must be 180 characters or fewer");problemFields.push("entity_name");}
    if(metricUnit.length>48){problems.push("metric_unit must be 48 characters or fewer");problemFields.push("metric_unit");}
    if(dataScope.length>220){problems.push("data_scope must be 220 characters or fewer");problemFields.push("data_scope");}
    if(sourceReference.length>500){problems.push("source_reference must be 500 characters or fewer");problemFields.push("source_reference");}
    if(sourceCollectionMethod.length>120){problems.push("collection_method must be 120 characters or fewer");problemFields.push("collection_method");}
    if(sourcePermittedUsesNote.length>500){problems.push("source_permitted_uses_note must be 500 characters or fewer");problemFields.push("source_permitted_uses_note");}
    if(sourceRecordNumberRaw&&(!Number.isSafeInteger(sourceRecordNumber)||sourceRecordNumber<2)){problems.push("source_record_number must be a positive safe row number");problemFields.push("source_record_number");}
    const metricDefinition=metrics.find(m=>m.metric_key===metricKey);
    if(metricDefinition?.unit_family==="count"&&(!Number.isSafeInteger(metricValue)||metricValue<0)){problems.push("metric_value must be a non-negative whole number for this metric");problemFields.push("metric_value");}
    if(metricDefinition?.unit_family==="ratio"&&metricValue<0){problems.push("metric_value must be non-negative for this metric");problemFields.push("metric_value");}
    if(problems.length){errors.push("Row "+line+": "+problems.join("; "));rejectedRows.push({rowIndex:i,line,row,fields:Array.from(new Set(problemFields)),problems});continue;}
    const observed=val(row,"observed_at")||end+"T23:59:59Z";
    const observedDate=new Date(observed);
    if(Number.isNaN(observedDate.getTime())){const problems=["observed_at must be a valid date-time"];errors.push("Row "+line+": "+problems.join("; "));rejectedRows.push({rowIndex:i,line,row,fields:["observed_at"],problems});continue;}
    const sampleRaw=val(row,"sample_size"),sample=sampleRaw?Number(sampleRaw):null;
    if(sample!==null&&(!Number.isSafeInteger(sample)||sample<1)){const problems=["sample_size must be a positive safe whole number"];errors.push("Row "+line+": "+problems.join("; "));rejectedRows.push({rowIndex:i,line,row,fields:["sample_size"],problems});continue;}
    if(isSyntheticDemo)syntheticDemoRows++;
    const metadataFields=[],metadataProblems=[];
    if(!val(row,"source_reference")){missingSourceReference++;metadataFields.push("source_reference");metadataProblems.push("source_reference is missing");}
    if(sample===null){missingSampleSize++;metadataFields.push("sample_size");metadataProblems.push("sample_size is missing");}
    if(metadataFields.length)metadataRows.push({rowIndex:i,line,row,fields:metadataFields,problems:metadataProblems});
    if(!val(row,"observed_at"))defaultedObservedAt++;
    const periodDays=(Date.parse(end+"T00:00:00Z")-Date.parse(start+"T00:00:00Z"))/86400000;
    if(periodDays>366)longReportingPeriods++;
    if(end>today)futureReportingPeriods++;
    const observedDay=observedDate.toISOString().slice(0,10);
    if(observedDay<start)observationBeforePeriod++;
    if(observedDay>end)observationAfterPeriod++;
    const normalized={
      org_id:organization.org_id,workspace_id:workspace.workspace_id,dataset_id:dataset.dataset_id,
      client_id:dataset.client_id||null,import_id:null,source_connection_id:null,
      platform,entity_type:entityType,entity_key:val(row,"entity_key")||null,
      entity_name:entityName,topic_key:val(row,"topic_key")||null,
      metric_key:metricKey,metric_value:metricValue,metric_unit:metricUnit,
      period_start:start,period_end:end,observed_at:observedDate.toISOString(),
      sample_size:sample,data_scope:dataScope,collection_method:sourceCollectionMethod||"customer_upload",
      coverage_note:sourceCollectionMethod
        ?"Customer-supplied aggregate metric; declared collection method is preserved from the source handoff but is not independently verified."
        :"Customer-supplied aggregate metric; source coverage is not independently verified.",
      quality_score:null,rights_status:"customer_owned",permitted_uses:["workspace_analysis"],
      license_reference:null,source_reference:sourceReference||null,
      raw_content_retained:false,expires_at:null,
      dimensions:{},quality_flags:{
        origin:"customer_upload",source_claims_unverified:true,
        ...(sourceCollectionMethod?{source_collection_method_user_supplied:true}:{}),
        ...(sourceRecordNumber?{source_record_number:sourceRecordNumber}:{}),
        ...(sourcePermittedUsesNote?{source_permitted_uses_note:sourcePermittedUsesNote}: {})
      }
    };
    normalized.record_fingerprint=await sha256(JSON.stringify(normalized));
    if(seenFingerprints.has(normalized.record_fingerprint)){duplicateRowsInFile++;continue;}
    seenFingerprints.add(normalized.record_fingerprint);
    prepared.push(normalized);
    reviewRows.push({line,record:normalized});
  }
  const byGroup=new Map();
  for(const item of reviewRows){
    const r=item.record,key=[r.platform,r.metric_key,r.metric_unit,r.data_scope,r.collection_method].join("|");
    if(!byGroup.has(key))byGroup.set(key,[]);
    byGroup.get(key).push({line:item.line,value:r.metric_value});
  }
  const outlierLines=new Set();
  for(const group of byGroup.values()){
    if(group.length<8)continue;
    const values=group.map(item=>item.value).sort((a,b)=>a-b);
    const q1=quantile(values,.25),q3=quantile(values,.75),spread=q3-q1;
    if(spread<=0)continue;
    const lower=q1-1.5*spread,upper=q3+1.5*spread;
    for(const item of group)if(item.value<lower||item.value>upper)outlierLines.add(item.line);
  }
  const alerts=[];
  const add=(severity,title,detail)=>alerts.push({severity,title,detail});
  if(unknownColumns.length)add("info","Unrecognized columns will be ignored",unknownColumns.length+" column(s) are not part of the import schema: "+unknownColumns.join(", ")+". Their values are not sent to the database.");
  if(rawContentColumns.length)add("review","The file contains non-metric content columns",rawContentColumns.join(", ")+" will be ignored. Remove raw post text, captions, comments, credentials or personal information from the source file before sharing it.");
  if(syntheticDemoRows)add("review","Synthetic demonstration rows detected",syntheticDemoRows+" rows are explicitly marked as fabricated demo data. Use them only for workflow testing, never as client results or real performance evidence.");
  if(duplicateRowsInFile)add("info","Repeated rows inside this file",duplicateRowsInFile+" repeated rows will be skipped.");
  if(missingSourceReference)add("review","Source references are missing",missingSourceReference+" valid rows have no source reference. Add export references where available.");
  if(missingSampleSize)add("review","Sample-size context is missing",missingSampleSize+" valid rows have no sample_size. Their representativeness cannot be assessed from the import.");
  if(defaultedObservedAt)add("info","Observation timestamps will be defaulted",defaultedObservedAt+" valid rows omit observed_at and will use the end of their reporting period.");
  if(longReportingPeriods)add("review","Long reporting periods detected",longReportingPeriods+" valid rows span more than 366 days. Confirm this is intentional.");
  if(futureReportingPeriods)add("review","Future reporting periods detected",futureReportingPeriods+" valid rows end after today's date. Check the selected reporting window.");
  if(observationBeforePeriod)add("review","Observation timestamps precede their period",observationBeforePeriod+" valid rows have observed_at earlier than period_start.");
  if(observationAfterPeriod)add("review","Observation timestamps follow their period",observationAfterPeriod+" valid rows have observed_at later than period_end. Confirm the export timestamp has not been entered as the observation timestamp.");
  if(outlierLines.size)add("review","Potential numeric outliers detected",outlierLines.size+" rows fall outside a 1.5 x IQR range within a comparable metric group of at least eight rows. This is a review hint, not an automatic rejection.");
  if(errors.length)add("hold","Rows will be rejected",errors.length+" rows fail the required schema or value checks. The remaining valid rows can still be imported after review.");
  return {
    rawRows,prepared,errors,duplicateRowsInFile,rejectedRows,metadataRows,
    stats:{totalRows:rawRows.length,validUniqueRows:prepared.length,duplicateRowsInFile,rejectedRows:errors.length,
      missingSourceReference,missingSampleSize,defaultedObservedAt,longReportingPeriods,futureReportingPeriods,
      observationBeforePeriod,observationAfterPeriod,potentialOutliers:outlierLines.size,syntheticDemoRows,unknownColumns,rawContentColumns,alerts,
      previewRows:reviewRows.slice(0,8).map(({line,record})=>({line,platform:record.platform,entity:record.entity_name,metric:record.metric_key,value:record.metric_value,unit:record.metric_unit,period:record.period_start+" to "+record.period_end,source:record.source_reference||"Not supplied"}))}
  };
}
