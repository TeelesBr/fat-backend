/* ============================================================
   FAT — Backend semiautomático
   Pix (Mercado Pago) + aviso no SEU WhatsApp (CallMeBot) quando paga.
   NÃO toca no painel. Você cria a conta manualmente (~30s) e
   envia usuário/senha pro WhatsApp do cliente.
   ------------------------------------------------------------
   Rotas:
   POST /criar-pagamento  -> gera o Pix e devolve QR + copia-e-cola
   GET  /status/:id       -> o site pergunta "já pagou?" (true/false)
   POST /webhook          -> o Mercado Pago avisa aqui quando paga
   GET  /diag             -> diagnóstico (mostra o erro real do MP)
   ============================================================ */

const express = require("express");
const cors = require("cors");

const app = express();
app.use(express.json());
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || "*" }));

/* ---- Configuração (variáveis de ambiente) ---- */
const MP_TOKEN   = process.env.MP_ACCESS_TOKEN;   // token do Mercado Pago
const CMB_PHONE  = process.env.CALLMEBOT_PHONE;   // SEU WhatsApp (com DDI, ex.: +5511921857636)
const CMB_APIKEY = process.env.CALLMEBOT_APIKEY;  // apikey do CallMeBot
const PUBLIC_URL = process.env.PUBLIC_URL;        // URL pública deste backend (p/ o webhook)
const PORT       = process.env.PORT || 3000;

/* ---- Planos (o PREÇO mora aqui, no servidor, por segurança) ---- */
const PLANOS = {
  mensal:     { nome: "Mensal",  valor: 25.00 },
  duas_telas: { nome: "2 Telas", valor: 40.00 },
  anual:      { nome: "Anual",   valor: 250.00 },
};

/* ---- "Banco" simples em memória (reinicia se o servidor reiniciar) ---- */
const pedidos = new Map(); // paymentId -> { nome, whatsapp, plano, app, valor, pago, avisado }

/* ============================================================
   1) CRIAR PAGAMENTO (Pix)
   ============================================================ */
app.post("/criar-pagamento", async (req, res) => {
  try {
    const { plano, nome, whatsapp, app: appNome } = req.body || {};
    const p = PLANOS[plano];
    if (!p) return res.status(400).json({ erro: "Plano inválido" });

    const idem = (globalThis.crypto?.randomUUID?.() || String(Date.now() + Math.random()));

    const resp = await fetch("https://api.mercadopago.com/v1/payments", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${MP_TOKEN}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": idem,
      },
      body: JSON.stringify({
        transaction_amount: p.valor,
        description: `FAT - Plano ${p.nome}`,
        payment_method_id: "pix",
        notification_url: `${PUBLIC_URL}/webhook`,
        payer: { email: `cliente_${Date.now()}@fat.com`, first_name: (nome || "Cliente") },
      }),
    });

    const data = await resp.json();
    const tx = data?.point_of_interaction?.transaction_data;
    if (!tx) {
      console.error("Resposta MP sem QR:", JSON.stringify(data));
      return res.status(502).json({ erro: "Não foi possível gerar o Pix", detalhe: data });
    }

    pedidos.set(String(data.id), {
      nome: nome || "Cliente",
      whatsapp: (whatsapp || "").replace(/\D/g, ""),
      plano: p.nome,
      app: appNome || "-",
      valor: p.valor,
      pago: false,
      avisado: false,
    });

    res.json({
      paymentId: String(data.id),
      qr_code: tx.qr_code,                 // copia e cola
      qr_code_base64: tx.qr_code_base64,   // imagem do QR (base64)
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: "Falha ao criar pagamento" });
  }
});

/* ============================================================
   2) STATUS (o site pergunta de tempos em tempos)
   ============================================================ */
app.get("/status/:id", (req, res) => {
  const ped = pedidos.get(req.params.id);
  res.json({ pago: !!(ped && ped.pago) });
});

/* ============================================================
   3) WEBHOOK (o Mercado Pago chama quando o pagamento muda)
   ============================================================ */
app.post("/webhook", async (req, res) => {
  res.sendStatus(200); // responde rápido pro MP não reenviar
  try {
    const id = req.body?.data?.id || req.query["data.id"] || req.query.id;
    const tipo = req.body?.type || req.query.type;
    if (!id || (tipo && tipo !== "payment")) return;

    const r = await fetch(`https://api.mercadopago.com/v1/payments/${id}`, {
      headers: { "Authorization": `Bearer ${MP_TOKEN}` },
    });
    const pay = await r.json();
    if (pay.status !== "approved") return;

    const ped = pedidos.get(String(id));
    if (!ped || ped.avisado) return;
    ped.pago = true;
    ped.avisado = true;

    await avisarWhatsApp(ped);
  } catch (e) {
    console.error("webhook erro:", e);
  }
});

/* ---- Envia o aviso no SEU WhatsApp via CallMeBot ---- */
async function avisarWhatsApp(ped) {
  if (!CMB_PHONE || !CMB_APIKEY) { console.log("CallMeBot não configurado"); return; }

  const wpp = ped.whatsapp.length >= 12 ? ped.whatsapp : "55" + ped.whatsapp;

  // mensagem pronta pra VOCÊ responder o cliente (é só preencher usuário/senha)
  const template =
    `Olá ${ped.nome}! 🎉 Seu acesso FAT (plano ${ped.plano}) está pronto:\n\n` +
    `👤 Usuário: \n🔑 Senha: \n📅 Vencimento: \n\nApp: ${ped.app}. Qualquer dúvida é só chamar!`;
  const linkCliente = `https://wa.me/${wpp}?text=${encodeURIComponent(template)}`;

  const texto =
    `🔔 *PAGAMENTO CONFIRMADO - FAT*\n\n` +
    `Plano: ${ped.plano} (R$ ${ped.valor.toFixed(2).replace(".", ",")})\n` +
    `App: ${ped.app}\n` +
    `Cliente: ${ped.nome}\n` +
    `WhatsApp: ${wpp}\n\n` +
    `Crie o acesso no painel e responda o cliente aqui:\n${linkCliente}`;

  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(CMB_PHONE)}` +
              `&text=${encodeURIComponent(texto)}&apikey=${CMB_APIKEY}`;
  try {
    const r = await fetch(url);
    console.log("CallMeBot status:", r.status);
  } catch (e) {
    console.error("CallMeBot erro:", e);
  }
}

/* ============================================================
   DIAGNÓSTICO (temporário) — mostra o erro real do Mercado Pago.
   Acesse /diag no navegador. Remova depois que resolver.
   ============================================================ */
app.get("/diag", async (_req, res) => {
  const env = {
    MP_ACCESS_TOKEN: !!MP_TOKEN,
    CALLMEBOT_PHONE: CMB_PHONE || null,
    CALLMEBOT_APIKEY: !!CMB_APIKEY,
    PUBLIC_URL: PUBLIC_URL || null,
  };
  try {
    const r = await fetch("https://api.mercadopago.com/v1/payments", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${MP_TOKEN}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": "diag-" + Date.now(),
      },
      body: JSON.stringify({
        transaction_amount: 1,
        description: "FAT diag",
        payment_method_id: "pix",
        payer: { email: `diag_${Date.now()}@fat.com`, first_name: "Diag" },
      }),
    });
    const body = await r.json();
    const tx = body?.point_of_interaction?.transaction_data;
    res.json({ env, http_status: r.status, gerou_qr: !!tx, resposta_mp: body });
  } catch (e) {
    res.json({ env, erro: String(e) });
  }
});

app.get("/", (_req, res) => res.send("FAT backend no ar ✅"));
app.listen(PORT, () => console.log("FAT backend rodando na porta " + PORT));
