{{- define "ag.name" -}}{{ .Release.Name | trunc 63 | trimSuffix "-" }}{{- end -}}
{{- define "ag.labels" -}}
app.kubernetes.io/name: artifactgate
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | default .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: artifactgate-{{ .Chart.Version }}
{{- end -}}
{{- define "ag.selector" -}}
app.kubernetes.io/name: artifactgate
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
{{- define "ag.secretName" -}}{{ .Values.secret.existingSecret | default (printf "%s-env" (include "ag.name" .)) }}{{- end -}}
{{- define "ag.needsVolume" -}}{{ if or (eq .Values.database.dialect "sqlite") (eq .Values.storage.driver "local") }}true{{ end }}{{- end -}}
{{- define "ag.appHost" -}}{{ required "appUrl is required (e.g. https://ag.example.com)" .Values.appUrl | trimPrefix "https://" | trimPrefix "http://" }}{{- end -}}
{{- define "ag.validate" -}}
{{- if and (not .Values.secret.existingSecret) (not .Values.secret.values.APP_SECRET) -}}
{{- fail "set secret.values.APP_SECRET (32+ random bytes) or secret.existingSecret" -}}
{{- end -}}
{{- if and (include "ag.needsVolume" .) (not .Values.persistence.enabled) -}}
{{- fail "sqlite or local storage keeps data on /data: enable persistence (or use postgres + s3)" -}}
{{- end -}}
{{- if and (eq .Values.storage.driver "s3") (or (not .Values.storage.s3.endpoint) (not .Values.storage.s3.bucket) (not .Values.storage.s3.accessKeyId)) -}}
{{- fail "storage.driver=s3 needs storage.s3.endpoint, bucket and accessKeyId (S3_SECRET_ACCESS_KEY goes in the secret)" -}}
{{- end -}}
{{- end -}}
