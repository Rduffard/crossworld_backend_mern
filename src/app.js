const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const http = require("http");
const express = require("express");
const corsMiddleware = require("./core/middleware/cors");
const mongoose = require("mongoose");
const { errors } = require("celebrate");
const { Server } = require("socket.io");

const mainRouter = require("./routes/index");
const errorHandler = require("./core/middleware/errorHandler");
const { requestLogger, errorLogger } = require("./core/middleware/logger");
const {
  registerCommunitySockets,
} = require("./modules/community/sockets/communitySocket");
const { bootstrapCreativeCommunity } = require("./modules/community/services/bootstrapCreativeCommunity");

const connectDB = require("./config/db");
const { PORT, BACKEND_BIND_HOST } = require("./config/env");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: true,
    credentials: false,
  },
});

void connectDB().then(() => bootstrapCreativeCommunity()).catch((error) => {
  console.error("Community initialization failed", error.code || error.name);
});

app.use(requestLogger);
require("./modules/auth/squash-directory").configureDirectory(app);
app.use(corsMiddleware);

// body parsing
app.use(express.json());

const releaseFile = join(__dirname, "release-revision.txt");
let releaseRevision;
try {
  releaseRevision = readFileSync(releaseFile, "utf8").trim();
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

// routes
app.get("/healthz", (_req, res) => {
  if (releaseRevision) res.set("X-Crossworld-Revision", releaseRevision);
  res.sendStatus(mongoose.connection.readyState === 1 ? 200 : 503);
});

app.use("/", mainRouter);

// error logging + handling
app.use(errorLogger);
app.use(errors());
app.use(errorHandler);

registerCommunitySockets(io);

// server
server.listen(PORT, BACKEND_BIND_HOST, () => {
  console.log(`Server running on port ${PORT}`);
});

module.exports = {
  app,
  server,
  io,
};
