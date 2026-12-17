FROM node:24.22.3-bookworm-slim
WORKDIR /app
COPY server/ ./server/
COPY student/ ./student/
COPY admin/*.html admin/*.js admin/styles.css admin/manifest.webmanifest ./admin/
COPY index.html styles.css theme.css ./
COPY js/app.js js/demo.js js/appearance.js js/modal.js js/notifications.js js/student-password.js js/sheet.js ./js/
USER node
EXPOSE 8080
CMD ["node", "server/start.mjs"]
