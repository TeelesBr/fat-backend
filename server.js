/* ============================================================
   FAT — Backend semiautomático
   Pix (Mercado Pago) + alerta no Telegram quando o pagamento cai.
   NÃO toca no painel. Você cria a conta manualmente (~30s) e
   envia usuário/senha pro WhatsApp do cliente.
   ------------------------------------------------------------
   Rotas:
   POST /criar-pagamento  -> gera o Pix e devolve QR + copia-e-cola
   GET  /status/:id       -> o site pergunta "já pagou?" (true/false)
   POST /webhook          -> o Mercado Pago avisa aqui quando paga
   ============================================================ */

const express = require("express");
const cors = require("cors");

const app = express();
app.use(express.json());
app.use(cors({ origin: process.env.ALLOWED_ORIGIN || "*" }));

/* ---- Configuração (vem das variáveis de ambiente) ---- */
const MP_TOKEN   = process.env.MP_ACCESS_TOKEN;     // token do Mercado Pago
const TG_TOKEN   = process.env.TELEGRAM_BOT_TOKEN;  // token do bot do Telegram
const TG_CHAT    = process.env.TELEGRAM_CHAT_ID;    // seu chat id no Telegram
const PUBLIC_URL = process.env.PUBLIC_URL;          // URL pública deste backend (p/ o webhook)
const PORT       = process.env.PORT || 3000;

/* ---- Tabela de planos (o PREÇO mora aqui, no servidor, por segurança) ----
   Assim o cliente não consegue "burlar" o valor pelo navegador.            */
const PLANOS = {
  mensal:     { nome: "Mensal",  valor: 25.00 },
  duas_telas: { nome: "2 Telas", valor: 40.00 },
  anual:      { nome: "Anual",   valor: 250.00 },
};

/* ---- "Banco de dados" simples em memória ----
   OBS: reinicia se o servidor reiniciar. Pra produção, troque por um
   banco de verdade (ex.: SQLite, Postgres). Pro MVP, funciona.            */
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

    // confere o pagamento direto na fonte (não confia só no aviso)
    const r = await fetch(`https://api.mercadopago.com/v1/payments/${id}`, {
      headers: { "Authorization": `Bearer ${MP_TOKEN}` },
    });
    const pay = await r.json();
    if (pay.status !== "approved") return;

    const ped = pedidos.get(String(id));
    if (!ped || ped.avisado) return;
    ped.pago = true;
    ped.avisado = true;

    await avisarTelegram(ped);
  } catch (e) {
    console.error("webhook erro:", e);
  }
});

/* ---- Monta e envia o alerta no Telegram ---- */
async function avisarTelegram(ped) {
  if (!TG_TOKEN || !TG_CHAT) { console.log("Telegram não configurado"); return; }

  const wpp = ped.whatsapp.length >= 12 ? ped.whatsapp : "55" + ped.whatsapp;
  const template =
    `Olá ${ped.nome}! 🎉 Seu acesso FAT (plano ${ped.plano}) está pronto:\n\n` +
    `👤 Usuário: \n🔑 Senha: \n📅 Vencimento: \n\nApp: ${ped.app}. Qualquer dúvida é só chamar!`;
  const linkCliente = `https://wa.me/${wpp}?text=${encodeURIComponent(template)}`;

  const texto =
    `🔔 *PAGAMENTO CONFIRMADO — FAT*\n\n` +
    `*Plano:* ${ped.plano}  (R$ ${ped.valor.toFixed(2).replace(".", ",")})\n` +
    `*App:* ${ped.app}\n` +
    `*Cliente:* ${ped.nome}\n` +
    `*WhatsApp:* ${wpp}\n\n` +
    `➡️ Crie o acesso no painel e toque pra enviar pro cliente:\n${linkCliente}`;

  await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: TG_CHAT, text: texto, parse_mode: "Markdown", disable_web_page_preview: true }),
  });
}

app.get("/", (_req, res) => res.send("FAT backend no ar ✅"));
app.listen(PORT, () => console.log("FAT backend rodando na porta " + PORT));
