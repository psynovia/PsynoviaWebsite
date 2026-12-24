const crypto = require("crypto");

exports.handler = async function(event) {
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "method_not_allowed" });

  try {
    const SUPABASE_URL = process.env.SUPABASE_URL;
    const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const RESEND_API_KEY = process.env.RESEND_API_KEY;
    const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL;

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !RESEND_API_KEY || !RESEND_FROM_EMAIL) {
      return json(500, { ok: false, error: "server_configuration_missing" });
    }

    const body = JSON.parse(event.body || "{}");
    const ref = String(body.intake_reference || "").trim().toUpperCase();
    
    if (!/^K-[A-HJ-NP-Z2-9]{8}$/.test(ref)) return json(400, { ok: false, error: "invalid_reference" });

    const headers = {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`
    };

    const check = await fetch(
      `${SUPABASE_URL}/rest/v1/clinic_intake_submissions?intake_reference=eq.${encodeURIComponent(ref)}&select=submission_id,case_id,notification_status,created_at,explanation_status&limit=1`,
      { headers }
    );
    const rows = await check.json();
    if (!check.ok || !Array.isArray(rows) || !rows.length) return json(404, { ok: false, error: "reference_not_found" });
    if (rows[0].notification_status === "sent") return json(200, { ok: true, already_sent: true });

    const questionsOpen = String(rows[0].explanation_status || "") === "questions_open";
    const caseId = String(rows[0].case_id || "").trim().toUpperCase();
    const validCaseId = /^CHIEM-[0-9]{4}-[A-HJ-NP-Z2-9]{8}$/.test(caseId);
    const displayId = validCaseId ? caseId : ref;

    let clinicUploadUrl = "", hasReferral = false;
    const secret = /^[A-Za-z0-9_-]{43}$/;
    const hash = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");
    let referral = null;
    if (!questionsOpen && validCaseId) {
      // Check the case-bound new session, even on an unauthorized retry of the old
      // public notification endpoint. A caller cannot rotate an issued referral.
      const rr=await fetch(`${SUPABASE_URL}/rest/v1/clinic_referral_intake_v1?submission_id=eq.${encodeURIComponent(rows[0].submission_id)}&select=request_id,case_id,token_hash,key_hash,expires_at&limit=1`,{headers});
      if(!rr.ok)return json(502,{ok:false,error:"clinic_referral_lookup_failed"});
      referral=(await rr.json())?.[0]||null;
      if(referral){
        if(!secret.test(body.referral_token||"") || !secret.test(body.referral_key||"") ||
           hash(body.referral_token)!==referral.token_hash || hash(body.referral_key)!==referral.key_hash ||
           referral.case_id!==caseId || new Date(referral.expires_at).getTime()<=Date.now())
          return json(403,{ok:false,error:"referral_access_denied"});
        hasReferral=true;
      }
    }
    if (!questionsOpen && validCaseId) {
      const token = hasReferral ? body.referral_token : crypto.randomBytes(32).toString("base64url");
      const tokenHash = crypto.createHash("sha256").update(token, "utf8").digest("hex");
      const expiresAt = hasReferral ? referral.expires_at : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

      const tokenWrite = await fetch(
        `${SUPABASE_URL}/rest/v1/clinic_document_upload_tokens_v2?on_conflict=case_id,purpose`,
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            Prefer: hasReferral ? "resolution=ignore-duplicates,return=minimal" : "resolution=merge-duplicates,return=minimal"
          },
          body: JSON.stringify({
            case_id: caseId,
            purpose: "clinic_collateral",
            token_hash: tokenHash,
            mode: "live",
            expires_at: expiresAt,
            revoked_at: null,
            last_used_at: null,
            upload_count: 0
          })
        }
      );

      if (!tokenWrite.ok) return json(502, { ok: false, error: "clinic_upload_link_failed" });
      if(hasReferral){
        const tr=await fetch(`${SUPABASE_URL}/rest/v1/clinic_document_upload_tokens_v2?case_id=eq.${encodeURIComponent(caseId)}&purpose=eq.clinic_collateral&select=token_hash,revoked_at,expires_at&limit=1`,{headers});
        const trr=(await tr.json().catch(()=>[]))?.[0];
        if(!tr.ok||!trr||trr.token_hash!==referral.token_hash||trr.revoked_at||new Date(trr.expires_at).getTime()<=Date.now())return json(409,{ok:false,error:"clinic_upload_token_conflict"});
      }
      clinicUploadUrl = `https://www.psynovia.de/klinik-unterlagen.html#token=${encodeURIComponent(token)}`+(hasReferral?"&key="+encodeURIComponent(body.referral_key):"");

    }

    const subject = questionsOpen
      ? `Rückfragen offen · Psynovia-Klinikaufnahme · ${displayId}`
      : `Neue Psynovia-Klinikaufnahme · ${displayId}`;

    const text = questionsOpen
      ? `Neue verschlüsselte Klinikaufnahme eingegangen.

Status: Fragen vor Beginn noch offen – keine Zugänge versendet.

Fall-ID: ${displayId}

Bitte den Fall persönlich prüfen und Kontakt aufnehmen. Die personenbezogenen Angaben befinden sich ausschließlich im verschlüsselten Intake und können anhand der Fall-ID lokal entschlüsselt werden.`
      : hasReferral ? `Neue verschlüsselte Klinikaufnahme eingegangen.

Fall-ID: ${displayId}

Persönlicher Klinik-Link zum vorausgefüllten Zuweisungsbogen oder sicheren Dokumentenupload:
${clinicUploadUrl}

Bitte nur bei vorliegender Schweigepflichtentbindung und ausschließlich an die behandelnde Fachperson weiterleiten. Name und Geburtsdatum werden erst auf der verlinkten Seite entschlüsselt.
` : `Neue verschlüsselte Klinikaufnahme eingegangen.

Fall-ID: ${displayId}

Geheimer Klinik-Upload-Link für die klinische Einschätzung / Fremdanamnese:
${clinicUploadUrl}

Bitte diesen Link nur bei vorliegender Schweigepflichtentbindung und ausschließlich an die behandelnde Ärztin/den behandelnden Arzt bzw. die behandelnde Psychotherapeutin/den behandelnden Psychotherapeuten weitergeben.

Die personenbezogenen Angaben befinden sich ausschließlich im verschlüsselten Intake. Bitte den Eintrag in Supabase anhand dieser Fall-ID öffnen und lokal entschlüsseln.`;

    const mail = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        ...(hasReferral?{"Idempotency-Key":"psynovia-intake-referral-"+rows[0].submission_id}:{})
      },
      body: JSON.stringify({
        from: RESEND_FROM_EMAIL,
        to: "info@psynovia.de",
        subject,
        text
      })
    });

    if (!mail.ok) {
      await mark(ref, "failed", null, SUPABASE_URL, headers);
      return json(502, { ok: false, error: "notification_mail_failed" });
    }

    await mark(ref, "sent", new Date().toISOString(), SUPABASE_URL, headers);
    return json(200, { ok: true });
  } catch {
    return json(500, { ok: false, error: "function_failed" });
  }
};

async function mark(ref, status, sentAt, base, headers) {
  await fetch(`${base}/rest/v1/clinic_intake_submissions?intake_reference=eq.${encodeURIComponent(ref)}`, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify({ notification_status: status, notification_sent_at: sentAt })
  });
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    },
    body: JSON.stringify(body)
  };
}
