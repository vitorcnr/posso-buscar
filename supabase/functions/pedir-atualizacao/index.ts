// Posso Buscar — Edge Function "pedir-atualizacao" (Deno / Supabase)
//
// Um amigo MÚTUO toca em "Pedir atualização"; esta função confere no
// servidor (nunca confia só no cliente):
//   1. quem chamou está logado (JWT válido);
//   2. chamador e alvo são amigos mútuos (friendships.status='accepted');
//   3. o alvo está com o compartilhamento ligado (e não pausado);
//   4. limite de frequência (1 pedido por par a cada 2 min; teto por hora);
// e então envia Web Push para os aparelhos inscritos do alvo.
// A notificação NÃO carrega coordenadas: ela só pede para a pessoa
// abrir o app, e a posição atualiza pelo caminho normal (locations+RLS).
//
// Segredos (Edge Functions → Secrets no painel do Supabase):
//   VAPID_PUBLIC_KEY   — mesma chave pública do config.js
//   VAPID_PRIVATE_KEY  — chave privada VAPID (nunca vai para o repositório)
//   VAPID_SUBJECT      — ex.: mailto:voce@exemplo.com
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY são injetados pelo Supabase.
//
// Deploy: painel do Supabase → Edge Functions → Deploy a new function →
// nome "pedir-atualizacao", colar este arquivo inteiro. Manter
// "Verify JWT" LIGADO (o cliente chama via sb.functions.invoke logado).

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const COOLDOWN_MS = 2 * 60_000; // 1 pedido por par a cada 2 minutos
const MAX_PER_HOUR = 30; // teto de pedidos por chamador por hora

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ ok: false, reason: "method_not_allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const vapidPublic = Deno.env.get("VAPID_PUBLIC_KEY");
  const vapidPrivate = Deno.env.get("VAPID_PRIVATE_KEY");
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") || "mailto:posso-buscar@example.com";
  if (!supabaseUrl || !serviceRoleKey || !vapidPublic || !vapidPrivate) {
    console.error("Segredos VAPID/Supabase não configurados.");
    return json({ ok: false, reason: "not_configured" }, 500);
  }

  // 1) Quem chamou precisa estar logado.
  const authHeader = req.headers.get("Authorization") || "";
  const jwt = authHeader.replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ ok: false, reason: "unauthorized" }, 401);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await admin.auth.getUser(jwt);
  const requester = userData?.user;
  if (userError || !requester) {
    return json({ ok: false, reason: "unauthorized" }, 401);
  }

  let targetId = "";
  try {
    const body = await req.json();
    targetId = String(body?.target_id || "");
  } catch {
    return json({ ok: false, reason: "bad_request" }, 400);
  }
  if (!targetId || targetId === requester.id) {
    return json({ ok: false, reason: "bad_request" }, 400);
  }

  // 2) Amizade mútua aceita (qualquer direção da linha em friendships).
  const { data: friendship, error: friendshipError } = await admin
    .from("friendships")
    .select("requester_id, addressee_id, status")
    .eq("status", "accepted")
    .or(
      `and(requester_id.eq.${requester.id},addressee_id.eq.${targetId}),` +
        `and(requester_id.eq.${targetId},addressee_id.eq.${requester.id})`,
    )
    .maybeSingle();
  if (friendshipError) {
    console.error(friendshipError);
    return json({ ok: false, reason: "server_error" }, 500);
  }
  if (!friendship) return json({ ok: false, reason: "not_mutual" }, 403);

  // 3) Alvo compartilhando (ligado e não pausado) + nome de quem pediu.
  const [{ data: targetProfile }, { data: requesterProfile }] = await Promise.all([
    admin.from("profiles")
      .select("display_name, sharing_enabled, precision_mode")
      .eq("id", targetId).maybeSingle(),
    admin.from("profiles")
      .select("display_name")
      .eq("id", requester.id).maybeSingle(),
  ]);
  if (!targetProfile) return json({ ok: false, reason: "not_found" }, 404);
  if (!targetProfile.sharing_enabled || targetProfile.precision_mode === "pausada") {
    return json({ ok: false, reason: "not_sharing" }, 409);
  }

  // 4) Anti-spam: cooldown por par + teto por hora do chamador.
  const now = Date.now();
  const { data: recent } = await admin
    .from("push_requests")
    .select("created_at")
    .eq("requester_id", requester.id)
    .eq("target_id", targetId)
    .order("created_at", { ascending: false })
    .limit(1);
  const lastAt = recent?.[0] ? new Date(recent[0].created_at).getTime() : 0;
  if (now - lastAt < COOLDOWN_MS) {
    return json({ ok: false, reason: "rate_limited" }, 429);
  }
  const { count: lastHourCount } = await admin
    .from("push_requests")
    .select("id", { count: "exact", head: true })
    .eq("requester_id", requester.id)
    .gte("created_at", new Date(now - 3600_000).toISOString());
  if ((lastHourCount ?? 0) >= MAX_PER_HOUR) {
    return json({ ok: false, reason: "rate_limited" }, 429);
  }
  await admin.from("push_requests").insert({
    requester_id: requester.id,
    target_id: targetId,
  });

  // 5) Aparelhos inscritos do alvo.
  const { data: subscriptions, error: subsError } = await admin
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("user_id", targetId);
  if (subsError) {
    console.error(subsError);
    return json({ ok: false, reason: "server_error" }, 500);
  }
  if (!subscriptions?.length) {
    return json({ ok: true, sent: 0, reason: "no_subscription" });
  }

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  const requesterName = requesterProfile?.display_name || "Um amigo";
  const payload = JSON.stringify({
    title: "Posso Buscar 📍",
    body: `${requesterName} quer saber onde você está — toque para atualizar.`,
    url: "./?atualizar=1",
  });

  let sent = 0;
  const expiredIds: string[] = [];
  await Promise.all(subscriptions.map(async (sub) => {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        payload,
        { TTL: 3600, urgency: "high" },
      );
      sent++;
    } catch (err) {
      const status = (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        expiredIds.push(sub.id); // inscrição morta: apaga abaixo
      } else {
        console.error("Falha no Web Push:", status, err);
      }
    }
  }));
  if (expiredIds.length) {
    await admin.from("push_subscriptions").delete().in("id", expiredIds);
  }

  return json({
    ok: true,
    sent,
    reason: sent > 0 ? "sent" : "no_subscription",
  });
});
