const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const { localRequestSecurity } = require("../middleware/localRequestSecurity");
const { registerApiRoutes } = require("../routes/registerApiRoutes");
const { registerFrontendRoutes } = require("../routes/registerFrontendRoutes");
const { AppError, NotFoundError, errorMiddleware } = require("../utils/errors");

function createApp(services) {
  const app = express();

  app.use(helmet());
  app.use("/api", localRequestSecurity);
  app.use("/api", rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res, next) => next(new AppError("Too many requests. Wait before trying again.", 429, {
      code: "RATE_LIMIT_EXCEEDED",
    })),
  }));
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));

  registerApiRoutes(app, services);
  app.use("/api", (req, res, next) => next(new NotFoundError("The requested API endpoint does not exist.", {
    code: "API_ROUTE_NOT_FOUND",
  })));
  registerFrontendRoutes(app, services);
  app.use(errorMiddleware);
  return app;
}

module.exports = { createApp };
