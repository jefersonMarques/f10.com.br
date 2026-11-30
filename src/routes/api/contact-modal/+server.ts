// src/routes/api/contact-modal/+server.ts
import type { RequestHandler } from "./$types";
import { json } from "@sveltejs/kit";
import { readLeadRequest, checkLeadPhoneLimit, rejectInvalidLead } from "$lib/server/leads/lead-security.js";
import {
  buildAbsoluteSource,
  isValidBrazilPhone,
  isValidEmail,
  normalizePhone,
  processLead,
  safeString,
  type BaseLead,
} from "$lib/server/leads/lead-service";

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
  const admission = await readLeadRequest(request, getClientAddress);
  if (!admission.ok) return admission.response;

  const { body, clientAddress } = admission;

  const name = safeString(body?.name);
  const phone = normalizePhone(safeString(body?.phone));
  const email = safeString(body?.email);
  const schoolName = safeString(body?.schoolName) || undefined;

  const requestOrigin = new URL(request.url).origin;
  const source = buildAbsoluteSource(safeString(body?.source) || "/", requestOrigin);
  const page = safeString(body?.page) || undefined;
  const product = safeString(body?.product) || undefined;
  const subSource = safeString(body?.subSource) || undefined;
  const description = safeString(body?.description) || undefined;

  if (!name || !isValidBrazilPhone(phone) || !isValidEmail(email)) {
    return rejectInvalidLead(request, clientAddress, "Nome, e-mail válido e WhatsApp com DDD são obrigatórios.");
  }

  const phoneLimitResponse = checkLeadPhoneLimit(request, clientAddress, phone);
  if (phoneLimitResponse) return phoneLimitResponse;

  const lead: BaseLead = {
    name,
    phone,
    email,
    schoolName,
    source,
    page,
    product,
    subSource,
    description,
    createdAt: new Date().toISOString(),
  };

  await processLead("contact-modal", lead);

  return json({ ok: true });
};
