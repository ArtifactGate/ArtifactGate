import type { Generated } from 'kysely';
// Portable column types: ids/timestamps/json = string (ISO-8601 for time), booleans = 0|1.
export type Bool = number;

export interface UsersTable { id: string; email: string; name: string; status: 'active' | 'deactivated'; is_instance_admin: Bool; can_create_tokens: Generated<Bool>; email_verified_at: Generated<string | null>; created_at: string; kind: Generated<'person' | 'service'>; service_entity_id: Generated<string | null>; service_locked: Generated<Bool> }
export interface EntitiesTable { id: string; slug: string; name: string; allow_external_sharing: Bool; allow_public_links: Generated<Bool>; watermark: Generated<Bool>; created_by: string | null; created_at: string }
export interface EntityMembersTable { entity_id: string; user_id: string; role: 'admin' | 'member'; source: string; created_at: string }
export interface ProjectsTable { id: string; entity_id: string; slug: string; name: string; created_by: string; created_at: string; archived_at: string | null }
export interface FoldersTable {
  id: string; entity_id: string; project_id: string; parent_id: string | null; slug: string; name: string;
  created_by: string; created_at: string; deleted_at: string | null; deleted_with: string | null;
}
export interface ArtifactsTable {
  id: string; entity_id: string; project_id: string | null; folder_id: string | null; deleted_with: string | null; slug: string; title: string; kind: 'html' | 'markdown' | 'file';
  created_by: string; current_version_id: string | null; created_at: string; updated_at: string; deleted_at: string | null;
}
export interface ArtifactSearchTable { artifact_id: string; version_id: string; body_text: string; updated_at: string }
export interface VersionsTable { id: string; artifact_id: string; number: number; created_by_user: string; created_by_token: string | null; message: string | null; created_at: string }
export interface VersionFilesTable { version_id: string; path: string; blob_sha256: string; size: number; content_type: string }
export interface ShareMembersTable { target_type: 'project' | 'folder' | 'artifact'; target_id: string; user_id: string; role: 'viewer' | 'commenter' | 'editor' | 'owner'; source: string; created_at: string }
export interface ApiTokensTable {
  id: string; user_id: string; name: string; token_hash: string; scope: 'read' | 'write'; entity_id: string | null; project_id: string | null;
  last_used_at: string | null; expires_at: string | null; revoked_at: string | null; created_at: string;
}
export interface AuditEventsTable {
  id: string; at: string; actor_type: 'user' | 'token' | 'system'; actor_id: string | null; action: string;
  target_type: string | null; target_id: string | null; entity_id: string | null; ip: string | null; metadata: string;
}
export interface IdentityProvidersTable { id: string; kind: 'google' | 'oidc'; name: string; issuer: string; client_id: string; client_secret_enc: string; enabled: Bool; created_at: string }
export interface IdentitiesTable { id: string; user_id: string; provider_id: string; issuer: string; subject: string; email: string; created_at: string }
export interface SessionsTable { id: string; user_id: string; token_hash: string; created_at: string; last_seen_at: string; expires_at: string }
export interface LoginAttemptsTable { id: string; provider_id: string; state: string; nonce: string; code_verifier: string; return_to: string; link_user_id: string | null; created_at: string }
export interface InvitesTable {
  id: string; email: string; scope: 'entity' | 'project' | 'folder' | 'artifact'; target_id: string;
  role: 'admin' | 'member' | 'viewer' | 'commenter' | 'editor' | 'owner'; token_hash: string; created_by: string;
  expires_at: string; accepted_at: string | null; accepted_by: string | null; created_at: string;
}

export interface CommentsTable {
  id: string; artifact_id: string; version_id: string; parent_id: string | null; author_id: string; body: string;
  anchor: string | null; resolved_at: string | null; resolved_by: string | null; edited_at: string | null; deleted_at: string | null; created_at: string;
}

export interface TagsTable { id: string; entity_id: string; name: string; name_key: string; created_by: string | null; created_at: string }
export interface ProjectTagsTable { project_id: string; tag_id: string }
export interface ArtifactTagsTable { artifact_id: string; tag_id: string }

export interface PasswordPeppersTable { version: number; fingerprint: string; created_at: string }
export interface PasswordCredentialsTable { user_id: string; hash: string; pepper_version: number; updated_at: string }
export interface OauthClientsTable { id: string; name: string; redirect_uris: string; created_at: string; last_used_at: string | null }
export interface OauthCodesTable { code_hash: string; client_id: string; user_id: string; redirect_uri: string; challenge: string; scope: 'read' | 'write'; expires_at: string; used_at: string | null; family_id: string | null }
export interface OauthFamiliesTable { id: string; client_id: string; user_id: string; created_at: string; revoked_at: string | null }
export interface OauthRefreshTable { token_hash: string; family_id: string; client_id: string; user_id: string; api_token_id: string; scope: 'read' | 'write'; created_at: string; expires_at: string; used_at: string | null; revoked_at: string | null }
export interface TotpCredentialsTable { user_id: string; secret_enc: string; confirmed_at: string | null; last_step: Generated<number>; failed_count: Generated<number>; locked_until: Generated<string | null>; created_at: string }
export interface TotpRecoveryCodesTable { code_hash: string; user_id: string; used_at: string | null; created_at: string }
export interface MfaChallengesTable { token_hash: string; user_id: string; attempts: Generated<number>; created_at: string; expires_at: string; used_at: string | null }
export interface UploadsTable { id: string; user_id: string; idem_key: string | null; request_hash: string; target: string; files: string; status: 'open' | 'committing' | 'committed'; result: string | null; claimed_at: string | null; created_at: string; expires_at: string }
export interface CliLoginsTable { code_hash: string; user_id: string; challenge: string; name: string; scope: 'read' | 'write'; created_at: string; expires_at: string; used_at: string | null }
export interface AuthTokensTable { id: string; user_id: string; purpose: 'reset' | 'admin_reset' | 'verify'; token_hash: string; expires_at: string; used_at: string | null; created_at: string }

export type GrantScope = 'entity' | 'project' | 'folder' | 'artifact';
export interface GroupGrantsTable {
  id: string; scope: GrantScope; target_id: string; entity_id: string; group_email: string; role: string; created_by: string; created_at: string;
  last_synced_at: string | null; last_error: string | null; failures: Generated<number>;
}
export interface GroupGrantMembersTable { grant_id: string; subject: string; email: string; member: Generated<Bool>; checked_at: string }
export interface EntityDomainsTable { entity_id: string; domain: string; created_by: string; created_at: string }

export interface InstanceSettingsTable { key: string; value: string }

export interface FeedbackDispatchesTable {
  id: string; entity_id: string; artifact_id: string; version_id: string; comment_id: string | null;
  note: string | null; status: 'queued' | 'claimed' | 'done' | 'canceled';
  created_by: string; claimed_by_user: string | null; claimed_by_token: string | null;
  lease_expires_at: string | null; summary: string | null; resolved_version: number | null;
  created_at: string; updated_at: string; completed_at: string | null;
}

export interface DB {
  users: UsersTable;
  entities: EntitiesTable;
  entity_members: EntityMembersTable;
  projects: ProjectsTable;
  folders: FoldersTable;
  artifacts: ArtifactsTable;
  artifact_search: ArtifactSearchTable;
  versions: VersionsTable;
  version_files: VersionFilesTable;
  share_members: ShareMembersTable;
  api_tokens: ApiTokensTable;
  audit_events: AuditEventsTable;
  identity_providers: IdentityProvidersTable;
  identities: IdentitiesTable;
  sessions: SessionsTable;
  login_attempts: LoginAttemptsTable;
  invites: InvitesTable;
  comments: CommentsTable;
  tags: TagsTable;
  project_tags: ProjectTagsTable;
  artifact_tags: ArtifactTagsTable;
  password_credentials: PasswordCredentialsTable;
  password_peppers: PasswordPeppersTable;
  group_grants: GroupGrantsTable;
  group_grant_members: GroupGrantMembersTable;
  entity_domains: EntityDomainsTable;
  auth_tokens: AuthTokensTable;
  cli_logins: CliLoginsTable;
  uploads: UploadsTable;
  totp_credentials: TotpCredentialsTable;
  totp_recovery_codes: TotpRecoveryCodesTable;
  mfa_challenges: MfaChallengesTable;
  oauth_clients: OauthClientsTable;
  oauth_codes: OauthCodesTable;
  oauth_refresh: OauthRefreshTable;
  oauth_families: OauthFamiliesTable;
  instance_settings: InstanceSettingsTable;
  feedback_dispatches: FeedbackDispatchesTable;
  agent_presence: AgentPresenceTable;
  public_links: PublicLinksTable;
  rate_hits: RateHitsTable;
  job_runs: JobRunsTable;
  artifact_views: ArtifactViewsTable;
  upload_received: UploadReceivedTable;
  blob_deletions: BlobDeletionsTable;
}

export interface AgentPresenceTable { artifact_id: string; token_id: string; user_id: string; tool: string; at: string }
export interface PublicLinksTable { id: string; artifact_id: string; token_hash: string; token_enc: Generated<string | null>; created_by: string; created_at: string }
export interface RateHitsTable { id: string; bucket: string; at: number }
export interface JobRunsTable { name: string; holder: string | null; lease_until: string | null; last_started_at: string | null; last_finished_at: string | null }
export interface ArtifactViewsTable { artifact_id: string; day: string; viewer: string; user_id: string | null; views: number; last_version: number; last_at: string }
export interface UploadReceivedTable { upload_id: string; sha256: string }
export interface BlobDeletionsTable { sha256: string; at: string }
