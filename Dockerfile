FROM node:24.22.3-bookworm-slim
WORKDIR /app
COPY server/ ./server/
COPY student/ ./student/
COPY admin/*.html admin/*.js admin/styles.css ./admin/
COPY index.html styles.css ./
COPY js/app.js js/demo.js ./js/
USER node
EXPOSE 8080
CMD ["node", "server/start.mjs"]
