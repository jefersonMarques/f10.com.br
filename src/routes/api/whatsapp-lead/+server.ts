// src/routes/api/whatsapp-lead/+server.ts
import type { RequestHandler } from "./$types";
import { json } from "@sveltejs/kit";
import { readLeadRequest, checkLeadPhoneLimit, rejectInvalidLead } from "$lib/server/leads/lead-security.js";
import {
  buildAbsoluteSource,
  isValidBrazilPhone,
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
  const requestOrigin = new URL(request.url).origin;
  const source = buildAbsoluteSource(
    safeString(body?.source) || "floating_whatsapp_button",
    requestOrigin,
  );

  const product = safeString(body?.product) || undefined;
  const subSource = safeString(body?.subSource) || undefined;
  const description = safeString(body?.description) || undefined;
  const schoolName = safeString(body?.schoolName) || undefined;

  if (!name || !isValidBrazilPhone(phone)) {
    return rejectInvalidLead(request, clientAddress, "Nome e telefone são obrigatórios. Envie um número de WhatsApp válido com DDD.");
  }

  const phoneLimitResponse = checkLeadPhoneLimit(request, clientAddress, phone);
  if (phoneLimitResponse) return phoneLimitResponse;

  const lead: BaseLead = {
    name,
    phone,
    source,
    product,
    subSource,
    description,
    schoolName,
    createdAt: new Date().toISOString(),
  };

  await processLead("whatsapp", lead);

  return json({ ok: true });
};
