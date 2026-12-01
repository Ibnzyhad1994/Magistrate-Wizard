/**
 * Fictional fixtures for the mocked specs: one invented magistrate, one
 * invented court and district, and a handful of invented records. No name,
 * case number or citation here belongs to a real person, court or case.
 */
export type Row = Record<string, unknown>;

export const USER_ID = "00000000-0000-4000-8000-000000000001";
export const OTHER_USER_ID = "00000000-0000-4000-8000-000000000002";
export const COURT_ID = "00000000-0000-4000-8000-0000000000c1";
export const DISTRICT_ID = "00000000-0000-4000-8000-0000000000d1";
export const ACTIVE_MATTER_ID = "00000000-0000-4000-8000-0000000000f1";
export const DISMISSED_MATTER_ID = "00000000-0000-4000-8000-0000000000f2";
export const DRAFT_JUDGMENT_ID = "00000000-0000-4000-8000-0000000000a1";
export const FINAL_JUDGMENT_ID = "00000000-0000-4000-8000-0000000000a2";

const NOW = "2026-09-23T09:00:00.000Z";

const base64Url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
// Ten years out: the specs never depend on the wall clock for a live session.
const EXPIRES_AT = Math.floor(Date.UTC(2036, 0, 1) / 1000);
const ACCESS_TOKEN = [
  base64Url({ alg: "HS256", typ: "JWT" }),
  base64Url({
    sub: USER_ID,
    role: "authenticated",
    aud: "authenticated",
    exp: EXPIRES_AT,
    email: "a.fictional@example.test",
  }),
  "mock-signature",
].join(".");

export type MockRole = "magistrate" | "admin" | "clerk";

export function profile(role: MockRole = "magistrate"): Row {
  return {
    id: USER_ID,
    email: "a.fictional@example.test",
    full_name: "Magistrate A. Fictional",
    role,
    is_active: true,
    avatar_url: null,
    court_id: COURT_ID,
    court_name: "Riverside Magistrates' Court",
    jurisdiction: "Fictional District",
    created_at: NOW,
    updated_at: NOW,
  };
}

export const SESSION = {
  access_token: ACCESS_TOKEN,
  token_type: "bearer",
  expires_in: 86_400,
  expires_at: EXPIRES_AT,
  refresh_token: "mock-refresh-token",
  user: {
    id: USER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: "a.fictional@example.test",
    app_metadata: { provider: "email" },
    user_metadata: {},
    created_at: NOW,
  },
};

const DISTRICT = { id: DISTRICT_ID, name: "Fictional District" };
const COURT: Row = {
  id: COURT_ID,
  name: "Riverside Magistrates' Court",
  jurisdiction: "Fictional District",
  is_active: true,
  district_id: DISTRICT_ID,
  magisterial_districts: DISTRICT,
};

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

function judgment(id: string, title: string, caseNumber: string, status: "draft" | "final"): Row {
  return {
    id,
    title,
    case_number: caseNumber,
    citation: null,
    court_name: COURT.name,
    judgment_date: "2026-09-01",
    status,
    is_discoverable: false,
    owner_id: USER_ID,
    category_id: null,
    legal_case_categories: null,
    finalized_at: status === "final" ? NOW : null,
    finalized_by: status === "final" ? USER_ID : null,
    created_at: NOW,
    updated_at: NOW,
    content: {
      type: "doc",
      content: [
        paragraph(
          "The defendant, a fictional person, is charged with an invented summary offence.",
        ),
        paragraph(
          "Having heard both fictional witnesses, the court finds the facts set out below.",
        ),
      ],
    },
    content_text: "The defendant, a fictional person, is charged with an invented summary offence.",
  };
}

function matter(
  id: string,
  title: string,
  caseNumber: string,
  status: "active" | "dismissed",
): Row {
  const closed = status !== "active";
  return {
    id,
    matter_title: title,
    case_number: caseNumber,
    status,
    outcome: closed ? status : null,
    outcome_status: closed ? "complete" : null,
    outcome_adjourned: false,
    court_id: COURT_ID,
    district_id: DISTRICT_ID,
    courts: { id: COURT_ID, name: COURT.name, jurisdiction: COURT.jurisdiction },
    magisterial_districts: DISTRICT,
    category_id: null,
    category_other: null,
    charge_or_issue: "An invented summary offence",
    cover_image_path: null,
    created_at: NOW,
    created_by: USER_ID,
    updated_at: NOW,
    last_updated_by: USER_ID,
    deleted_at: null,
    deleted_by: null,
    brought_forward_at: null,
    brought_forward_from: null,
    workflow_protocol: "criminal_trial",
    procedure_stage: "arraignment",
    appeal_status: "not_started",
    arraignment_status: "not_started",
    civil_trial_held: "not_started",
    custody_status: "not_started",
    disclosure_status: "not_started",
    information_sworn_status: "not_started",
    judgment_status: "not_started",
    paper_committal_status: "not_started",
    returns_of_summons: "not_started",
    ruling_status: "not_started",
    sentence_status: "not_started",
    summons_served: "not_started",
    trial_status: "not_started",
    decision_amount: null,
    decision_granted: null,
    orders_summary: null,
    stage_adjournments: [],
  };
}

function caseLaw(index: number, caseName: string, citation: string, ownerId: string | null): Row {
  return {
    id: `00000000-0000-4000-8000-000000000b${String(index).padStart(2, "0")}`,
    case_name: caseName,
    citation,
    court: ownerId ? "Fictional Magistrates' Court" : "Fictional Court of Appeal",
    jurisdiction: "Fictional District",
    decided_date: "2024-03-01",
    is_discoverable: false,
    owner_id: ownerId,
    review_status: "published",
    created_at: NOW,
    updated_at: NOW,
    category_id: null,
    legal_case_categories: null,
    summary: "An invented holding on an invented point of procedure.",
  };
}

/** Rows per PostgREST table. A table that is not listed answers `[]`. */
export function defaultTables(role: MockRole = "magistrate"): Record<string, Row[]> {
  return {
    profiles: [profile(role)],
    courts: [COURT],
    magistrate_courts: [{ court_id: COURT_ID, courts: COURT, started_at: NOW, ended_at: null }],
    docket_matters: [
      matter(ACTIVE_MATTER_ID, "Police v. J. Fictional", "RMC-CR-2026-0042", "active"),
      matter(DISMISSED_MATTER_ID, "Police v. K. Invented", "RMC-CR-2026-0043", "dismissed"),
    ],
    judgments: [
      judgment(DRAFT_JUDGMENT_ID, "Police v. A. Example", "RMC-CR-2026-0001", "draft"),
      judgment(FINAL_JUDGMENT_ID, "Police v. L. Example", "RMC-CR-2026-0031", "final"),
    ],
    case_law: [
      caseLaw(1, "The State v. Fictional Appellant", "[2019] FCA 12", null),
      caseLaw(2, "Invented Holdings Ltd v. Example Transport Co.", "[2021] FHC 88", null),
      caseLaw(3, "Notreal v. Madeup", "[2024] FMC 17", USER_ID),
    ],
  };
}

/** A board row as `list_docket_matters` returns it: the matter plus its computed columns. */
function boardRow(row: Row, nextAppearance: string | null): Row {
  return {
    ...row,
    court_name: COURT.name,
    category_name: null,
    can_edit: true,
    next_appearance: nextAppearance,
    headline: null,
    rank: 0,
    has_judgment_document: false,
    has_ruling_document: false,
    appearance_status: null,
    appearance_stage: null,
    appearance_outcome: null,
  };
}

/**
 * Bodies per RPC. Scalar and boolean RPCs get a typed answer, because the
 * catch-all `[]` is truthy and would pass for `true` while meaning nothing.
 */
export function defaultRpc(): Record<string, unknown> {
  const tables = defaultTables();
  const [active, dismissed] = tables.docket_matters as Row[];
  return {
    list_docket_matters: [boardRow(active as Row, "2026-12-03"), boardRow(dismissed as Row, null)],
    can_edit_docket_matter: true,
    has_docket_matter_authority: true,
    my_court_id: COURT_ID,
  };
}
