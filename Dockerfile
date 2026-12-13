FROM node:22-alpine

WORKDIR /app

COPY --chown=node:node remarks.js remarks-ui.js remarks.css checklist-tags.js checklist-tags.css share-exclusions.js share-exclusions.css ./

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4173
ENV REPORTS_DB_PATH=/app/reports-data/qa-report.sqlite

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --chown=node:node server.js jira-publication.js auth.js jira-oauth.js app.js report-text-format.js report-navigation.js report-view.js report-view.css history-content.js history-controls.js history-controls.css draft-storage-worker.js report-file.js personal-cloud.js personal-cloud-client.js file-preview.js login.js login-theme.js jira-markup-import.js index.html login.html styles.css dialog-controls.css ui-radius.css favicon.svg ./
COPY --chown=node:node checklist-selection.js checklist-table.js checklist-numbering.js release-notes.js pwa.js sw.js manifest.webmanifest ./
COPY --chown=node:node ui-kit.css ui-select.js popup-motion.css ./
COPY --chown=node:node local-import-server.js jira-comment-import.js jira-attachment-transfer.js attachment-limits.js attachment-import.js import-options.js import-wizard.js jira-attachment-reuse.js local-import-client.js ./
COPY --chown=node:node admin ./admin
COPY --chown=node:node usage.js jira-upload-runtime.js jira-upload-store.js jira-upload-client.js ./
COPY --chown=node:node corporate-accounts.js corporate-profile.js corporate-storage.js ./
COPY --chown=node:node scripts/check-corporate-storage.cjs ./scripts/
COPY --chown=node:node task-context.js task-context-ui.js task-context.css ./
COPY --chown=node:node report-sharing.js shared-point-history.js retest.js retest-timeline.css report-storage.js shared-table-layout.js shared-report.html shared-report.js shared-report.css shared-comment-editor.js status-palette.css ./
COPY --chown=node:node mcp-connections.js developer-mcp-access.js mcp-connect.html mcp-connect.js project-mcp-access.js personal-mcp-access.js personal-mcp-settings.js mcp-download.js shared-mcp-setup.js mcp-settings.js mcp-settings.css project-mcp-settings.js ./
COPY --chown=node:node scripts/qa-report-mcp.cjs scripts/shared-report-mcp.cjs ./scripts/
COPY --chown=node:node scripts/setup-admin.cjs ./scripts/
COPY --chown=node:node dictation-input.js bug-voice-input.js connect-dictation-server.js ./
COPY --chown=node:node bug-report.js bug-report-ui.js bug-rich-editor.js bug-report-server.js jira-issues.js jira-task-context.js bug-attachment-analysis.js bug-wizard.css tracker-links.js ./
COPY --chown=node:node vendor ./vendor
COPY --chown=node:node icons ./icons
RUN mkdir -p /app/reports-data && chown -R node:node /app/reports-data

RUN mkdir -p /app/admin-config && chown node:node /app/admin-config

USER node

EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4173/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
