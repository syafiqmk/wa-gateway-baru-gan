import { Hono } from "hono";
import { createKeyMiddleware } from "../middlewares/key.middleware";
import { customValidator } from "../middlewares/validation.middleware";
import { z } from "zod";
import { HTTPException } from "hono/http-exception";
import * as sessions from "../lib/sessions";

export const createMessageController = () => {
  const app = new Hono();

  const sendMessageSchema = z.object({
    session: z.string(),
    to: z.string(),
    text: z.string(),
  });

  const checkNumberSchema = z.object({
    session: z.string(),
    number: z.string(),
  });

  /** Resolve a connected socket or fail with the documented error */
  const requireSession = (sessionId: string) => {
    if (!sessions.isSessionConnected(sessionId)) {
      throw new HTTPException(400, {
        message: "Session does not exist",
      });
    }

    // isSessionConnected guarantees the socket exists
    return sessions.getSession(sessionId)!;
  };

  const toJid = (to: string) =>
    to.includes("@s.whatsapp.net") ? to : `${to}@s.whatsapp.net`;

  app.post(
    "/send-text",
    createKeyMiddleware(),
    customValidator("json", sendMessageSchema),
    async (c) => {
      const payload = c.req.valid("json");
      const sock = requireSession(payload.session);

      const response = await sock.sendMessage(toJid(payload.to), { text: payload.text });
      if (response) sessions.cacheSentMessage(payload.session, response);

      return c.json({ data: response });
    }
  );

  app.get(
    "/send-text",
    createKeyMiddleware(),
    customValidator("query", sendMessageSchema),
    async (c) => {
      const payload = c.req.valid("query");
      const sock = requireSession(payload.session);

      const response = await sock.sendMessage(toJid(payload.to), { text: payload.text });
      if (response) sessions.cacheSentMessage(payload.session, response);

      return c.json({ data: response });
    }
  );

  app.post(
    "/send-image",
    createKeyMiddleware(),
    customValidator(
      "json",
      sendMessageSchema.merge(
        z.object({
          image_url: z.string(),
        })
      )
    ),
    async (c) => {
      const payload = c.req.valid("json");
      const sock = requireSession(payload.session);

      const response = await sock.sendMessage(toJid(payload.to), {
        image: { url: payload.image_url },
        caption: payload.text,
      });
      if (response) sessions.cacheSentMessage(payload.session, response);

      return c.json({ data: response });
    }
  );

  app.post(
    "/send-document",
    createKeyMiddleware(),
    customValidator(
      "json",
      sendMessageSchema.merge(
        z.object({
          document_url: z.string(),
          document_name: z.string(),
        })
      )
    ),
    async (c) => {
      const payload = c.req.valid("json");
      const sock = requireSession(payload.session);

      const response = await sock.sendMessage(toJid(payload.to), {
        document: { url: payload.document_url },
        mimetype: "application/octet-stream",
        fileName: payload.document_name,
        caption: payload.text,
      });
      if (response) sessions.cacheSentMessage(payload.session, response);

      return c.json({ data: response });
    }
  );

  app.get(
    "/check-number",
    createKeyMiddleware(),
    customValidator("query", checkNumberSchema),
    async (c) => {
      const payload = c.req.valid("query");
      const sock = requireSession(payload.session);

      const results = await sock.onWhatsApp(toJid(payload.number));
      const exists = results?.[0]?.exists ?? false;

      return c.json({
        data: exists,
      });
    }
  );

  return app;
};