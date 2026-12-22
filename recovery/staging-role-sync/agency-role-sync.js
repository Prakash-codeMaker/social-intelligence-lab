const SOURCE_ORIGIN = "https://social-intelligence-rdszxsxp7-im-prakashs-projects.vercel.app";

(async () => {
  try {
    const response = await fetch(SOURCE_ORIGIN + "/agency.js", { cache: "no-store", mode: "cors" });
    if (!response.ok) throw new Error("Agency Desk source returned HTTP " + response.status + ".");
    let source = await response.text();

    const oldBlock = `  state.membershipRoles=[orgRole,workspaceRole].filter(Boolean);
  state.reviewerRole=["owner","admin"].includes(orgRole)?orgRole:(workspaceRole||orgRole||"member");
  state.canReviewClaims=["owner","admin"].includes(orgRole)||
    ["workspace_admin","analyst","editor"].includes(workspaceRole)||
    (!workspaceRole&&orgRole==="analyst");
  state.canAuthorizePublication=["owner","admin"].includes(orgRole)||workspaceRole==="workspace_admin";
`;

    const newBlock = `  state.membershipRoles=[orgRole,workspaceRole].filter(Boolean);
  state.reviewerRole=["owner","admin"].includes(orgRole)?orgRole:(workspaceRole||orgRole||"member");
  // Ask the database for the effective permission; fail closed if it cannot be verified.
  let databaseCanReview=false, databaseCanAuthorizePublication=false;
  try {
    const [reviewPermission,publicationPermission]=await Promise.all([
      neon.rpc("can_edit_workspace",{p_org_id:state.organization.org_id,p_workspace_id:state.workspace.workspace_id}),
      neon.rpc("can_manage_workspace",{p_org_id:state.organization.org_id,p_workspace_id:state.workspace.workspace_id})
    ]);
    if(reviewPermission?.error)throw reviewPermission.error;
    if(publicationPermission?.error)throw publicationPermission.error;
    databaseCanReview=reviewPermission?.data===true;
    databaseCanAuthorizePublication=publicationPermission?.data===true;
  } catch(permissionError) {
    console.error("Could not verify workspace permissions; review and publication actions are disabled.",permissionError);
  }
  state.canReviewClaims=databaseCanReview;
  state.canAuthorizePublication=databaseCanAuthorizePublication;
`;

    if (!source.includes(oldBlock)) throw new Error("The expected v1.6.3 permission block was not found; refusing to load an unpatched build.");
    source = source.replace(oldBlock, newBlock);

    const sourceReplacements = [
      [
        '  const publicationEligible=workflowStatus==="ANALYST REVIEW"&&claimSummaries.every(item=>item.consensus);',
        '  const publicationEligible=workflowStatus==="ANALYST REVIEW"&&latestClaims.length>0&&claimSummaries.every(item=>item.consensus);'
      ],
      [
        'A report is eligible only when the research engine reports ANALYST REVIEW with eligible series (not HOLD, REVIEW REQUIRED or NO ELIGIBLE SERIES), each claim has two distinct current approvals, and no reviewer has an outstanding objection.',
        'A report is eligible only when the research engine reports ANALYST REVIEW with eligible series, at least one reviewable claim exists, each claim has two distinct current approvals, and no reviewer has an outstanding objection.'
      ],
      [
        'Role checks here are application-level controls and should be backed by database/server authorization policies before production use.',
        'Workspace-specific audit reads, report-version writes and two-reviewer publication consensus are also enforced by database row-level security.'
      ],
      [
        '  else toast("Report downloaded, but its private version-history entry could not be saved. Try again after checking your workspace connection.",true);',
        '  else if(state.canReviewClaims)toast("Report downloaded, but its private version-history entry could not be saved. Check your workspace connection and retry.",true);\n  else toast("Report downloaded. Your current workspace role can view reports, but only authorized editors and administrators can save report-version history.",false);'
      ]
    ];
    for (const [from, to] of sourceReplacements) {
      if (!source.includes(from)) throw new Error("Expected source section was not found; refusing a partial permission update.");
      source = source.replace(from, to);
    }

    const importRewrites = [
      ['from "./report-insights.js"', 'from "' + SOURCE_ORIGIN + '/report-insights.js"'],
      ['from "./csv-preflight.js"', 'from "' + SOURCE_ORIGIN + '/csv-preflight.js"']
    ];
    for (const [from, to] of importRewrites) {
      if (!source.includes(from)) throw new Error("Required source import was not found: " + from);
      source = source.replace(from, to);
    }

    const moduleUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    try {
      await import(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
  } catch (error) {
    console.error("Agency Desk could not start with verified role permissions:", error);
    const toast = document.getElementById("agencyToast");
    if (toast) {
      toast.textContent = "Agency Desk could not load safely. Refresh and try again.";
      toast.classList.add("show", "error");
    }
  }
})();
