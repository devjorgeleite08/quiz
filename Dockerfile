FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js db.js grader.js ./
COPY public ./public
ENV NODE_ENV=production PORT=3000 DB_PATH=/app/data/quiz.db
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
