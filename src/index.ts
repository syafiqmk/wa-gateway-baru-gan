import { Hono } from "hono";
import { logger } from "hono/logger";
import { cors } from "hono/cors";
import { globalErrorMiddleware } from "./middlewares/error.middleware";
import { notFoundMiddleware } from "./middlewares/notfound.middleware";
import { serve } from "@hono/node-server";
import { env } from "./env";
import { createSessionController } from "./controllers/session";
import { createMessageController } from "./controllers/message";
import * as sessions from "./lib/sessions";

const app = new Hono();

app.use(
  logger((...params) => {
    params.map((e) =>
      console.log(`${new Date().toISOString()} | ${e}`)
    );
  })
);
app.use(cors());

app.onError(globalErrorMiddleware);
app.notFound(notFoundMiddleware);

/** session routes */
app.route("/session", createSessionController());
/** message routes */
app.route("/message", createMessageController());

const port = env.PORT;

sessions.onConnected((sessionId) => {
  console.log(`session: '${sessionId}' connected`);
});

serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`Server is running on http://localhost:${info.port}`);
  }
);

sessions.loadSavedSessions();
