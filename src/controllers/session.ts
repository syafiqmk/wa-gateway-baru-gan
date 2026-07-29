import { Hono } from "hono";
import { createKeyMiddleware } from "../middlewares/key.middleware";
import { customValidator } from "../middlewares/validation.middleware";
import { z } from "zod";
import { toDataURL } from "qrcode";
import { HTTPException } from "hono/http-exception";
import * as sessions from "../lib/sessions";

export const createSessionController = () => {
  const app = new Hono();

  app.get("/", createKeyMiddleware(), async (c) => {
    return c.json({
      data: sessions.getAllSessions(),
    });
  });

  const startSessionSchema = z.object({
    session: z.string(),
    pairingCode: z.boolean().optional(),
    phoneNumber: z.string().optional(),
  });

  app.post(
    "/start",
    createKeyMiddleware(),
    customValidator("json", startSessionSchema),
    async (c) => {
      const payload = c.req.valid("json");

      const isExist = sessions.getSession(payload.session);
      if (isExist?.user) {
        throw new HTTPException(400, {
          message: "Session already exist",
        });
      }

      const result = await sessions.startSession(payload.session, {
        pairingCode: payload.pairingCode,
        phoneNumber: payload.phoneNumber,
      });

      if (result.qr) {
        return c.json({ qr: result.qr });
      }

      if (result.pairingCode) {
        return c.json({ pairingCode: result.pairingCode });
      }

      return c.json({
        data: { message: "Connected" },
      });
    }
  );

  app.get(
    "/start",
    createKeyMiddleware(),
    customValidator("query", startSessionSchema.omit({ pairingCode: true, phoneNumber: true })),
    async (c) => {
      const payload = c.req.valid("query");

      const isExist = sessions.getSession(payload.session);
      if (isExist?.user) {
        throw new HTTPException(400, {
          message: "Session already exist",
        });
      }

      const result = await sessions.startSession(payload.session);

      if (result.qr) {
        return c.html(`<!DOCTYPE html>
<html>
<head><title>Scan QR - ${payload.session}</title></head>
<body>
  <div id="qrcode"></div>
  <p>Session: ${payload.session}</p>
  <script type="text/javascript">
    let img = new Image();
    img.src = '${await toDataURL(result.qr)}';
    document.getElementById('qrcode').appendChild(img);
  </script>
</body>
</html>`);
      }

      return c.json({
        data: { message: "Connected" },
      });
    }
  );

  app.all("/logout", createKeyMiddleware(), async (c) => {
    const sessionId =
      c.req.query().session || (await c.req.json().catch(() => ({}))).session || "";

    if (!sessionId) {
      throw new HTTPException(400, { message: "Session is required" });
    }

    await sessions.deleteSession(sessionId);
    return c.json({ data: "success" });
  });

  app.get(
    "/details",
    createKeyMiddleware(),
    customValidator("query", z.object({ session: z.string() })),
    async (c) => {
      const payload = c.req.valid("query");

      const isExist = sessions.getSession(payload.session);
      if (!isExist?.user) {
        throw new HTTPException(400, {
          message: "Session does not exist",
        });
      }

      return c.json({
        data: sessions.getSessionDetails(payload.session),
      });
    }
  );

  app.get("/check-connection", async (c) => {
    return c.json({ data: true });
  });

  return app;
};
