ARG RUN

FROM golang:1.26-alpine@sha256:d34389256c71ba781b9caf896befc399bc5327885fe91de8d3edf449a6c04b2c AS relay
WORKDIR /relay
COPY cast-relay/go.mod cast-relay/go.sum ./
RUN go mod download
COPY cast-relay/ ./
RUN CGO_ENABLED=0 go test -mod=readonly ./... && CGO_ENABLED=0 go build -mod=readonly -trimpath -o /cast-relay .

FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 as builderenv

WORKDIR /app

# some packages require a build step
RUN apk update && apk add wget

# build the app
COPY . /app
# Keep the Go sources outside the tree copied into the runtime image.
RUN mv /app/cast-relay /relay-src
RUN yarn install --frozen-lockfile
RUN yarn build

# remove devDependencies, keep only used dependencies
RUN yarn install --prod --frozen-lockfile

########################## END OF BUILD STAGE ##########################

FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4

RUN apk update && apk add --update wget && apk add --update tini

# NODE_ENV is used to configure some runtime options, like JSON logger
ENV NODE_ENV production

ARG COMMIT_HASH=local
ENV COMMIT_HASH=${COMMIT_HASH:-local}

ARG CURRENT_VERSION=Unknown
ENV CURRENT_VERSION=${CURRENT_VERSION:-Unknown}

WORKDIR /app
COPY --from=builderenv /app /app
COPY --from=relay /cast-relay /usr/local/bin/cast-relay
ENV CAST_RELAY_BIN=/usr/local/bin/cast-relay

RUN echo "" > /app/.env

# Drop root: the official node image ships an unprivileged `node` user (uid 1000). The app
# only reads its bundle and talks to the DB/LiveKit over the network, so it does not need root.
USER node

ENTRYPOINT ["/sbin/tini", "--"]
# Run the program under Tini
CMD [ "/usr/local/bin/node", "--trace-warnings", "--abort-on-uncaught-exception", "--unhandled-rejections=strict", "dist/index.js" ]
