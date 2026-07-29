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

  app.post(
    "/send-text",
    createKeyMiddleware(),
    customValidator("json", sendMessageSchema),
    async (c) => {
      const payload = c.req.valid("json");
      const sock = sessions.getSession(payload.session);
      if (!sock?.user) {
        throw new HTTPException(400, {
          message: "Session does not exist",
        });
      }

      const jid = payload.to.includes("@s.whatsapp.net")
        ? payload.to
        : `${payload.to}@s.whatsapp.net`;

      const response = await sock.sendMessage(jid, { text: payload.text });

      return c.json({ data: response });
    }
  );

  app.get(
    "/send-text",
    createKeyMiddleware(),
    customValidator("query", sendMessageSchema),
    async (c) => {
      const payload = c.req.valid("query");
      const sock = sessions.getSession(payload.session);
      if (!sock?.user) {
        throw new HTTPException(400, {
          message: "Session does not exist",
        });
      }

      const jid = payload.to.includes("@s.whatsapp.net")
        ? payload.to
        : `${payload.to}@s.whatsapp.net`;

      const response = await sock.sendMessage(jid, { text: payload.text });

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
      const sock = sessions.getSession(payload.session);
      if (!sock?.user) {
        throw new HTTPException(400, {
          message: "Session does not exist",
        });
      }

      const jid = payload.to.includes("@s.whatsapp.net")
        ? payload.to
        : `${payload.to}@s.whatsapp.net`;

      const response = await sock.sendMessage(jid, {
        image: { url: payload.image_url },
        caption: payload.text,
      });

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
      const sock = sessions.getSession(payload.session);
      if (!sock?.user) {
        throw new HTTPException(400, {
          message: "Session does not exist",
        });
      }

      const jid = payload.to.includes("@s.whatsapp.net")
        ? payload.to
        : `${payload.to}@s.whatsapp.net`;

      const response = await sock.sendMessage(jid, {
        document: { url: payload.document_url },
        mimetype: "application/octet-stream",
        fileName: payload.document_name,
        caption: payload.text,
      });

      return c.json({ data: response });
    }
  );

  app.get(
    "/check-number",
    createKeyMiddleware(),
    customValidator("query", checkNumberSchema),
    async (c) => {
      const payload = c.req.valid("query");
      const sock = sessions.getSession(payload.session);
      if (!sock?.user) {
        throw new HTTPException(400, {
          message: "Session does not exist",
        });
      }

      const jid = payload.number.includes("@s.whatsapp.net")
        ? payload.number
        : `${payload.number}@s.whatsapp.net`;

      const results = await sock.onWhatsApp(jid);
      const exists = results?.[0]?.exists ?? false;

      return c.json({
        data: exists,
      });
    }
  );

  return app;
};
