{{- define "kh.name" -}}{{ default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}{{- end }}
{{- define "kh.fullname" -}}
{{- if .Values.fullnameOverride }}{{ .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}{{ printf "%s-%s" .Release.Name (include "kh.name" .) | trunc 63 | trimSuffix "-" }}{{- end }}
{{- end }}
{{- define "kh.selectorLabels" -}}
app.kubernetes.io/name: {{ include "kh.fullname" . }}
{{- end }}
{{- define "kh.labels" -}}
{{ include "kh.selectorLabels" . }}
app.kubernetes.io/part-of: kube-health
app.kubernetes.io/component: {{ .Values.mode }}
app.kubernetes.io/version: {{ .Values.image.tag | default .Chart.AppVersion | quote }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end }}
{{- define "kh.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}{{ default (include "kh.fullname" .) .Values.serviceAccount.name }}{{ else }}{{ default "default" .Values.serviceAccount.name }}{{ end }}
{{- end }}
{{- define "kh.validate" -}}
{{- if not (has .Values.mode (list "hub" "agent")) }}{{ fail "mode must be hub or agent" }}{{ end }}
{{- if not (regexMatch "^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$" (.Values.cluster.id | default "")) }}{{ fail "cluster.id is required (lowercase letters, digits, '-', max 40)" }}{{ end }}
{{- if and (eq .Values.mode "agent") (not .Values.agent.hubUrl) }}{{ fail "agent.hubUrl is required in agent mode" }}{{ end }}
{{- if and (eq .Values.mode "hub") .Values.hub.oidc.enabled }}
{{- if not .Values.hub.oidc.issuerUrl }}{{ fail "hub.oidc.issuerUrl is required when hub.oidc.enabled" }}{{ end }}
{{- if not (include "kh.oidcRedirect" .) }}{{ fail "hub.oidc.redirectUrl is required (no httpRoute/ingress host to derive it from)" }}{{ end }}
{{- if and (not .Values.hub.localLogin) (not .Values.hub.oidc.adminGroups) }}{{ fail "hub.localLogin=false needs hub.oidc.adminGroups (otherwise nobody can administer)" }}{{ end }}
{{- end }}
{{- if and (not .Values.hub.localLogin) (not .Values.hub.oidc.enabled) }}{{ fail "hub.localLogin=false requires hub.oidc.enabled" }}{{ end }}
{{- end }}
{{- define "kh.oidcRedirect" -}}
{{- if .Values.hub.oidc.redirectUrl }}{{ .Values.hub.oidc.redirectUrl }}
{{- else if and .Values.httpRoute.enabled .Values.httpRoute.hostnames }}https://{{ first .Values.httpRoute.hostnames }}/api/v1/auth/oidc/callback
{{- else if and .Values.ingress.enabled .Values.ingress.hosts }}https://{{ (first .Values.ingress.hosts).host }}/api/v1/auth/oidc/callback
{{- end }}
{{- end }}
