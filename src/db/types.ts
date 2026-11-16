// Portable column types: ids/timestamps/json = string (ISO-8601 for time), booleans = 0|1.
export type Bool = number;

export interface UsersTable { id: string; email: string; name: string; status: 'active' | 'deactivated'; is_instance_admin: Bool; created_at: string }
export interface EntitiesTable { id: string; slug: string; name: string; allow_external_sharing: Bool; created_by: string | null; created_at: string }
export interface EntityMembersTable { entity_id: string; user_id: string; role: 'admin' | 'member'; source: string; created_at: string }
export interface ProjectsTable { id: string; entity_id: string; slug: string; name: string; created_by: string; created_at: string }
export interface ArtifactsTable {
  id: string; entity_id: string; project_id: string | null; slug: string; title: string; kind: 'html' | 'markdown';
  created_by: string; current_version_id: string | null; created_at: string; updated_at: string; deleted_at: string | null;
}
export interface VersionsTable { id: string; artifact_id: string; number: number; created_by_user: string; created_by_token: string | null; message: string | null; created_at: string }
export interface VersionFilesTable { version_id: string; path: string; blob_sha256: string; size: number; content_type: string }
export interface ShareMembersTable { target_type: 'project' | 'artifact'; target_id: string; user_id: string; role: 'viewer' | 'commenter' | 'editor' | 'owner'; source: string; created_at: string }
export interface ApiTokensTable {
  id: string; user_id: string; name: string; token_hash: string; scope: 'read' | 'write'; entity_id: string | null; project_id: string | null;
  last_used_at: string | null; expires_at: string | null; revoked_at: string | null; created_at: string;
}
export interface AuditEventsTable {
  id: string; at: string; actor_type: 'user' | 'token' | 'system'; actor_id: string | null; action: string;
  target_type: string | null; target_id: string | null; entity_id: string | null; ip: string | null; metadata: string;
}

export interface DB {
  users: UsersTable;
  entities: EntitiesTable;
  entity_members: EntityMembersTable;
  projects: ProjectsTable;
  artifacts: ArtifactsTable;
  versions: VersionsTable;
  version_files: VersionFilesTable;
  share_members: ShareMembersTable;
  api_tokens: ApiTokensTable;
  audit_events: AuditEventsTable;
}
