import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { layout, type Raw } from "../views.js";

export const uuid = z.string().uuid();

/** Toont een pagina in de standaardopmaak, met een eventuele melding uit ?msg=. */
export function send(reply: FastifyReply, req: FastifyRequest, title: string, body: Raw, refresh?: number) {
  const q = req.query as Record<string, unknown> | undefined;
  const flash = typeof q?.msg === "string" ? q.msg : null;
  return reply.type("text/html; charset=utf-8").send(layout({ title, user: req.user, body, flash, refresh, path: req.url.split("?")[0] }));
}

/** Doorsturen na een formulier (303), met een optionele melding. */
export const go = (reply: FastifyReply, url: string, msg?: string) => {
  const [path, hash] = url.split("#");
  return reply.redirect(`${path}${msg ? `?msg=${encodeURIComponent(msg)}` : ""}${hash ? `#${hash}` : ""}`, 303);
};

/** Onderdelen die alleen een beheerder mag gebruiken; een redacteur werkt alleen aan dia's en media. */
export const ADMIN_ONLY_PREFIXES = ["/players", "/settings", "/users", "/integrations", "/facturen"];
