FROM node:24-slim
ENV NODE_ENV=production \
    CARTBATCH_HOST=0.0.0.0 \
    CARTBATCH_DATA=/data \
    PORT=4173
WORKDIR /app
COPY --chown=root:root . .
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "server.mjs"]
