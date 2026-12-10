export const IMPORT_V2_STAGES = [
  "queued",
  "planned",
  "people_resolved",
  "people_synced",
  "property_resolved",
  "property_synced",
  "ownerships_synced",
  "verified",
  "activity_synced",
  "completed",
] as const;

export type ImportV2Stage = (typeof IMPORT_V2_STAGES)[number];
export type ImportV2TerminalState = "completed" | "quarantined" | "paused";

export type SourceContact = {
  phones: string[];
  emails: string[];
};

export type SourceOwner = {
  sourcePersonId: string;
  taxCode: string;
  fullName: string;
  birthDate: string | null;
  birthPlace: string | null;
  birthProvince: string | null;
  rightType: string;
  sharePercentage: number | null;
  /** Original SISTER ownership rows before consolidating the same fiscal identity. */
  ownershipParts?: Array<{ rightType: string; shareOriginal: string }>;
  contacts: SourceContact;
  /** Set only for explicitly authorised production test records. */
  privateNotes?: string | null;
};

export type CadastralIdentity = {
  urbanSection: string | null;
  sheet: string;
  parcel: string;
  parcelDenomination: string | null;
  subaltern: string;
  income: number | null;
};

export type SourceProperty = {
  sourcePropertyId: string;
  jobId: string;
  municipality: string;
  fullAddress: string;
  cadastral: CadastralIdentity;
  category: string;
  propertyClass: string | null;
  consistency: string | null;
  /** Evidence persisted by SISTER acquisition even though companies are not imported. */
  hasBusinessOwners?: boolean;
  activity: {
    enabled: boolean;
    description: string | null;
    contactMode: "Telefonata" | "Contatto diretto";
    status: "Da eseguire" | "Eseguito";
  };
  owners: SourceOwner[];
  /** Invalid persisted relationships must quarantine the whole property before any CRM write. */
  acquisitionError?: string;
  /** Set only for explicitly authorised production test records. */
  cadastralNotes?: string | null;
};

export type CrmPersonSnapshot = {
  privateNotes?: string | null;
  id: string;
  taxCode: string;
  fullName: string;
  firstName?: string | null;
  lastName?: string | null;
  birthDate: string | null;
  birthPlace: string | null;
  birthProvince: string | null;
  phones: string[];
  emails: string[];
};

export type CrmPropertySummary = {
  recordKind?: import('./record-protection.js').CrmRecordKind;
  id: string;
  displayName: string;
  fullAddress: string | null;
  /** Tecnocloud non include sempre la lettera del civico nell'indirizzo sintetico. */
  civicLetter?: string | null;
  cadastral: CadastralIdentity | null;
  /** True/false when the property banner exposes the registry-import marker. */
  importedFromRegistry?: boolean;
};

export type CrmOwnershipSnapshot = {
  linkId: string;
  personId: string;
  taxCode: string | null;
  sharePercentage: number | null;
  rightType: string | null;
  role?: string | null;
};

export type CrmPropertySnapshot = CrmPropertySummary & {
  owners: CrmOwnershipSnapshot[];
  cadastralNotes?: string;
};

export type PersonResolution = {
  sourcePersonId: string;
  taxCode: string;
  matches: CrmPersonSnapshot[];
};

export type SyncedPerson = {
  sourcePersonId: string;
  taxCode: string;
  crmPersonId: string;
  mergePerformed: boolean;
};

export type PropertyResolution =
  | { kind: "create"; propertyId: null; evidence: Record<string, unknown> }
  | { kind: "exact" | "address_update" | "cadastral_update"; propertyId: string; evidence: Record<string, unknown> };

export type ImportV2Plan = {
  version: 2;
  fingerprint: string;
  source: SourceProperty;
};

export type CrmActivitySnapshot={id:string;propertyId:string|null;clientId:string|null;description:string;status:string;activityDate:string|null;createdAt:string|null};
export type CrmActivityHistory={records:CrmActivitySnapshot[];propertyComplete:boolean;clientComplete:boolean;checkedAt:string;issues?:{scope:'property'|'client';taskId?:string;missing:string[]}[]};
export type ActivityEvidence={
  operationId?:string;activityId:string|null;outcome:'created'|'existing'|'covered'|'disabled';
  descriptionVerified?:boolean;statusVerified?:boolean;expectedStatus?:'Da eseguire'|'Eseguito';
  propertyId?:string;clientId?:string;activityDay?:string;checkedAt?:string;
  coverage?:{kind:'property_month'|'client_day';propertyId:string;clientId:string|null;activityDay:string;status:'Da eseguire'|'Eseguito';targetPropertyId:string;targetClientId:string;checkedAt:string};
};

export type CadastralOwnerNoteRows = { rows: Array<{ key?: string; main: string; extra: string[] }> };
export type CadastralOwnerNoteBlock = string | CadastralOwnerNoteRows;

export type ImportV2Checkpoint = {
  cadastralOwnerNotes?: { primaryTaxCode: string; block: string; compactBlock?: CadastralOwnerNoteRows; omitted?: number; includedOwnerKeys?: string[] };
  /** Durable activity boundary: historical Tasks are not proof of this import. */
  activityWrite?: { operationId: string; preparedAt: string; submittedAt: string | null; baselineIds: string[]; legacyUncertain?: boolean;
    clientId?:string;clientTaxCode?:string;activityDay?:string;savedActivityId?:string;saveAcknowledgedAt?:string;sharedClaim?:boolean };
  ownershipReplacement?: { before: CrmOwnershipSnapshot; afterPersonId: string };
  itemId: string;
  jobId: string;
  propertyId: string;
  stage: ImportV2Stage;
  plan: ImportV2Plan | null;
  people: PersonResolution[];
  syncedPeople: SyncedPerson[];
  /** CRM people already reread and verified before ownership writes. */
  ownershipVerifiedPersonIds?: string[];
  propertyResolution: PropertyResolution | null;
  crmPropertyId: string | null;
  /** Evidence returned only after the Cloud activity write/read cycle. */
  activityEvidence?: ActivityEvidence | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: ImportV2Failure | null;
  updatedAt: string;
};

export type ImportV2FailureKind =
  | "invalid_source"
  | "ambiguous_identity"
  | "transient_portal"
  | "cloud_unavailable"
  | "operator_pause"
  | "global_session"
  | "global_portal"
  | "verification_failed"
  | "unsupported_case";

export type ImportV2Failure = {
  kind: ImportV2FailureKind;
  message: string;
  retryable: boolean;
  global: boolean;
  stage: ImportV2Stage;
  details: Record<string, unknown>;
  occurredAt: string;
};

export type ImportV2Outcome = {
  itemId: string;
  propertyId: string;
  crmPropertyId: string | null;
  syncedPeople: SyncedPerson[];
  state: ImportV2TerminalState;
  stage: ImportV2Stage;
  failure: ImportV2Failure | null;
};
