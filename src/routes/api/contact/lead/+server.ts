// src/routes/api/contact/lead/+server.ts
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
  const message = safeString(body?.message);

  const schoolName = safeString(body?.schoolName) || undefined;
  const requestOrigin = new URL(request.url).origin;
  const source = buildAbsoluteSource(safeString(body?.source) || "/", requestOrigin);
  const page = safeString(body?.page) || undefined;
  const product = safeString(body?.product) || undefined;
  const subSource = safeString(body?.subSource) || undefined;
  const description = safeString(body?.description) || undefined;
  const createdAt = new Date().toISOString();

  if (!name) {
    return rejectInvalidLead(request, clientAddress, "Nome é obrigatório.");
  }

  if (!isValidBrazilPhone(phone)) {
    return rejectInvalidLead(request, clientAddress, "WhatsApp com DDD é obrigatório.");
  }

  if (!email || !isValidEmail(email)) {
    return rejectInvalidLead(request, clientAddress, "E-mail válido é obrigatório.");
  }

  if (!message) {
    return rejectInvalidLead(request, clientAddress, "Mensagem é obrigatória.");
  }

  const phoneLimitResponse = checkLeadPhoneLimit(request, clientAddress, phone);
  if (phoneLimitResponse) return phoneLimitResponse;

  const lead: BaseLead = {
    name,
    phone,
    email,
    message,
    schoolName,
    source,
    page,
    product,
    subSource,
    description,
    createdAt,
  };

  await processLead("contact", lead);

  return json({ ok: true });
};
