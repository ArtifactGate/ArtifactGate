{{- define "ag.name" -}}{{ .Release.Name | trunc 63 | trimSuffix "-" }}{{- end -}}
{{- define "ag.labels" -}}
app.kubernetes.io/name: artifactgate
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ include "ag.tag" . | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: artifactgate-{{ .Chart.Version }}
{{- end -}}
{{- define "ag.selector" -}}
app.kubernetes.io/name: artifactgate
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
{{- define "ag.secretName" -}}{{ .Values.secret.existingSecret | default (printf "%s-env" (include "ag.name" .)) }}{{- end -}}
{{- define "ag.needsVolume" -}}{{ if or (eq .Values.database.dialect "sqlite") (eq .Values.storage.driver "local") }}true{{ end }}{{- end -}}
{{- define "ag.appHost" -}}
{{- $h := required "appUrl is required (e.g. https://ag.example.com)" .Values.appUrl | trimPrefix "https://" | trimPrefix "http://" -}}
{{- regexReplaceAll ":[0-9]+$" $h "" -}}
{{- end -}}
{{- define "ag.tag" -}}{{ .Values.image.tag | default .Chart.AppVersion }}{{- end -}}
{{- define "ag.pullPolicy" -}}{{ .Values.image.pullPolicy | default (ternary "Always" "IfNotPresent" (eq (include "ag.tag" .) "latest")) }}{{- end -}}
{{- define "ag.validate" -}}
{{- $sv := .Values.secret.values | default dict -}}
{{- $s3 := .Values.storage.s3 | default dict -}}
{{- if not .Values.secret.existingSecret -}}
{{- if lt (len ($sv.APP_SECRET | default "")) 32 -}}
{{- fail "set secret.values.APP_SECRET (32+ random bytes: openssl rand -base64 48) or secret.existingSecret" -}}
{{- end -}}
{{- if and (ne .Values.database.dialect "sqlite") (not $sv.DATABASE_URL) -}}
{{- fail (printf "database.dialect=%s needs secret.values.DATABASE_URL (%s://user:pass@host:%s/db)" .Values.database.dialect .Values.database.dialect (ternary "3306" "5432" (eq .Values.database.dialect "mysql"))) -}}
{{- end -}}
{{- if and (eq .Values.storage.driver "s3") (not $sv.S3_SECRET_ACCESS_KEY) -}}
{{- fail "storage.driver=s3 needs secret.values.S3_SECRET_ACCESS_KEY" -}}
{{- end -}}
{{- if and (eq .Values.storage.driver "azure") (not $sv.AZURE_STORAGE_KEY) -}}
{{- fail "storage.driver=azure needs secret.values.AZURE_STORAGE_KEY" -}}
{{- end -}}
{{- end -}}
{{- if and (gt (int .Values.replicaCount) 1) (include "ag.needsVolume" .) -}}
{{- fail "replicaCount > 1 needs database.dialect postgres or mysql and storage.driver s3 or azure (replicas can't share SQLite or a local folder)" -}}
{{- end -}}
{{- if and (include "ag.needsVolume" .) (not .Values.persistence.enabled) -}}
{{- fail "sqlite or local storage keeps data on /data: enable persistence (or use postgres/mysql + s3/azure)" -}}
{{- end -}}
{{- if and (eq .Values.storage.driver "azure") (or (not .Values.storage.azure.account) (not .Values.storage.azure.container)) -}}
{{- fail "storage.driver=azure needs storage.azure.account and container (AZURE_STORAGE_KEY goes in the secret)" -}}
{{- end -}}
{{- if and (eq .Values.storage.driver "s3") (or (not $s3.endpoint) (not $s3.bucket) (not $s3.accessKeyId)) -}}
{{- fail "storage.driver=s3 needs storage.s3.endpoint, bucket and accessKeyId (S3_SECRET_ACCESS_KEY goes in the secret)" -}}
{{- end -}}
{{- end -}}
