FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && mkdir -p /app/data /app/.local && chown -R node:node /app/data /app/.local
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATABASE_PATH=/app/data/atoms.sqlite
USER node
EXPOSE 3000
CMD ["npm", "start"]
